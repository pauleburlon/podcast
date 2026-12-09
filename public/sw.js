// App-shell cache so the app opens instantly / offline. Feeds are network-first with cache fallback.
// Audio is never routed through here (iOS needs native Range requests for streaming).
const VERSION = 'v10';
const SHELL = [
  './', './index.html', './style.css', './app.js', './ads.js', './manifest.webmanifest', './icons/icon-180.png', './icons/icon-192.png',
  './raw/css/tokens.css', './raw/css/fonts.css', './raw/css/bundle.css',
  './raw/fonts/Charter-Regular.woff2', './raw/fonts/Charter-Bold.woff2', './raw/fonts/Charter-Italic.woff2', './raw/fonts/RawSupplement-Regular.woff2',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(`shell-${VERSION}`).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.endsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // The API is this server locally and the Cloudflare Worker on GitHub Pages.
  const isApi = url.pathname.startsWith('/api/') && (url.origin === location.origin || url.hostname.endsWith('.workers.dev'));
  if (url.origin !== location.origin && !isApi) return;
  // Downloads are large and stored in IndexedDB by the app — never cache them here.
  // The network check must never come from a cache either: it would claim you are at home.
  if (url.pathname.startsWith('/api/media') || url.pathname.startsWith('/api/net')) return;

  if (isApi) {
    e.respondWith(
      fetch(e.request)
        .then((r) => {
          if (r.ok) {
            const copy = r.clone();
            caches.open(`api-${VERSION}`).then((c) => c.put(e.request, copy));
          }
          return r;
        })
        .catch(() => caches.match(e.request).then((r) => r || Response.error()))
    );
    return;
  }

  // cache: 'no-cache' revalidates with the server (GitHub Pages lets files be cached for 10 minutes),
  // so an update reaches the phone on the next start instead of up to 10 minutes later.
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then((r) => {
        if (r.ok) {
          const copy = r.clone();
          caches.open(`shell-${VERSION}`).then((c) => c.put(e.request, copy));
        }
        return r;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('./index.html')))
  );
});
