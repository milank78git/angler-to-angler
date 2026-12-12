import { bytes } from './vault.js';
const source = 'https://raw.githubusercontent.com/milank78git/angler-to-angler/';
/** Convert Android's P-256 DER integer pair into the fixed-width Web Crypto form. */
export function signature(der) {
  if (der[0] !== 48 || der[1] !== der.length - 2) throw Error('Invalid DER header');
  const raw = new Uint8Array(64);
  let index = 2;
  for (const end of [32, 64]) {
    if (der[index++] !== 2) throw Error('Expected integer');
    const size = der[index++];
    if (
      !size ||
      size > 33 ||
      index + size > der.length ||
      der[index] >= 128 ||
      (size > 1 && der[index] === 0 && der[index + 1] < 128)
    )
      throw Error('Invalid integer');
    const part = der.subarray(index + Number(size === 33), index + size);
    raw.set(part, end - part.length);
    index += size;
  }
  if (index !== der.length) throw Error('Trailing bytes');
  return raw;
}
/** Reject rollback, malformed metadata and untrusted editions before the download. */
export async function verifyManifest(manifest, pin, previous = '') {
  const { format, commit, sha256, registrySha256, bytes: packed, unpacked, asOf } = manifest;
  if (
    format !== 1 ||
    !/^([a-f0-9]{40})$/.test(commit) ||
    ![sha256, registrySha256].every((hash) => /^[a-f0-9]{64}$/.test(hash)) ||
    !Number.isInteger(packed) ||
    packed < 1 ||
    packed > 16777216 ||
    !Number.isInteger(unpacked) ||
    unpacked < 1 ||
    unpacked > 50331648 ||
    !/^\d{4}-\d\d-\d\d$/.test(asOf) ||
    new Date(asOf).toISOString().slice(0, 10) !== asOf ||
    asOf < previous
  )
    throw Error('Invalid atlas');
  const message = ['angler-atlas-v1', commit, sha256, registrySha256, packed, unpacked, asOf, ''].join('\n');
  const key = await crypto.subtle.importKey(
    'spki',
    bytes(pin),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  if (
    !(await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      signature(bytes(manifest.signature)),
      new TextEncoder().encode(message),
    ))
  )
    throw Error('Atlas signature mismatch');
}
/** Bound both network and decompression streams by the signed length. */
async function read(stream, length) {
  const reader = stream.getReader();
  const data = new Uint8Array(length);
  let offset = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      data.set(value, offset);
      offset += value.length;
    }
  } finally {
    await reader.cancel();
  }
  if (offset !== length) throw Error('Truncated atlas');
  return data;
}
/** Verify the packed digest before spending memory on decompression. */
export async function decode(response, m) {
  if (!response.ok) throw Error('Download failed');
  const raw = await read(response.body, m.bytes);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', raw));
  if (Array.from(digest, (n) => n.toString(16).padStart(2, '0')).join('') !== m.sha256)
    throw Error('Atlas digest mismatch');
  const data = await read(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip')), m.unpacked);
  const bundle = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
  if (
    bundle.format !== 1 ||
    ['cz', 'shapes', 'europe', 'sources'].some(
      (k) => !bundle[k] || typeof bundle[k] !== 'object' || Array.isArray(bundle[k]),
    )
  )
    throw Error('Incomplete atlas');
  return data;
}
/** Keep the previous signed edition until its replacement has been fully verified and committed. */
export function atlas(config, request) {
  const key = 'angler.atlas.' + config.atlasKey;
  const scope = new URL('./', location.href).href;
  /** Use immutable release URLs inside the scoped offline cache. */
  const url = (hash) => scope + 'water-update.json?revision=' + hash;
  let updating,
    lastAttempt = 0;
  /** Read the last published pointer, with no implicit trust across signer changes. */
  function installed() {
    return JSON.parse(localStorage.getItem(key) || '{}');
  }
  /** Install only the release published to the database's registered water directory. */
  async function update() {
    if (!config.atlasKey || !navigator.serviceWorker?.controller) throw Error('Offline service unavailable');
    lastAttempt = Date.now();
    const m = await request('/rest/v1/rpc/angler_water_manifest', {});
    const old = installed();
    await verifyManifest(m, config.atlasKey, old.date);
    const cache = await caches.open('angler-atlas:' + scope);
    if (old.hash !== m.sha256 || !(await cache.match(url(m.sha256)))) {
      const response = await fetch(source + m.commit + '/atlas.json.gz', {
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.timeout(60000),
      });
      const data = await decode(response, m);
      await cache.put(url(m.sha256), new Response(data, { headers: { 'Content-Type': 'application/json' } }));
    }
    const app = await import('./app.js');
    const before =
      localStorage.getItem('waterAlerts') === '1' && old.hash !== m.sha256 ? app.waterIdentities() : null;
    const next = {
      hash: m.sha256,
      date: m.asOf,
      checked: Date.now(),
      added: old.hash === m.sha256 ? old.added : [],
    };
    localStorage.setItem(key, JSON.stringify(next));
    await window.waterCatalogueChanged?.();
    if (before) {
      const known = new Set(before);
      next.added = app.waterIdentities().filter((id) => !known.has(id));
      localStorage.setItem(key, JSON.stringify(next));
      window.dispatchEvent(new Event('atlas-additions'));
    }
    for (const entry of await cache.keys())
      if (![url(m.sha256), url(old.hash)].includes(entry.url)) await cache.delete(entry);
    return m.asOf;
  }
  /** Deduplicate overlapping manual and scheduled updates. */
  function refresh() {
    return (updating ??= update().finally(() => {
      updating = undefined;
    }));
  }
  /** Skip background use when the angler disabled downloads. */
  function automatic() {
    if (
      Date.now() - lastAttempt > 900000 &&
      navigator.onLine &&
      config.atlasKey &&
      localStorage.getItem('autoAtlas') !== '0' &&
      !(Date.now() - installed().checked < 86400000)
    )
      refresh().catch(() => {});
  }
  return { installed, refresh, automatic };
}
