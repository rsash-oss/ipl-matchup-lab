// Service Worker for IPL Matchup Lab (precomputed-data architecture).
// Precaches the app shell + players.json; data shards are
// stale-while-revalidate. No remote-dataset or query-engine handling.

const CACHE_NAME = 'ipl-matchup-lab-v5';

const SHELL_ASSETS = [
  './',
  './index.html',
  './app.js',
  './data-client.js',
  './format.js',
  './styles.css',
  './sw.js',
  './data/manifest.json',
  './data/players.json',
];

const NETWORK_FIRST_PATHS = new Set(['/index.html', '/app.js', '/data-client.js', '/format.js']);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => Promise.allSettled(SHELL_ASSETS.map((url) => cache.add(url))))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
    )
  );
  self.clients.claim();
});

function putInCache(request, response) {
  const clone = response.clone();
  caches.open(CACHE_NAME).then((cache) => cache.put(request, clone)).catch(() => {});
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  // Cross-origin (e.g. Chart.js CDN): plain network, no SW handling.
  if (url.origin !== self.location.origin) return;

  // Data shards: stale-while-revalidate.
  if (url.pathname.includes('/data/')) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const network = fetch(request)
          .then((response) => {
            if (response.ok) putInCache(request, response);
            return response;
          })
          .catch(() => cached);
        return cached || network;
      })
    );
    return;
  }

  // Code assets: network-first so deploys land immediately, cache offline.
  if (NETWORK_FIRST_PATHS.has(url.pathname) || url.pathname.endsWith('/')) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) putInCache(request, response);
          return response;
        })
        .catch(() => caches.match(request))
    );
    return;
  }

  // Everything else same-origin: cache-first, then network.
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.ok) putInCache(request, response);
        return response;
      });
    })
  );
});
