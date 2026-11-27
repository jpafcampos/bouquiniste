// sw.js — deixa o app funcionando offline
const VERSION = 'estante-v0.1.1';
const SHELL = [
  './', 'index.html', 'styles.css', 'app.js', 'db.js', 'sources.js', 'lib/dexie.min.js',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
];
const COVERS = 'estante-covers';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(k => k !== VERSION && k !== COVERS).map(k => caches.delete(k))
  )).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // arquivos do próprio app: cache primeiro, atualiza em segundo plano
  if (url.origin === self.location.origin) {
    e.respondWith(caches.open(VERSION).then(async (c) => {
      const hit = await c.match(req, { ignoreSearch: true });
      const net = fetch(req).then(r => { if (r.ok) c.put(req, r.clone()); return r; }).catch(() => hit);
      return hit || net;
    }));
    return;
  }

  // capas de livros: guarda para ver offline
  if (req.destination === 'image') {
    e.respondWith(caches.open(COVERS).then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      try {
        const r = await fetch(req);
        if (r.ok || r.type === 'opaque') c.put(req, r.clone());
        return r;
      } catch (err) { return Response.error(); }
    }));
  }
  // APIs (Google Books, Open Library, BrasilAPI): sempre rede
});
