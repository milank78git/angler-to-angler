const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { generateKeyPairSync, sign, createHash } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const { IDBFactory, IDBKeyRange } = require('fake-indexeddb');
const { DatabaseSync } = require('node:sqlite');
const id = '2308ad0e-aaa1-4200-b923-457172139550';
const email = 'angler@example.invalid';
const account = {
  id,
  email,
  refresh: 'old-secret',
  access: 'live-access',
  origin: 'https://synthetic.invalid',
  verified: Date.now(),
  band: 'adult',
  revision: 'r1',
  expires: 0,
};
const config = { url: account.origin, revision: account.revision };
const result = {
  user: { id, email, email_confirmed_at: '2026-01-01' },
  access_token: 'new-access',
  refresh_token: 'new-secret',
  expires_in: 3600,
};

test('offline vault authenticates secret, owner grant, backend, clock and document revision', async (t) => {
  const { provision, unlock, eligible } = await import('../web/pwa/vault.js');
  const storage = new Map();
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      setItem: (key, value) => storage.set(key, value),
      getItem: (key) => storage.get(key),
      removeItem: (key) => storage.delete(key),
    },
  });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else delete globalThis.localStorage;
  });
  const vault = await provision({ ...account }, 'synthetic-test');
  assert.doesNotMatch([...storage.values()][0], /old-secret|live-access|synthetic-test|angler@/);
  await assert.rejects(unlock('wrong-secret'));
  const opened = await unlock('synthetic-test');
  assert.equal(opened.account.refresh, 'old-secret');
  assert.equal(opened.account.access, undefined);
  assert.equal(eligible(account, config, account.verified + 604799999), true);
  assert.equal(eligible(account, config, account.verified + 604800000), false);
  assert.equal(eligible(account, config, account.verified - 1), false);
  for (const field of ['url', 'revision'])
    assert.equal(eligible(account, { ...config, [field]: 'changed' }), false);
  assert.equal(eligible({ ...account, band: 'unknown' }, config), false);
  const queued = vault.save();
  vault.forget();
  await queued;
  assert.equal(storage.size, 0);
});

test('one refresh serves concurrent requests and rejected or changed identities cannot reopen the journal', async () => {
  const { sessionFor, connect } = await import('../web/pwa/transport.js');
  assert.throws(() => sessionFor({ ...result, user: { id, email } }));
  assert.throws(() => sessionFor(result, 'wrong-owner'));
  assert.throws(() => sessionFor(result, '', 'different@example.invalid'));
  let renewals = 0,
    invalidated = 0,
    saves = 0;
  const api = connect(
    async (path, body, access) => {
      if (path.startsWith('/auth/')) {
        renewals++;
        assert.equal(body.refresh_token, 'old-secret');
        return result;
      }
      assert.equal(access, 'new-access');
      return path.endsWith('registration_profile') ? { id, current: true, ageBand: 'child' } : { ok: true };
    },
    { ...account },
    () => saves++,
    () => invalidated++,
  );
  await Promise.all(Array.from({ length: 15 }, () => api.rpc('groups')));
  assert.equal(renewals, 1);
  assert.equal(saves, 1);
  await assert.rejects(api.verify(), { status: 403 });
  await assert.rejects(api.rpc('groups'), { status: 401 });
  assert.equal(invalidated, 1);
});

test('late responses are discarded and ordinary errors do not duplicate writes', async () => {
  const { connect } = await import('../web/pwa/transport.js');
  const pending = Promise.withResolvers();
  let writes = 0;
  const api = connect(
    async (path) => {
      if (path.endsWith('group_create')) {
        writes++;
        throw Object.assign(Error(), { status: 503 });
      }
      return pending.promise;
    },
    { ...account, expires: Date.now() + 3600000 },
    () => {},
    () => {},
  );
  await assert.rejects(api.rpc('group_create'), { status: 503 });
  assert.equal(writes, 1);
  const response = api.rpc('groups');
  await new Promise((resolve) => setImmediate(resolve));
  api.close();
  pending.resolve({ groups: ['private'] });
  await assert.rejects(response, { status: 401 });
});

