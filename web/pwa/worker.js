/* global files, release */
/** @type {ServiceWorkerGlobalScope} */
const worker = /** @type {any} */ (self);
const scope = worker.registration.scope;
const prefix = 'angler-shell:' + scope + ':';
const current = prefix + release;
/** Resolve public resources below this installation only. */
const urlFor = (path) => new URL(path, scope).href;

/** Verify each file so a partial deployment or a hosting fallback cannot poison the offline edition. */
async function install() {
  const cache = await caches.open(current);
  const paths = Object.keys(files);
  for (let offset = 0; offset < paths.length; offset += 8) {
    await Promise.all(
      paths.slice(offset, offset + 8).map(async (path) => {
        const url = urlFor(path);
        // Static hosting may canonicalize /index.html and /guide.html to extensionless URLs.
        const response = await fetch(path === 'index.html' ? scope : url, {
          cache: 'no-store',
          mode: 'same-origin',
          credentials: 'omit',
        });
        if (!response.ok) throw Error(path);
        const hash = await crypto.subtle.digest('SHA-256', await response.clone().arrayBuffer());
        if (Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('') !== files[path])
          throw Error(path);
        await cache.put(url, response);
      }),
    );
  }
}
worker.addEventListener('install', (event) => event.waitUntil(install()));
// Do not skip waiting. An open editor must finish against the edition that created it.
worker.addEventListener('activate', (event) =>
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith(prefix) && name !== current) await caches.delete(name);
      await worker.clients.claim();
    })(),
  ),
);
worker.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || !request.url.startsWith(scope) || request.headers.has('authorization'))
    return;
  const url = new URL(request.url);
  const path = url.pathname.slice(new URL(scope).pathname.length) || 'index.html';
  if (path === 'water-update.json' && /^[a-f0-9]{64}$/.test(url.searchParams.get('revision') || '')) {
    event.respondWith(
      caches
        .open('angler-atlas:' + scope)
        .then(async (cache) => (await cache.match(request)) || new Response(null, { status: 404 })),
    );
    return;
  }
  if (!Object.hasOwn(files, path)) return;
  event.respondWith(
    caches.open(current).then(async (cache) => (await cache.match(urlFor(path))) || fetch(request)),
  );
});
worker.addEventListener('push', (event) =>
  event.waitUntil(
    (async () => {
      const cache = await caches.open(current);
      const labels = await (await cache.match(urlFor('web-strings.json'))).json();
      const locale = worker.navigator.language.split('-')[0];
      await worker.registration.showNotification('Angler to Angler', {
        body: (labels[locale] || labels.en).notification,
        icon: urlFor('fish-192.png'),
        tag: 'angler-reminder',
      });
    })(),
  ),
);
worker.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const clients = await worker.clients.matchAll({ type: 'window' });
      const open = clients.find((client) => client.url.startsWith(scope));
      return open ? open.focus() : worker.clients.openWindow(scope);
    })(),
  );
});
