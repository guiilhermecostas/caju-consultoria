// Contador de tempo e atividade (lado do navegador). Só roda para quem NÃO é o administrador principal, e a pessoa vê um aviso fixo.
// Envia: troca de área, clique em botão/link (pelo NOME do controle), e "ativo" a cada 30 s com a aba aberta e movimento na tela.
// NUNCA lê o que foi digitado: teclas só marcam "mexeu"; valores de campos, mensagens e notas não são acessados.
import { LIMITES_ATIVIDADE, OCIOSO_APOS_S, PASSO_ATIVO_S, limparAlvo } from '../../shared/atividade.js';

const ENVIA_A_CADA_MS = 10_000;
const MAX_FILA = 300;
const SELETOR_CLICAVEL = 'button, a[href], summary, [role=tab], select, input[type=checkbox], input[type=radio], input[type=file]';

/** Nome do controle clicado, sem dados pessoais (o servidor limpa de novo). */
export function nomeDoControle(el) {
  if (el.closest('[data-sem-rastro]')) return null;
  if (el.dataset.rastro) return limparAlvo(el.dataset.rastro);
  if (el.tagName === 'A') {
    const href = el.getAttribute('href') ?? '';
    if (/^(mailto:|tel:)/i.test(href)) return 'Link de contato';
    try {
      if (new URL(href, location.href).origin !== location.origin) return 'Link externo';
    } catch {
      return 'Link';
    }
  }
  const texto = el.getAttribute('aria-label') || (el.matches('input, select') ? el.closest('label')?.textContent : el.textContent) || el.name || el.tagName.toLowerCase();
  return limparAlvo(texto) || 'controle';
}

export function criarRastro({ aoSessaoExpirar = () => {} } = {}) {
  let ligado = false;
  let fila = [];
  let secao = null;
  let ultimoToque = 0;
  let timerAtivo = null;
  let timerEnvio = null;
  let enviando = false;
  const ouvintes = [];

  const agora = () => new Date().toISOString();
  const empilha = (e) => {
    fila.push({ ...e, em: agora() });
    if (fila.length > MAX_FILA) fila = fila.slice(-MAX_FILA); // aba offline por muito tempo: guarda só o mais recente
  };
  const escuta = (alvo, tipo, fn, opcoes) => {
    alvo.addEventListener(tipo, fn, opcoes);
    ouvintes.push(() => alvo.removeEventListener(tipo, fn, opcoes));
  };

  async function enviar({ saindo = false } = {}) {
    if (!fila.length || (enviando && !saindo)) return;
    const lote = fila.slice(0, LIMITES_ATIVIDADE.eventosPorEnvio);
    fila = fila.slice(lote.length);
    enviando = true;
    try {
      const r = await fetch('/api/admin/atividade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventos: lote }),
        credentials: 'same-origin',
        cache: 'no-store',
        keepalive: true, // sobrevive ao fechar a aba
      });
      if (r.status === 401) {
        if (ligado) aoSessaoExpirar({ status: 401 }); // (ao desligar de propósito, o 401 é esperado)
      }
      else if (!r.ok && r.status >= 500) fila = [...lote, ...fila].slice(-MAX_FILA); // erro do servidor: tenta de novo depois
      // 4xx (exceto 401): o lote é inválido, não adianta repetir
    } catch {
      fila = [...lote, ...fila].slice(-MAX_FILA); // sem rede: tenta de novo depois
    } finally {
      enviando = false;
    }
    if (fila.length && !saindo) setTimeout(enviar, 500); // sobrou mais de um lote
  }

  const mexeu = () => {
    ultimoToque = Date.now();
  };

  return {
    /** Liga o contador. Chame só para quem é medido. */
    iniciar() {
      if (ligado) return;
      ligado = true;
      ultimoToque = Date.now();
      for (const tipo of ['pointerdown', 'keydown', 'touchstart', 'wheel']) escuta(document, tipo, mexeu, { capture: true, passive: true });
      let ultimoMove = 0;
      escuta(document, 'pointermove', () => {
        const t = Date.now();
        if (t - ultimoMove > 1000) {
          ultimoMove = t;
          mexeu();
        }
      }, { capture: true, passive: true });
      escuta(document, 'scroll', mexeu, { capture: true, passive: true });
      escuta(document, 'click', (e) => {
        const alvo = e.target instanceof Element ? e.target.closest(SELETOR_CLICAVEL) : null;
        if (!alvo) return;
        const nome = nomeDoControle(alvo);
        if (nome) empilha({ t: 'clique', secao, alvo: nome });
      }, { capture: true });
      escuta(document, 'visibilitychange', () => {
        if (document.visibilityState === 'hidden') enviar({ saindo: true });
      });
      escuta(window, 'pagehide', () => enviar({ saindo: true }));
      timerAtivo = setInterval(() => {
        // só conta como trabalho: aba à vista E alguém mexeu na tela no último minuto
        if (document.visibilityState === 'visible' && Date.now() - ultimoToque <= OCIOSO_APOS_S * 1000) empilha({ t: 'ativo', secao });
      }, PASSO_ATIVO_S * 1000);
      timerEnvio = setInterval(enviar, ENVIA_A_CADA_MS);
    },

    /** O painel abriu outra área. */
    navegou(nova) {
      secao = nova;
      if (ligado) empilha({ t: 'navegacao', secao: nova });
    },

    /** Desliga (logout ou sessão expirada) e manda o que sobrou. */
    async parar() {
      if (!ligado) return;
      ligado = false;
      clearInterval(timerAtivo);
      clearInterval(timerEnvio);
      for (const f of ouvintes.splice(0)) f();
      await enviar({ saindo: true });
      fila = [];
      secao = null;
    },
  };
}
