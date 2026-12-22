// Guarda la página en la tablet para que abra sin señal. Al cambiar la página, subir VERSION (tools\publicar-campo.ps1 lo hace solo).
const VERSION = 'campo-20261222-200835';
const ARCHIVOS = ['./', 'index.html', 'esquema.js', 'app.js', 'estilo.css', 'manifest.webmanifest', 'logo.png', 'icono-192.png', 'icono-512.png'];

self.addEventListener('install', e => {
  // cache 'reload': sin la copia del navegador (GitHub Pages la guarda 10 minutos), si no quedaría la página vieja.
  // skipWaiting: la versión nueva se usa enseguida (la página se recarga sola; lo cargado ya está guardado en la tablet).
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(ARCHIVOS.map(a => new Request(a, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  // Sólo las copias viejas de esta página: otc-programas (los PDF del programa que bajó la tablet), otc-eventos (las fotos de los
  // eventos para firmar), otc-capacitaciones (las presentaciones) y las de la página del CRM
  // (crm-…, en el mismo sitio) quedan.
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION && k !== 'otc-programas' && k !== 'otc-eventos' && k !== 'otc-capacitaciones' && !k.startsWith('crm-')).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('message', e => { if (e.data === 'actualizar') self.skipWaiting(); });

// Sólo la página (mismo sitio, GET). Lo que va al servidor de Google no pasa por acá.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request)));
});
