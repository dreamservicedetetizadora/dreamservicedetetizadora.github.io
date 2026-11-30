// Service worker: guarda o aplicativo no celular para abrir sem internet.
// Ao publicar uma versão nova, mude VERSAO (o script de publicação faz isso sozinho).
const VERSAO = '0.6.1-9c44b434';
const CACHE = 'dream-tecnico-' + VERSAO;
const ARQUIVOS = [
  './',
  'index.html',
  'estilo.css',
  'config.js',
  'manifest.webmanifest',
  'js/app.js',
  'js/api.js',
  'js/db.js',
  'js/faes.js',
  'js/hash.js',
  'js/midia.js',
  'js/calculo.js',
  'js/pdf.js',
  'vendor/jspdf.umd.min.js',
  'painel.html',
  'js/painel.js',
  'icones/icone-192.png',
  'icones/icone-512.png',
  'icones/icone-maskable-512.png',
  'icones/apple-touch-icon.png',
  'icones/favicon-32.png'
];

self.addEventListener('install', ev => {
  ev.waitUntil(caches.open(CACHE).then(c => c.addAll(ARQUIVOS.map(a => new Request(a, { cache: 'reload' })))));
});

self.addEventListener('activate', ev => {
  ev.waitUntil((async () => {
    const nomes = await caches.keys();
    await Promise.all(nomes.filter(n => n.startsWith('dream-tecnico-') && n !== CACHE).map(n => caches.delete(n)));
    await self.clients.claim();
  })());
});

// O técnico escolhe a hora de atualizar (botão "Atualizar agora"), para não recarregar no meio de um registro.
self.addEventListener('message', ev => {
  if (ev.data === 'ATUALIZAR') self.skipWaiting();
});

self.addEventListener('fetch', ev => {
  const req = ev.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // API do Google e Maps: sempre direto pela internet

  if (req.mode === 'navigate') {
    // painel.html é do escritório (precisa de internet); o resto abre o aplicativo do técnico
    if (url.pathname.endsWith('/painel.html')) { ev.respondWith(fetch(req).catch(() => caches.match('painel.html'))); return; }
    ev.respondWith(caches.match('index.html').then(r => r || fetch(req)));
    return;
  }
  ev.respondWith(caches.match(req, { ignoreSearch: true }).then(r => r || fetch(req)));
});
