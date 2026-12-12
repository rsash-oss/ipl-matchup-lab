// Service Worker for IPL Matchup Lab (Option A)
// Caches static assets and DuckDB WASM bundle for offline-first loading

const CACHE_NAME = 'ipl-matchup-lab-v3';
const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/app.js',
];

// NET-01: CDN assets cached for offline resilience
const CDN_ASSETS = [
  'https://cdn.jsdelivr.net/npm/@picocss/pico@2/css/pico.min.css',
  'https://cdn.jsdelivr.net/npm/chart.js@4.4.3/dist/chart.umd.min.js',
  'https://cdn.jsdelivr.net/npm/alpinejs@3.14.1/dist/cdn.min.js',
  'https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.29.0/+esm',
];

const ALL_ASSETS = [...STATIC_ASSETS, ...CDN_ASSETS];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ALL_ASSETS).catch((err) => {
        console.warn('[SW] Some CDN assets failed to cache:', err);
        // Continue even if some assets fail
      });
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Network-first for Parquet endpoint (freshness is critical)
  if (url.hostname === 'api.tigzig.com') {
    event.respondWith(
      fetch(event.request).catch(() => {
        // If network fails, we can't serve stale Parquet data
        // Return error response that app will handle
        return new Response('Network unavailable', { status: 503 });
      })
    );
    return;
  }

  // NETWORK-FIRST for app.js (always fetch fresh code, fallback to cache)
  if (url.pathname === '/app.js') {
    event.respondWith(
      fetch(event.request).then((response) => {
        if (response.ok) {
          const responseClone = response.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseClone);
          });
        }
        return response;
      }).catch(() => {
        // Fallback to cached version if network is unavailable
        return caches.match(event.request);
      })
    );
    return;
  }

  // Cache-first for static assets and CDN resources
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((response) => {
        // Cache successful responses
        if (response.ok) {
          const responseClone = response.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseClone);
          });
        }
        return response;
      });
    })
  );
});
