// App instalável do painel (PWA): registra o service worker, oferece "Instalar app" (Android/Chrome/computador),
// explica como instalar no iPhone (o Safari não tem botão de instalar) e avisa quando há versão nova.
// Nada de dado do painel é guardado pelo service worker (ver admin/sw.js).
import { $ } from './dom.js';
import { avisar } from './ui.js';

const CHAVE_DICA = 'caju_pwa_dica_ios';
const ENTRE_CHECAGENS = 10 * 60 * 1000;

export const estaInstalado = () => matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || navigator.standalone === true;
export const ehIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

const guardado = {
  ler: () => { try { return localStorage.getItem(CHAVE_DICA) === '1'; } catch { return false; } },
  gravar: () => { try { localStorage.setItem(CHAVE_DICA, '1'); } catch { /* sem armazenamento: o aviso só volta na próxima visita */ } },
};

export function criarPwa() {
  const botao = $('[data-instalar]');
  const dica = $('[data-pwa-dica]');
  let convite = null; // evento beforeinstallprompt (Chrome/Edge/Android)
  document.documentElement.classList.toggle('modo-app', estaInstalado());

  const atualizarBotao = () => {
    const instalado = estaInstalado();
    botao.hidden = instalado || !(convite || ehIos());
    if (instalado) dica.hidden = true;
  };

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // guarda o convite para mostrar no nosso botão
    convite = e;
    atualizarBotao();
  });
  window.addEventListener('appinstalled', () => {
    convite = null;
    atualizarBotao();
    avisar('App instalado! Abra pelo ícone da Caju na tela inicial.');
  });
  matchMedia('(display-mode: standalone)').addEventListener?.('change', () => {
    document.documentElement.classList.toggle('modo-app', estaInstalado());
    atualizarBotao();
  });

  botao.addEventListener('click', async () => {
    if (ehIos()) {
      dica.hidden = !dica.hidden; // no iPhone/iPad o botão mostra/esconde o passo a passo (o Safari não tem convite de instalação)
      return;
    }
    if (!convite) return;
    const c = convite;
    convite = null; // cada convite só vale uma vez
    try {
      await c.prompt(); // precisa ser chamado direto do toque (gesto da pessoa)
      await c.userChoice;
    } catch {
      /* o navegador recusou ou a pessoa fechou a janela: o botão volta quando ele oferecer de novo */
    }
    atualizarBotao();
  });
  $('[data-pwa-dica-fechar]').addEventListener('click', () => {
    dica.hidden = true;
    guardado.gravar();
  });
  // No iPhone/iPad o aviso aparece sozinho na primeira visita (e some para sempre ao fechar).
  if (ehIos() && !estaInstalado() && !guardado.ler()) dica.hidden = false;
  atualizarBotao();

  registrarServiceWorker();
}

function registrarServiceWorker() {
  // import.meta.hot só existe no servidor de desenvolvimento do Vite: lá não há service worker (cache velho confundiria). No build ele some.
  if (import.meta.hot || !('serviceWorker' in navigator)) return;
  let recarregar = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (recarregar) location.reload();
  });
  navigator.serviceWorker
    .register('/admin/sw.js', { scope: '/admin/', updateViaCache: 'none' })
    .then((registro) => {
      const oferecer = (novo) => {
        if (document.querySelector('[data-pwa-atualizar]')) return;
        const faixa = document.createElement('div');
        faixa.className = 'adm-pwa-atualizar';
        faixa.dataset.pwaAtualizar = '';
        faixa.setAttribute('role', 'status');
        const texto = document.createElement('span');
        texto.textContent = 'Nova versão do painel pronta. Atualize quando não estiver em ligação.';
        const ok = document.createElement('button');
        ok.type = 'button';
        ok.className = 'adm-btn adm-btn--mini';
        ok.textContent = 'Atualizar';
        ok.addEventListener('click', () => {
          recarregar = true;
          ok.disabled = true;
          novo.postMessage('PULAR_ESPERA');
        });
        faixa.append(texto, ok);
        document.body.append(faixa);
      };
      if (registro.waiting && navigator.serviceWorker.controller) oferecer(registro.waiting);
      registro.addEventListener('updatefound', () => {
        const novo = registro.installing;
        novo?.addEventListener('statechange', () => {
          if (novo.state === 'installed' && navigator.serviceWorker.controller) oferecer(novo);
        });
      });
      // O app fica aberto por dias no celular: confere se há versão nova quando a pessoa volta para ele.
      let ultima = Date.now();
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible' || Date.now() - ultima < ENTRE_CHECAGENS) return;
        ultima = Date.now();
        registro.update().catch(() => {});
      });
    })
    .catch(() => {}); // sem service worker o painel funciona igual, só não instala
}
