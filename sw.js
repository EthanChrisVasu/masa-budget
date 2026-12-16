/**
 * MASA // PH Student Budget Vault — Service Worker (sw.js)
 * - Network-first app shell caching (always grabs fresh GitHub Pages pushes when online,
 *   still boots cleanly offline).
 * - Never interferes with Firebase Firestore / Auth live sync requests.
 * - Intercepts Android Web Share Target image shares (e.g. GCash / Gallery -> MASA Vault).
 */

const SHELL_CACHE = 'masa-vault-shell-v2';
const SHARE_CACHE = 'masa-shared-receipt-v1';
const SHELL_ASSETS = [
  './',
  './index.html',
  './masa-updates.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './icon-192-maskable.png',
  './icon-512-maskable.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_ASSETS).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== SHELL_CACHE && k !== SHARE_CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // 1. Handle Android Web Share Target (POST ./share-receipt)
  if (req.method === 'POST' && url.origin === self.location.origin && url.pathname.endsWith('/share-receipt')) {
    event.respondWith(
      (async () => {
        try {
          const formData = await req.formData();
          const file = formData.get('receipt');
          if (file && typeof file.arrayBuffer === 'function') {
            const shareCache = await caches.open(SHARE_CACHE);
            const buf = await file.arrayBuffer();
            const headers = new Headers({
              'Content-Type': file.type || 'image/jpeg',
              'X-Shared-Filename': encodeURIComponent(file.name || 'shared-receipt.jpg'),
            });
            await shareCache.put('./__shared_receipt__', new Response(buf, { headers }));
            return Response.redirect('./?shared_receipt=1', 303);
          }
        } catch (err) {
          // Fallback cleanly to app root
        }
        return Response.redirect('./', 303);
      })()
    );
    return;
  }

  // 2. Only cache GET requests for same-origin app shell (never touch Firebase/Auth/APIs)
  if (req.method !== 'GET') return;
  if (url.origin !== self.location.origin) return;

  // Network-first so GitHub Pages updates appear right away; fallback to cache offline
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(req);
        if (cached) return cached;
        if (req.mode === 'navigate') {
          return (await caches.match('./index.html')) || (await caches.match('./'));
        }
        return new Response('Offline', { status: 503 });
      })
  );
});
