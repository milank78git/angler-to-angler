const encoder = new TextEncoder();
const vault = 'angler.pwa.v1';
/** Bound the argument list even for large encrypted reminder sets. */
export function base64(data) {
  const bytes = new Uint8Array(data);
  let value = '';
  for (let offset = 0; offset < bytes.length; offset += 16384)
    value += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  return btoa(value);
}
/** Decode a stored binary value. */
export function bytes(text) {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}
/** Generate a fresh salt, key or IV. */
function random(size) {
  return crypto.getRandomValues(new Uint8Array(size));
}
/** Derive a wrapping key without retaining the password. */
async function derive(secret, salt) {
  const input = await crypto.subtle.importKey('raw', encoder.encode(secret), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000 },
    input,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}
/** Import an AES key for local authenticated encryption only. */
function aes(value) {
  return crypto.subtle.importKey('raw', value, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
/** Use a distinct IV on each write, including refresh token rotation. */
async function seal(key, data) {
  const iv = random(12);
  return { iv: base64(iv), data: base64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data)) };
}
/** Authenticate the complete ciphertext before exposing any identity information. */
async function open(key, box) {
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(box.iv) }, key, bytes(box.data));
}
/** Exclude the bearer token and scope the offline grant to one backend and legal revision. */
export function eligible(account, config, now = Date.now()) {
  return (
    account.origin === config.url &&
    account.revision === config.revision &&
    ['adult', 'teen', 'child'].includes(account.band) &&
    account.verified <= now &&
    now - account.verified < 7 * 86400000
  );
}
/** Serialize encrypted writes and prevent stale refreshes after logout or account replacement. */
function unlocked(key, record, account) {
  let queue = Promise.resolve();
  let active = true;
  /** Only the current vault instance may rotate its stored secrets. */
  function save() {
    queue = queue
      .catch(() => {})
      .then(async () => {
        const snapshot = { ...account, access: undefined, expires: 0 };
        record.box = await seal(key, encoder.encode(JSON.stringify(snapshot)));
        if (active) localStorage.setItem(vault, JSON.stringify(record));
      });
    return queue;
  }
  /** Remove credentials while retaining the private journal for the next verified sign-in. */
  function forget() {
    active = false;
    localStorage.removeItem(vault);
  }
  /** Add a platform credential only if the authenticator supports a real PRF secret. */
  async function addKey(password) {
    const raw = await open(await derive(password, bytes(record.salt)), record.wrap);
    const salt = random(32);
    const credential = await navigator.credentials.create({
      publicKey: {
        challenge: random(32),
        rp: { name: 'Angler to Angler' },
        user: { id: random(32), name: account.name, displayName: account.name },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required' },
        extensions: { prf: { eval: { first: salt } } },
      },
    });
    if (!(credential instanceof PublicKeyCredential)) throw Error('Credential unavailable');
    const id = base64(credential.rawId);
    const wrapping = await platformKey({ id, salt: base64(salt) });
    record.platform = { id, salt: base64(salt), wrap: await seal(wrapping, raw) };
    await save();
  }
  return { account, save, forget, addKey };
}
/** Use authenticator-backed decryption. A successful assertion alone cannot release the journal. */
async function platformKey(record) {
  const response = await navigator.credentials.get({
    publicKey: {
      challenge: random(32),
      userVerification: 'required',
      allowCredentials: [{ type: 'public-key', id: bytes(record.id) }],
      extensions: { prf: { eval: { first: bytes(record.salt) } } },
    },
  });
  if (!(response instanceof PublicKeyCredential)) throw Error('Cancelled');
  const secret = response.getClientExtensionResults().prf?.results?.first;
  if (!secret) throw Error('PRF unavailable');
  return aes(secret);
}
/** Keep the offline key separate from the network and rotate it at every new sign-in. */
export async function provision(account, password) {
  if (password.length < 8) throw Error('Short password');
  const salt = random(16),
    raw = random(32);
  const record = { salt: base64(salt), wrap: await seal(await derive(password, salt), raw) };
  const result = unlocked(await aes(raw), record, account);
  await result.save();
  return result;
}
/** Report supported local unlock options without exposing the last user's profile. */
export function options() {
  const item = JSON.parse(localStorage.getItem(vault) || 'null');
  return { saved: Boolean(item), platform: Boolean(item?.platform && globalThis.PublicKeyCredential) };
}
/** Require password or platform decryption even when the network is unavailable. */
export async function unlock(password = undefined) {
  const record = JSON.parse(localStorage.getItem(vault));
  const raw =
    password === undefined
      ? await open(await platformKey(record.platform), record.platform.wrap)
      : await open(await derive(password, bytes(record.salt)), record.wrap);
  const key = await aes(raw);
  return unlocked(key, record, JSON.parse(new TextDecoder().decode(await open(key, record.box))));
}
