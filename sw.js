// Service worker: deixa o app abrir sem internet.
// Estratégia "rede primeiro": sempre tenta a versão nova; se estiver offline, usa a cópia guardada.
// Os dados financeiros NÃO passam por aqui: ficam no localStorage do aparelho.
const CACHE = 'financeiro-v6';
const ARQUIVOS = ['./', './index.html', './css/style.css', './js/importar.js', './js/app.js', './js/casa.js', './js/sync.js', './js/config.js', './manifest.webmanifest', './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ARQUIVOS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(nomes => Promise.all(nomes.filter(n => n !== CACHE).map(n => caches.delete(n))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then(resp => {
        const copia = resp.clone();
        caches.open(CACHE).then(c => c.put(e.request, copia));
        return resp;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