test('the bridge rejects malformed inputs, keeps writes ordered and does not block messages on photo uploads', async () => {
  const { profileBridge } = await import('../web/pwa/transport.js');
  const releases = Promise.withResolvers(),
    replies = [];
  const request = profileBridge(
    ['journal_sync', 'message_send'],
    async (name, args) => {
      if (name === 'journal_sync') await releases.promise;
      return args;
    },
    (id, status) => replies.push([id, status]),
    () => {},
  );
  for (const [id, name, body] of [
    [1, 'not_allowed', '{}'],
    [2, 'message_send', '[]'],
    [3, 'message_send', ' '.repeat(260001)],
    [4, 'message_send', 'null'],
    [5, 'journal_sync', '{}'],
    [6, 'message_send', '{}'],
    [7, 'message_send', '{}'],
  ])
    assert.equal(request(id, name, body), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(replies, [
    [1, 400],
    [2, 400],
    [3, 413],
    [4, 400],
    [6, 200],
    [7, 200],
  ]);
  releases.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(replies.at(-1), [5, 200]);
});

test('signed atlas validation covers every signed field, wrong signer, rollback, digest and decompression bounds', async () => {
  const { verifyManifest, decode } = await import('../web/pwa/atlas.js');
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pin = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const data = Buffer.from(JSON.stringify({ format: 1, cz: {}, europe: {}, shapes: {}, sources: {} }));
  const compressed = gzipSync(data);
  const m = {
    format: 1,
    commit: 'a'.repeat(40),
    sha256: createHash('sha256').update(compressed).digest('hex'),
    registrySha256: 'c'.repeat(64),
    bytes: compressed.length,
    unpacked: data.length,
    asOf: '2026-01-01',
  };
  const payload = 'angler-atlas-v1\n' + Object.values(m).slice(1).join('\n') + '\n';
  m.signature = sign('SHA256', Buffer.from(payload), privateKey).toString('base64');
  await verifyManifest(m, pin);
  for (const [key, value] of Object.entries({
    commit: 'b'.repeat(40),
    sha256: 'f'.repeat(64),
    registrySha256: 'd'.repeat(64),
    bytes: m.bytes + 1,
    unpacked: m.unpacked - 1,
    asOf: '2026-01-02',
    format: 2,
    signature: 'AA==',
  }))
    await assert.rejects(verifyManifest({ ...m, [key]: value }, pin));
  const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey;
  await assert.rejects(verifyManifest(m, other.export({ format: 'der', type: 'spki' }).toString('base64')));
  await assert.rejects(verifyManifest(m, pin, '2026-01-02'));
  assert.deepEqual(Buffer.from(await decode(new Response(compressed), m)), data);
  await assert.rejects(decode(new Response(compressed), { ...m, unpacked: 1 }));
  await assert.rejects(decode(new Response(compressed), { ...m, sha256: '0'.repeat(64) }));
});

test('binary photo storage preserves edits, cloud restore, water photos, journal isolation and deletion', async (t) => {
  globalThis.IDBKeyRange = IDBKeyRange;
  t.after(() => delete globalThis.IDBKeyRange);
  const { binaryPhotos } = await import('../web/pwa/photo-storage.js');
  const { createJournal } = await import('../app/src/main/assets/journal.js');
  const factory = new IDBFactory(),
    db = createJournal(factory, 'first');
  const adapter = binaryPhotos(db);
  const jpeg = new Blob([Uint8Array.of(255, 216, 255, 1, 2, 3)], { type: 'image/jpeg' });
  const trip = { id: 'a', day: '2026-01-01' },
    record = { id: 'fish', tripId: 'a', hasPhoto: true };
  await db.saveTrip(trip);
  await adapter.saveCatch(record, jpeg);
  assert.ok((await db.photo('fish')).jpegBytes instanceof ArrayBuffer);
  await adapter.saveCatch({ ...record, lengthMm: 501 }, undefined, await db.catchById('fish'));
  await adapter.setWaterPhoto('river', jpeg);
  const fresh = binaryPhotos(createJournal(factory, 'first'));
  for (const image of [await fresh.photo('fish'), await fresh.waterPhoto('river')]) {
    assert.equal(image.type, 'image/jpeg');
    assert.deepEqual(await image.arrayBuffer(), await jpeg.arrayBuffer());
  }
  assert.equal(await binaryPhotos(createJournal(factory, 'other')).photo('fish'), undefined);
  await db.removeTrip('a');
  assert.equal(await fresh.photo('fish'), undefined);
  await fresh.restoreTrip('a', { trip, catches: [{ record, photo: jpeg }] });
  assert.deepEqual(await (await fresh.photo('fish')).arrayBuffer(), await jpeg.arrayBuffer());
  const cloud = { ...record, hasPhoto: false, cloudPhotoHash: 'hash' };
  await fresh.restoreTrip('a', { trip, catches: [{ record: cloud, photo: null }] });
  await fresh.installCloudPhoto(cloud, jpeg);
  assert.deepEqual(await (await fresh.photo('fish')).arrayBuffer(), await jpeg.arrayBuffer());
});

test('scheduler verifies subscriptions, dates, ownership, VAPID signatures, replay suppression and expiry', async (t) => {
  const { subscribe, tick, endpointFor } = await import('../deploy/pwa/scheduler.mjs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync('deploy/pwa/schema.sql', 'utf8'));
  t.after(() => db.close());
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const env = {
    ACCOUNT_URL: config.url,
    PUBLIC_KEY: 'public',
    PUSH_KEY: 'public-signing-key',
    VAPID_PRIVATE_JWK: JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)),
    REMINDERS: {
      prepare(sql) {
        return {
          bind(...values) {
            const stmt = db.prepare(sql);
            return {
              run: () => ({ meta: stmt.run(...values) }),
              all: () => ({ results: stmt.all(...values) }),
            };
          },
        };
      },
    },
  };
  const endpoint = 'https://web.push.apple.com/QvTb1ySsNjGv6kxm';
  for (const url of [
    'http://example.org',
    'https://foo.web.push.apple.com/somepath',
    'https://example.org/abcdefghijkl',
    'https://web.push.apple.com:8888/abcdefghijkl',
  ])
    assert.throws(() => endpointFor(url));
  const now = Date.now();
  let push = 0,
    owner = id,
    position = 15;
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('registration_profile')) return Response.json({ current: true, id: owner });
    if (url.endsWith('post_signal')) return Response.json({ position });
    assert.equal(url, endpoint);
    assert.equal(options.redirect, 'error');
    const [header, data, sig] = options.headers.Authorization.split('t=')[1].split(',')[0].split('.');
    assert.equal(JSON.parse(Buffer.from(data, 'base64url')).aud, 'https://web.push.apple.com');
    assert.ok(
      await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        pair.publicKey,
        Buffer.from(sig, 'base64url'),
        Buffer.from(header + '.' + data),
      ),
    );
    push++;
    return new Response(null, { status: push > 1 ? 410 : 201 });
  };
  t.after(() => {
    globalThis.fetch = original;
  });
  const body = JSON.stringify({ endpoint, times: [now + 1000], watches: { posts: id } });
  const request = (origin = config.url) =>
    new Request(config.url + '/api/reminders', {
      method: 'POST',
      body,
      headers: {
        origin,
        Authorization: 'Bearer synthetic',
        'content-length': String(body.length),
        'content-type': 'application/json',
      },
    });
  assert.equal((await subscribe(request('https://wrong.invalid'), env)).status, 403);
  assert.equal((await subscribe(request(), env)).status, 204);
  owner = '00000000-1111-2222-3333-444444444444';
  assert.equal((await subscribe(request(), env)).status, 409);
  await tick(env, now + 2000);
  assert.equal(push, 1);
  await tick(env, now + 400000);
  assert.equal(push, 1);
  position++;
  await tick(env, now + 800000);
  assert.equal(push, 2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM subscriptions').get().n, 0);
});
