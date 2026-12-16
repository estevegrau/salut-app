// Service worker: només guarda els fitxers de l'app per obrir-la sense xarxa.
const CACHE = 'pressio-v1';
const FITXERS = ['./', 'index.html', 'app.js', 'style.css', 'vendor/anthropic-sdk.js',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon.svg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FITXERS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // Xarxa primer (per tenir sempre l'última versió), memòria cau si no hi ha xarxa.
  e.respondWith(fetch(e.request)
    .then(r => { const c = r.clone(); caches.open(CACHE).then(cc => cc.put(e.request, c)); return r; })
    .catch(() => caches.match(e.request)));
});
