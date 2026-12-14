// Guarda la página en el celular para que abra sin señal. tools\publicar-campo.ps1 cambia VERSION en cada publicación.
const VERSION = 'crm-20261213-221411';
const ARCHIVOS = ['./', 'index.html', 'app.js', 'estilo.css', 'manifest.webmanifest', 'logo.png', 'icono-192.png', 'icono-512.png'];

self.addEventListener('install', e => {
  // cache 'reload': sin la copia del navegador (GitHub Pages la guarda 10 minutos), si no quedaría la página vieja.
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(ARCHIVOS.map(a => new Request(a, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  // Sólo las copias viejas de esta página (las de la página de campo, en el mismo sitio, no se tocan).
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('crm-') && k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('message', e => { if (e.data === 'actualizar') self.skipWaiting(); });

// Sólo la página (mismo sitio, GET). Lo que va al servidor de Google no pasa por acá.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(caches.open(VERSION).then(c => c.match(e.request, { ignoreSearch: true })).then(r => r || fetch(e.request)));
});
