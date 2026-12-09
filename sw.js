// O Tear de bolso funciona sem rede: guarda o próprio app no celular.
// O texto do livro nunca passa por aqui (fica no IndexedDB e vai direto ao GitHub).
const VERSAO = 'tear-1.12.0-8d880774';
const ARQUIVOS = ["./","capa.jpg","celular.css","celular.js","cofre.js","folha.css","folha.js","fontes/eb-garamond-latin-400-italic.woff2","fontes/eb-garamond-latin-400-normal.woff2","fontes/eb-garamond-latin-500-normal.woff2","fontes/fontes.css","fontes/im-fell-english-latin-400-italic.woff2","fontes/im-fell-english-latin-400-normal.woff2","fontes/im-fell-english-sc-latin-400-normal.woff2","fontes/spectral-latin-300-italic.woff2","fontes/spectral-latin-300-normal.woff2","fontes/spectral-latin-400-italic.woff2","fontes/spectral-latin-400-normal.woff2","fontes/spectral-latin-500-normal.woff2","icones/icone-180.png","icones/icone-192.png","icones/icone-512.png","icones/icone-mascara-512.png","manifest.webmanifest","manuscrito.js"];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSAO).then((c) => c.addAll(ARQUIVOS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSAO).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  // rede primeiro (para receber versões novas do app), o guardado se não houver rede
  e.respondWith(
    fetch(e.request).then((r) => {
      if (r.ok) { const copia = r.clone(); caches.open(VERSAO).then((c) => c.put(e.request, copia)); }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('./')))
  );
});
