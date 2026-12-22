// Rep 70 startet sofort aus dem Speicher, auch bei schlechtem oder ohne Empfang.
// Bei JEDER Änderung an der App die Nummer in CACHE erhöhen: Nur dann lädt der Browser
// im Hintergrund alle Dateien neu; beim nächsten Start (oder „Neu laden“) gilt die neue Version.
const CACHE = 'trainings-logbuch-v47';
const FILES = ['./', './index.html', './style.css', './app.js', './manifest.json', './icon.svg',
  './icon-192.png', './icon-512.png', './icon-maskable-512.png', './apple-touch-icon.png'];

// Alle Dateien frisch vom Server holen. Schlägt eine fehl, bleibt die bisherige Version aktiv.
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('trainings-logbuch-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Speicher zuerst, Netzwerk nur für Dateien, die nicht im Speicher liegen
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith(caches.open(CACHE)
    .then(c => c.match(e.request, { ignoreSearch: true }))
    .then(hit => hit || fetch(e.request)));
});
