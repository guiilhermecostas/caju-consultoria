// Peças de tela usadas por várias áreas do painel: avisos, confirmação, datas, etiquetas. Texto de terceiros SEMPRE por textContent.
import './ui.css';
import { el } from './dom.js';

/** Aviso rápido no canto da tela (some sozinho). tipo: 'ok' | 'erro'. */
export function avisar(texto, tipo = 'ok') {
  let caixa = document.querySelector('[data-toasts]');
  if (!caixa) {
    caixa = el('div', { className: 'adm-toasts' });
    caixa.dataset.toasts = '';
    caixa.setAttribute('aria-live', 'polite');
    document.body.append(caixa);
  }
  const t = el('p', { className: `adm-toast adm-toast--${tipo}`, textContent: texto });
  t.setAttribute('role', tipo === 'erro' ? 'alert' : 'status');
  caixa.append(t);
  setTimeout(() => t.remove(), tipo === 'erro' ? 7000 : 3800);
}

/** Pergunta "tem certeza?" num diálogo próprio (nada de confirm() do navegador). Devolve true/false. */
export function confirmar({ titulo, texto = '', ok = 'Confirmar', perigo = false }) {
  return new Promise((resolver) => {
    const d = el('dialog', { className: 'adm-dialogo adm-dialogo--confirmar' });
    d.setAttribute('aria-labelledby', 'conf-titulo');
    const cancelar = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Voltar' });
    const aceitar = el('button', { className: `adm-btn ${perigo ? 'adm-btn--perigo' : ''}`, type: 'button', textContent: ok });
    d.append(el('h2', { id: 'conf-titulo', textContent: titulo }), ...(texto ? [el('p', { className: 'adm-sub', textContent: texto })] : []), el('div', { className: 'adm-dialogo__acoes' }, cancelar, aceitar));
    let resposta = false;
    cancelar.addEventListener('click', () => d.close());
    aceitar.addEventListener('click', () => {
      resposta = true;
      d.close();
    });
    d.addEventListener('close', () => {
      d.remove();
      resolver(resposta);
    });
    document.body.append(d);
    d.showModal();
    cancelar.focus();
  });
}

const fDH = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
const fHora = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
const fDia = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' });
export const dataHora = (iso) => (iso ? fDH.format(new Date(iso)) : '');
export const hora = (ms) => fHora.format(new Date(ms));
export const diaMes = (ms) => fDia.format(new Date(ms));
/** 'AAAA-MM-DD' → '10/12/2026' sem passar por fuso horário (a data é "de calendário"). */
export const dataCalendario = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d ?? '') ? `${d.slice(8)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '');
export const tamanhoLegivel = (b) => (b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${Math.round(b / 1024)} KB` : `${(b / 1024 / 1024).toFixed(1).replace('.', ',')} MB`);
export const iniciais = (nome) => (String(nome ?? '').trim().split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase() ?? '').join('') || '?');

/** Etiqueta colorida (a cor vem de uma lista fixa; valor desconhecido cai em cinza). */
export const CORES = ['laranja', 'amarelo', 'verde', 'azul', 'roxo', 'rosa', 'vermelho', 'cinza'];
export const chipEtiqueta = (e) => el('span', { className: `adm-etq adm-etq--${CORES.includes(e.cor) ? e.cor : 'cinza'}`, textContent: e.nome });

/** Mensagem de erro para mostrar à pessoa (e erro de campo quando houver). */
export const textoDoErro = (err) => (err?.campos ? Object.values(err.campos)[0] : null) ?? err?.message ?? 'Algo deu errado. Tente de novo.';

/** Bloqueia o botão enquanto a ação roda (evita clique duplo = envio duplicado). */
export async function comTrava(botao, acao) {
  if (botao.disabled) return undefined;
  botao.disabled = true;
  try {
    return await acao();
  } finally {
    botao.disabled = false;
  }
}

export function abas(itens, aoTrocar) {
  const barra = el('div', { className: 'adm-abas adm-abas--painel' });
  barra.setAttribute('role', 'tablist');
  const botoes = itens.map(([id, rotulo]) => {
    const b = el('button', { type: 'button', className: 'adm-aba', textContent: rotulo });
    b.setAttribute('role', 'tab');
    b.dataset.aba = id;
    b.addEventListener('click', () => marcar(id));
    barra.append(b);
    return b;
  });
  function marcar(id) {
    for (const b of botoes) {
      const ativa = b.dataset.aba === id;
      b.setAttribute('aria-selected', String(ativa));
      b.setAttribute('aria-pressed', String(ativa));
    }
    aoTrocar(id);
  }
  return { barra, marcar, rotular: (id, texto) => (botoes.find((b) => b.dataset.aba === id).textContent = texto) };
}

/** WhatsApp guardado como 55DDNNNNNNNNN → (DD) NNNNN-NNNN; qualquer outro texto volta como veio. */
export const formatarZap = (d) => {
  const m = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(d ?? '');
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : (d ?? '');
};
