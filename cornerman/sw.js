/* Offline service worker for Cornerman. The page is network-first and its
 * assets cache-first. The pose library and model (about 20 MB, pinned
 * versions) go in their own cache, so a new app version never re-downloads
 * them and the camera coach works offline after its first use. */
const CACHE = 'cornerman-v3', POSE = 'cornerman-pose-1.5.0';
const ASSETS = ['./', './index.html', './engine.js', './motion.js', './fighter.js', './fighter.bin', './three.module.min.js', './manifest.json', './display-900.woff2', './icon.svg', './icon-180.png', './icon-192.png', './icon-512.png'];
const isPose = (u) => u.href.startsWith('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@') || u.href.startsWith('https://storage.googleapis.com/mediapipe-models/');

self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(
  // Other apps share this origin: only ever clear our own old caches.
  caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('cornerman-') && k !== CACHE && k !== POSE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
));
function cacheFirst(req, name) {
  return caches.open(name).then((c) => c.match(req).then((hit) => hit || fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; })));
}
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (isPose(url)) return e.respondWith(cacheFirst(e.request, POSE));
  if (url.origin !== location.origin) return;
  if (e.request.mode === 'navigate') {
    return e.respondWith(fetch(e.request).then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put('./index.html', copy)); } return res; }).catch(() => caches.match('./index.html')));
  }
  e.respondWith(cacheFirst(e.request, CACHE));
});
