// PitchPulse: opens without a connection
const CACHE = 'pitchpulse-v1';
const SHELL = ['./', 'apple-touch-icon.png', 'icon-512.png', 'manifest.json'];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {}));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET') return;
  const font = /^fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
  if (url.origin !== location.origin && !font) return; // scores and news always come from the network
  const key = req.mode === 'navigate' ? './' : req;
  const fresh = fetch(req).then(res => {
    if (res.ok || res.type === 'opaque') { const copy = res.clone(); caches.open(CACHE).then(c => c.put(key, copy)); }
    return res;
  });
  // the newest version when the signal is good, the saved one when it isn't
  const saved = () => caches.match(key);
  const slow = new Promise(done => setTimeout(done, 3000)).then(saved);
  e.respondWith(Promise.race([fresh, slow.then(hit => hit || fresh)]).catch(() => saved().then(hit => hit || Response.error())));
  e.waitUntil(fresh.catch(() => {}));
});
