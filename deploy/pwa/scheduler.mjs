/** A small, optional scheduled Worker. All private journal data goes directly to Supabase. */
const day = 86400000;
const encoder = new TextEncoder();
const hosts = new Set(['web.push.apple.com', 'fcm.googleapis.com', 'updates.push.services.mozilla.com']);
const signals = { posts: 'post_signal', community: 'community_signal' };
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

/** Accept exact Web Push origins. No user-controlled redirects, ports, credentials or other targets. */
export function endpointFor(value) {
  if (typeof value !== 'string' || value.length > 2048) throw Error('Invalid endpoint');
  const url = new URL(value);
  if (
    !hosts.has(url.hostname) ||
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    !/^\/[A-Za-z0-9_:%/.-]{12,}$/.test(url.pathname) ||
    url.search
  )
    throw Error('Unsupported push provider');
  return url.href;
}
/** Encode the ES256 header, claims and signature without padding. */
function encode(value) {
  const data = typeof value === 'string' ? encoder.encode(value) : new Uint8Array(value);
  return btoa(String.fromCharCode(...data))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}
/** Sign a short-lived RFC 8292 VAPID token for one push service. Payloads contain no private content. */
export async function authorization(endpoint, env, now) {
  const key = await crypto.subtle.importKey(
    'jwk',
    JSON.parse(env.VAPID_PRIVATE_JWK),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const claims = {
    aud: new URL(endpoint).origin,
    sub: 'mailto:info@horistum.com',
    exp: Math.floor(now / 1000) + 3600,
  };
  const data = encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })) + '.' + encode(JSON.stringify(claims));
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, encoder.encode(data));
  return 'vapid t=' + data + '.' + encode(signature) + ', k=' + env.PUSH_KEY;
}
/** Authenticate with the existing profile policy. No privileged database key is used. */
async function rpc(env, name, args, authorization) {
  const response = await fetch(env.ACCOUNT_URL + '/rest/v1/rpc/angler_' + name, {
    method: 'POST',
    redirect: 'error',
    headers: {
      apikey: env.PUBLIC_KEY,
      'Content-Type': 'application/json',
      ...(authorization ? { Authorization: authorization } : {}),
    },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw Error('RPC unavailable');
  return response.json();
}
/** Store delivery times and opaque device watches only, never email, location or JWTs. */
export async function subscribe(request, env) {
  const url = new URL(request.url);
  const auth = request.headers.get('authorization');
  if (
    request.method !== 'POST' ||
    request.headers.get('origin') !== url.origin ||
    !auth?.startsWith('Bearer ')
  )
    return new Response(null, { status: 403 });
  if (!env.REMINDERS || !env.VAPID_PRIVATE_JWK) return new Response(null, { status: 503 });
  if (
    !request.headers.get('content-type')?.startsWith('application/json') ||
    !(
      Number(request.headers.get('content-length')) > 0 &&
      Number(request.headers.get('content-length')) <= 16384
    )
  )
    return new Response(null, { status: 413 });
  const data = await request.json();
  const endpoint = endpointFor(data.endpoint);
  const profile = await rpc(env, 'registration_profile', {}, auth);
  if (!profile?.current || !uuid.test(profile.id)) return new Response(null, { status: 403 });
  const db = env.REMINDERS;
  if (data.remove === true) {
    await db
      .prepare('DELETE FROM subscriptions WHERE endpoint=? AND owner=?')
      .bind(endpoint, profile.id)
      .run();
    return new Response(null, { status: 204 });
  }
  const now = Date.now();
  if (
    !Array.isArray(data.times) ||
    data.times.length > 400 ||
    !data.times.every((n) => Number.isSafeInteger(n) && n > now - 60000 && n < now + 367 * day)
  )
    throw Error('Invalid schedule');
  const watches = Object.entries(data.watches);
  if (watches.some(([kind, id]) => !Object.hasOwn(signals, kind) || !uuid.test(id)))
    throw Error('Invalid watch');
  const times = [...new Set(data.times)].sort((a, b) => a - b);
  const result = await db
    .prepare(
      `INSERT INTO subscriptions(endpoint,owner,times,watches,expires,checked)
    SELECT ?,?,?,?,?,0 WHERE (SELECT COUNT(*) FROM subscriptions WHERE owner=?)<8 OR EXISTS (
      SELECT 1 FROM subscriptions WHERE endpoint=? AND owner=?)
    ON CONFLICT(endpoint) DO UPDATE SET times=excluded.times,expires=excluded.expires,
      seen=CASE WHEN subscriptions.watches=excluded.watches THEN subscriptions.seen ELSE '{}' END,
      watches=excluded.watches,version=subscriptions.version+1 WHERE subscriptions.owner=excluded.owner`,
    )
    .bind(
      endpoint,
      profile.id,
      JSON.stringify(times),
      JSON.stringify(data.watches),
      now + 30 * day,
      profile.id,
      endpoint,
      profile.id,
    )
    .run();
  return new Response(null, { status: result.meta.changes ? 204 : 409 });
}
/** Compare only sequence counters. A new subscription never replays old messages. */
export async function deliver(row, env, now) {
  const endpoint = endpointFor(row.endpoint);
  const times = JSON.parse(row.times);
  const prior = JSON.parse(row.seen);
  const seen = { ...prior };
  let changed = times.some((n) => n <= now && n > now - day);
  for (const [kind, id] of Object.entries(JSON.parse(row.watches))) {
    try {
      const latest = await rpc(env, signals[kind], { device_key: id });
      for (const field of kind === 'posts'
        ? ['position']
        : ['messages', 'replies', 'tips', 'catches', 'weekly', 'ratings']) {
        if (!Number.isSafeInteger(latest[field])) continue;
        if (latest[field] > prior[field]) changed = true;
        seen[field] = latest[field];
      }
    } catch {
      /* A temporarily unavailable watch must not suppress a licence reminder. */
    }
  }
  const db = env.REMINDERS;
  if (changed) {
    const response = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      body: new Uint8Array(0),
      headers: { TTL: '3600', Authorization: await authorization(endpoint, env, now) },
      signal: AbortSignal.timeout(8000),
    });
    if ([404, 410].includes(response.status)) {
      await db
        .prepare('DELETE FROM subscriptions WHERE endpoint=? AND version=?')
        .bind(endpoint, row.version)
        .run();
      return;
    }
    if (!response.ok) throw Error('Push delivery failed');
  }
  await db
    .prepare(
      'UPDATE subscriptions SET times=?, seen=?,checked=?,version=version+1 WHERE endpoint=? AND version=?',
    )
    .bind(JSON.stringify(times.filter((n) => n > now)), JSON.stringify(seen), now, endpoint, row.version)
    .run();
}
/** Bound each cron pass and rotate through devices, including temporarily failing endpoints. */
export async function tick(env, now = Date.now()) {
  const db = env.REMINDERS;
  await db.prepare('DELETE FROM subscriptions WHERE expires<=?').bind(now).run();
  const { results } = await db
    .prepare(
      `SELECT * FROM subscriptions WHERE checked < ?
    AND (watches!='{}' OR json_extract(times,'$[0]')<=?) ORDER BY checked LIMIT 8`,
    )
    .bind(now - 240000, now)
    .all();
  for (const row of results) {
    try {
      await deliver(row, env, now);
    } catch {
      await db
        .prepare('UPDATE subscriptions SET checked=? WHERE endpoint=? AND version=?')
        .bind(now, row.endpoint, row.version)
        .run();
    }
  }
}
export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/api/reminders') return env.ASSETS.fetch(request);
    try {
      return await subscribe(request, env);
    } catch {
      return new Response(null, { status: 400 });
    }
  },
  async scheduled(_event, env) {
    await tick(env);
  },
};
