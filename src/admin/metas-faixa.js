// Faixa fixa no topo de TODAS as áreas do painel com as metas em andamento da pessoa: ela se lembra da meta a todo momento.
// Toque numa meta para ver os detalhes (nicho, região, prazo). Atualiza ao trocar de área, a cada 30 s e ao voltar para a aba.
import { chamar } from '../lib/http.js';
import { el } from './dom.js';
import { abrirDetalheMeta, barraDaMeta, textoAndamento } from './metas-ui.js';

const ATUALIZA_A_CADA_MS = 30_000;
const MAX_VISIVEIS = 2;

export function criarFaixaMetas({ raiz, usuario, aoSessaoExpirar, irPara = () => {}, aoMudou = () => {} }) {
  let ativas = [];
  let timer = null;
  let rodada = 0;
  let ligado = false;
  const ctx = { usuario, aoSessaoExpirar, aoMudou: () => atualizar().then(aoMudou), irPara };

  function desenhar() {
    raiz.hidden = ativas.length === 0;
    if (!ativas.length) return raiz.replaceChildren();
    const itens = ativas.slice(0, MAX_VISIVEIS).map((m) => {
      const b = el(
        'button',
        { className: 'adm-faixa-meta', type: 'button', 'data-rastro': 'Abrir meta da faixa' },
        el('span', { className: 'adm-faixa-meta__titulo', textContent: m.titulo }),
        el('span', { className: 'adm-faixa-meta__num', textContent: textoAndamento(m) }),
        barraDaMeta(m),
      );
      b.setAttribute('aria-label', `Meta: ${m.titulo}. ${textoAndamento(m)}. Toque para ver os detalhes.`);
      b.addEventListener('click', () => abrirDetalheMeta(ctx, m));
      return el('li', {}, b);
    });
    const resto = ativas.length - MAX_VISIVEIS;
    if (resto > 0) {
      const mais = el('button', { className: 'adm-faixa-meta adm-faixa-meta--mais', type: 'button', textContent: `+${resto} ${resto === 1 ? 'meta' : 'metas'}`, 'data-rastro': 'Ver todas as metas' });
      mais.addEventListener('click', () => irPara('metas'));
      itens.push(el('li', {}, mais));
    }
    raiz.replaceChildren(el('span', { className: 'adm-faixa-metas__rotulo', textContent: ativas.length === 1 ? 'Sua meta' : 'Suas metas' }), el('ul', { className: 'adm-faixa-metas__lista' }, ...itens));
  }

  async function atualizar() {
    if (!ligado) return;
    const minha = ++rodada;
    try {
      const r = await chamar('/admin/metas/minhas');
      if (minha !== rodada || !ligado) return;
      ativas = r.metas.filter((m) => m.status === 'ativa').sort((a, b) => a.prazo.localeCompare(b.prazo));
      desenhar();
    } catch (err) {
      aoSessaoExpirar(err); // outro erro (rede, servidor): mantém o que já está na tela
    }
  }

  const aoVoltar = () => {
    if (document.visibilityState === 'visible') atualizar();
  };

  return {
    iniciar() {
      if (ligado) return;
      ligado = true;
      atualizar();
      timer = setInterval(() => document.visibilityState === 'visible' && atualizar(), ATUALIZA_A_CADA_MS);
      document.addEventListener('visibilitychange', aoVoltar);
    },
    atualizar,
    parar() {
      ligado = false;
      rodada += 1;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', aoVoltar);
      ativas = [];
      raiz.hidden = true;
      raiz.replaceChildren();
    },
  };
}
