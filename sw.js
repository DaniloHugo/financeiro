// Service worker: deixa o app abrir sem internet.
// Estratégia "rede primeiro": sempre busca a versão mais nova no servidor (ignorando a cópia
// que o navegador guarda por alguns minutos); se estiver offline, usa a cópia guardada aqui.
// Os dados financeiros NÃO passam por aqui: ficam no aparelho e na sua conta.
const CACHE = 'financeiro-v8';
const ARQUIVOS = ['./', './index.html', './css/style.css', './js/importar.js', './js/app.js', './js/casa.js', './js/sync.js', './js/config.js', './manifest.webmanifest', './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(ARQUIVOS.map(u => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(nomes => Promise.all(nomes.filter(n => n !== CACHE).map(n => caches.delete(n))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    // "no-cache": confere com o servidor se o arquivo mudou, para nunca misturar versão velha com nova.
    fetch(url.href, { cache: 'no-cache', credentials: 'same-origin' })
      .then(resp => {
        if (resp.ok) { const copia = resp.clone(); caches.open(CACHE).then(c => c.put(url.pathname, copia)); }
        return resp;
      })
      .catch(() => caches.match(url.pathname, { ignoreSearch: true }).then(r => r || caches.match('./')))
  );
});
