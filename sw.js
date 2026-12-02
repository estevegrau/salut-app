/* Service worker: funcionament sense connexió i botons Sí/No de les notificacions web */
const CACHE = 'salut-v1.0.0';
const FITXERS = ['./', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FITXERS))); self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});
// Primer la xarxa (per tenir sempre l'última versió), si no hi ha connexió, la memòria cau.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then((r) => {
    const copia = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copia)); return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const clau = e.notification.data?.clau;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    if (clau && (e.action === 'presa' || e.action === 'no_presa')) cs.forEach((c) => c.postMessage({ tipus: 'presa', clau, estat: e.action }));
    if (cs[0]) return cs[0].focus();
    return self.clients.openWindow('./');
  }));
});
