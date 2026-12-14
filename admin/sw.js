// Service worker do painel (PWA). Escopo: /admin/.
// REGRA DE OURO: nunca guarda dados do painel. Só arquivos do próprio app (JS/CSS/fontes com hash no nome) e a página "sem conexão". A API (/api), o WebSocket e as salas de reunião passam direto pela rede, sempre.
// A versão abaixo é trocada no build (vite.config.js) por um hash dos arquivos: cada deploy muda este arquivo e o navegador detecta a atualização.
const VERSAO = '__VERSAO__';
const CACHE_APP = `caju-admin-app-${VERSAO}`;
const CACHE_ARQUIVOS = 'caju-admin-arquivos';
const MAX_ARQUIVOS = 120;
const OFFLINE = '/admin/offline.html';
const BASICOS = [OFFLINE, '/admin/offline.js', '/admin/icones/icone-192.png'];

self.addEventListener('install', (evento) => {
  evento.waitUntil(caches.open(CACHE_APP).then((c) => c.addAll(BASICOS)));
});

self.addEventListener('activate', (evento) => {
  evento.waitUntil(
    (async () => {
      for (const nome of await caches.keys()) if (nome.startsWith('caju-admin-app-') && nome !== CACHE_APP) await caches.delete(nome);
      if (self.registration.navigationPreload) await self.registration.navigationPreload.enable().catch(() => {});
      await self.clients.claim();
    })(),
  );
});

// A página pede a troca de versão só quando a pessoa aperta "Atualizar" (não interrompe ligação nem lista de ligações).
self.addEventListener('message', (evento) => {
  if (evento.data === 'PULAR_ESPERA') self.skipWaiting();
});

const ehArquivoComHash = (caminho) => caminho.startsWith('/assets/');

async function aparar(cache) {
  const chaves = await cache.keys();
  for (const c of chaves.slice(0, Math.max(0, chaves.length - MAX_ARQUIVOS))) await cache.delete(c);
}

self.addEventListener('fetch', (evento) => {
  const pedido = evento.request;
  if (pedido.method !== 'GET') return; // POST/PATCH/DELETE: sempre rede
  const url = new URL(pedido.url);
  if (url.origin !== self.location.origin) return; // outros sites (ex.: Twilio): sempre rede

  // Abrir o painel: rede primeiro (a página nunca fica velha); sem internet, mostra a página "sem conexão".
  if (pedido.mode === 'navigate') {
    evento.respondWith(
      (async () => {
        try {
          return (await evento.preloadResponse) ?? (await fetch(pedido));
        } catch {
          return (await caches.match(OFFLINE)) ?? Response.error();
        }
      })(),
    );
    return;
  }

  // Página "sem conexão" e o ícone dela: vêm da cópia guardada na instalação (a página precisa abrir sem internet).
  if (BASICOS.includes(url.pathname)) {
    evento.respondWith(caches.match(pedido).then((guardado) => guardado ?? fetch(pedido)));
    return;
  }

  // Arquivos do app: o nome já leva o hash do conteúdo, então o que está guardado nunca fica desatualizado.
  if (ehArquivoComHash(url.pathname)) {
    evento.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_ARQUIVOS);
        const guardado = await cache.match(pedido);
        if (guardado) return guardado;
        const resposta = await fetch(pedido);
        if (resposta.status === 200 && resposta.type === 'basic') {
          await cache.put(pedido, resposta.clone());
          await aparar(cache);
        }
        return resposta;
      })(),
    );
  }
  // todo o resto (API, /ws, /reuniao, /l, logo): não é interceptado
});
