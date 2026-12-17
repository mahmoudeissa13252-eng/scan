/* Service Worker: يخزّن كل أصول التطبيق ويشتغل بدون إنترنت */
const CACHE = 'scanapp-v3-cache';

const SHELL = [
  'index.html',
  'css/app.css',
  'css/desktop.css',
  'css/theme.css',
  'manifest.webmanifest',
  'js/precache.js',
  'js/db.js',
  'js/vault.js',
  'js/imaging.js',
  'js/ocr.js',
  'js/pdfops.js',
  'js/app-core.js',
  'js/app-scan.js',
  'js/app-edit.js',
  'js/app-export.js',
  'js/app-library.js',
  'js/batch.js',
  'js/imaging-worker.js',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
  'icons/favicon-32.png'
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // نخزّن الملفات الصغيرة الأساسية، والباقي يتخزن من صفحة التطبيق نفسها
    await Promise.all(SHELL.map(async url => {
      try {
        const res = await fetch(url, { cache: 'reload' });
        if (res && res.ok) await cache.put(url, res.clone());
      } catch (e) { /* الملفات الكبيرة يتولاها التطبيق */ }
    }));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;

    try {
      const res = await fetch(req);
      if (res && res.ok && new URL(req.url).origin === self.location.origin) {
        cache.put(req, res.clone());
      }
      return res;
    } catch (e) {
      if (req.mode === 'navigate') {
        const shell = await cache.match('index.html');
        if (shell) return shell;
      }
      return new Response('غير متاح بدون إنترنت', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
  })());
});
