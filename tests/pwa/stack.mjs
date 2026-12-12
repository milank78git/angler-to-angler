import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const gateway = 'http://127.0.0.1:54321';
/** Only the local disposable stack can create a synthetic email-confirmed user. */
export async function fixture(email, password, existing = false) {
  const settings = JSON.parse(
    await readFile(join(process.env.RUNNER_TEMP, 'angler-integration/local.json'), 'utf8'),
  );
  if (!existing) {
    const admin = settings.SERVICE_ROLE_KEY;
    const signup = await fetch(gateway + '/auth/v1/admin/users', {
      method: 'POST',
      headers: { apikey: admin, Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, email_confirm: true }),
    });
    assert.equal(signup.ok, true, 'Could not create disposable angler ' + signup.status);
  }
  return async (req, res, headers) => {
    if (!/^\/(auth\/v1\/|rest\/v1\/rpc\/angler_)/.test(req.url)) return res.writeHead(404).end();
    const parts = [];
    for await (const part of req) parts.push(part);
    const auth = req.headers.authorization;
    const upstream = await fetch(gateway + req.url, {
      redirect: 'error',
      method: req.method,
      headers: {
        'Content-Type': 'application/json',
        apikey: settings.ANON_KEY,
        ...(auth ? { Authorization: auth } : {}),
      },
      body: parts.length ? Buffer.concat(parts) : undefined,
    });
    if (!upstream.ok) console.error(req.url.split('?')[0], upstream.status);
    res.writeHead(upstream.status, headers);
    res.end(Buffer.from(await upstream.arrayBuffer()));
  };
}

/** Run actual consent and registration forms against Postgres and Supabase Auth. */
export async function register(page) {
  await page.fill('input[name="account.display_name_2_60_characters"]', 'Trout');
  await page.fill('input[type=date]', '1981-05-01');
  await page.check('[name="account.i_accept_the_terms_of_use"]');
  await page.check('[name="account.i_acknowledge_the_privacy_notice"]');
  page.once('dialog', (dialog) => dialog.accept());
  await page.click('[data-action="common.save_profile"]');
}

/** Prove that another browser context can restore the private catch and its original JPEG. */
export async function restore(page, browser, url, email, password) {
  await page.click('#tabtrips');
  await page.waitForSelector('#journal-sync[data-state=done]', { state: 'attached', timeout: 45000 });
  const other = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'en-GB' });
  try {
    const fresh = await other.newPage();
    await fresh.goto(url);
    await fresh.fill('input[type=email]', email);
    await fresh.fill('input[type=password]', password);
    await fresh.click('[data-action="common.sign_in"]');
    await fresh.click('#tabtrips');
    await fresh.click('[data-trip]', { timeout: 45000 });
    await fresh.waitForSelector('#catch-list img');
    const read = async () => {
      const { Journal } = await import('./journal.js');
      const [trip] = await Journal.listTrips();
      const [fish] = await Journal.catches(trip.id);
      const photo = await Journal.photo(fish.id);
      return [
        trip.notes,
        fish.id,
        fish.lengthMm,
        fish.position.lat,
        Array.from(new Uint8Array(await photo.arrayBuffer())),
      ];
    };
    assert.deepEqual(await fresh.evaluate(read), await page.evaluate(read));
    console.log('Restored matching journal metadata and photo bytes from disposable Supabase.');
  } finally {
    await other.close();
  }
}

/** Read the real emulator's trip, then publish another catch for the native WebView to verify. */
export async function roundTrip(page) {
  const expected = JSON.parse(
    await readFile(join(process.env.RUNNER_TEMP, 'angler-integration/journal-device.json'), 'utf8'),
  );
  await page.click('#tabtrips');
  const complete = () =>
    page.waitForSelector('#journal-sync[data-state=done]', { state: 'attached', timeout: 45000 });
  await complete();
  const actual = await page.evaluate(async () => {
    const { Journal } = await import('./journal.js');
    const trip = await Journal.trip('device-restore');
    const [fish] = await Journal.catches(trip.id);
    const photo = await Journal.photo(fish.id);
    return [
      trip.notes,
      fish.speciesName,
      fish.position.lon,
      photo.type,
      Array.from(new Uint8Array(await photo.arrayBuffer())),
    ];
  });
  assert.deepEqual(actual, [
    'Updated on the second installation',
    'Perch',
    14.2,
    'image/jpeg',
    expected.photo,
  ]);
  await page.evaluate(async () => {
    const { Journal } = await import('./journal.js');
    const photo = await Journal.photo('device-catch');
    const tripId = 'browser-return';
    await Journal.saveTrip({
      id: tripId,
      day: '2026-11-24',
      waterName: 'Test Brook',
      notes: 'Written in WebKit',
      created: Date.now(),
    });
    await Journal.saveCatch(
      {
        id: 'browser-catch',
        tripId,
        speciesName: 'Perch',
        lengthMm: 420,
        position: { lat: 48.1, lon: 14.2 },
        created: Date.now(),
      },
      photo,
    );
  });
  await complete();
  console.log('WebKit restored Android trip and exact JPEG, then synchronized a new catch for Android.');
}
