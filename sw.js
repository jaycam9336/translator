// DRAFT service worker for the /draft/ preview. It is registered from /draft/sw.js, so its scope is
// /draft/ only. Cache Storage is shared per origin, so this worker must never delete the live app's
// caches: it only removes OLDER DRAFT caches, identified by the 'spanslator-draft-' prefix.
const CACHE_PREFIX = 'spanslator-draft-';
const CACHE = CACHE_PREFIX + 'v12';
const SCOPE_PATH = new URL(self.registration.scope).pathname; // e.g. /draft/
const ASSETS = ['./', './index.html', './app.js', './glossary.json', './ocr.js', './manifest.json', './icon-192.png', './icon-512.png', './apple-touch-icon.png'];
self.addEventListener('install', e => {
  // cache:'reload' bypasses the browser HTTP cache (GitHub Pages sends max-age=600)
  e.waitUntil(caches.open(CACHE)
    .then(c => Promise.all(ASSETS.map(a => fetch(new Request(a, { cache: 'reload' })).then(r => r.ok && c.put(a, r)).catch(() => {}))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k.startsWith(CACHE_PREFIX) && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Network-first for same-origin GET requests inside /draft/; the draft cache is only the offline fallback.
self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return; // never touch translation API calls
  if (!url.pathname.startsWith(SCOPE_PATH)) return;                  // never handle anything outside /draft/
  e.respondWith(
    fetch(req, { cache: 'no-store' }).then(res => {
      if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.open(CACHE).then(c => c.match(req, { ignoreSearch: true })).then(r => r || caches.open(CACHE).then(c => c.match('./index.html'))))
  );
});
