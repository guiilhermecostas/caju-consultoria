// Overview: o dia de hoje em números simples (primeiro contato, ligações, retornos, reuniões e contratos), cada um com o total, a
// comparação com ontem em % (até a mesma hora, que é a comparação justa) e o desempenho hora a hora. Tudo vem pronto do servidor
// (GET /api/admin/overview, horário de São Paulo); aqui só se desenha. Gráficos em CSS puro, sem biblioteca. Texto sempre por textContent.
import { METRICAS, rotuloMetrica, textoVariacao } from '../../shared/desempenho.js';
import { formatarReais } from '../../shared/kpi.js';
import { chamar } from '../lib/http.js';
import { el } from './dom.js';
import { avisar, textoDoErro } from './ui.js';
import './overview.css';

const ATUALIZAR_MS = 60_000; // a tela se atualiza sozinha enquanto está aberta e visível
const FUSO = 'America/Sao_Paulo';
const fHora = new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fDia = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });

const num = (n) => Number(n || 0).toLocaleString('pt-BR');
const hh = (h) => `${String(h).padStart(2, '0')}h`;
const diaLongo = (dia) => fDia.format(new Date(`${dia}T12:00:00Z`));
const reaisCurto = (c) => (c >= 100_000 ? `${(c / 100_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil` : formatarReais(c).replace(',00', '').replace('R$ ', ''));

/** O número grande de cada medida e o mesmo número em outras janelas, já formatados (dinheiro nos contratos, quantidade nas demais). */
function formatar(m, valor) {
  return m.id === 'contratos' && !m.restrito ? formatarReais(valor) : num(valor);
}

/** Frase curta sobre a variação, sem depender só da cor. */
function frase(m) {
  const v = m.variacao;
  if (v.tipo === 'novo') return 'ontem foi zero';
  if (v.tipo === 'igual') return m.hoje === 0 && m.ontemAteAgora === 0 ? 'sem movimento ainda' : 'igual a ontem';
  return 'vs ontem até agora';
}

export function criarOverview({ raiz, aoSessaoExpirar }) {
  const estado = { dados: null, escolhida: 'primeiros-contatos', carregando: false };
  const refs = {};
  let montado = false;
  let rodada = 0;
  let timer = null;

  const falha = (err) => {
    if (aoSessaoExpirar(err)) return true;
    avisar(textoDoErro(err), 'erro');
    return false;
  };

  function montar() {
    if (montado) return;
    montado = true;
    refs.dia = el('h2', { className: 'ov-dia' });
    refs.sub = el('p', { className: 'adm-pequeno ov-sub', role: 'status' });
    refs.atualizar = el('button', { type: 'button', className: 'adm-btn adm-btn--fantasma adm-btn--mini', textContent: 'Atualizar' });
    refs.atualizar.addEventListener('click', () => carregar(true));
    refs.aviso = el('p', { className: 'adm-aviso', hidden: true });
    refs.cartoes = el('div', { className: 'ov-cartoes' });
    refs.detalhe = el('section', { className: 'adm-cartao ov-detalhe', 'aria-label': 'Desempenho por horário' });
    raiz.replaceChildren(
      el('div', { className: 'ov-topo' }, el('div', {}, refs.dia, refs.sub), refs.atualizar),
      refs.aviso,
      refs.cartoes,
      refs.detalhe,
    );
  }

  /* ───────── dados ───────── */
  async function carregar(avisarErro = false) {
    const minha = ++rodada; // só a resposta mais nova vale
    estado.carregando = true;
    refs.cartoes.setAttribute('aria-busy', 'true');
    if (!estado.dados) refs.sub.textContent = 'Carregando…';
    try {
      const r = await chamar('/admin/overview');
      if (minha !== rodada) return;
      estado.dados = r;
      desenhar();
    } catch (err) {
      if (minha !== rodada) return;
      if (!falha(err) && !estado.dados) refs.sub.textContent = textoDoErro(err);
      else if (avisarErro) refs.sub.textContent = 'Não consegui atualizar agora. Mostrando os últimos números.';
    } finally {
      if (minha === rodada) {
        estado.carregando = false;
        refs.cartoes.removeAttribute('aria-busy');
      }
    }
  }

  /* ───────── desenho ───────── */
  function desenhar() {
    const d = estado.dados;
    refs.dia.textContent = `Hoje · ${diaLongo(d.dia)}`;
    refs.sub.textContent = `Atualizado às ${fHora.format(new Date(d.geradoEm))}. Os % comparam com ontem até esta mesma hora (${hh(d.horaAtual)}).`;
    refs.aviso.hidden = !d.truncado;
    if (d.truncado) refs.aviso.textContent = 'Há registros demais: os números mais antigos podem estar incompletos.';
    refs.cartoes.replaceChildren(...d.metricas.map(cartao));
    desenharDetalhe();
  }

  function faixaDeHoras(m, horaAtual) {
    let ini = 8;
    let fim = Math.max(18, horaAtual);
    for (let h = 0; h < 24; h++) {
      if (m.horasHoje[h] > 0 || m.horasOntem[h] > 0) {
        ini = Math.min(ini, h);
        fim = Math.max(fim, h);
      }
    }
    return [ini, Math.min(fim, 23)];
  }

  function minibarras(m, horaAtual) {
    const [ini, fim] = faixaDeHoras(m, horaAtual);
    const pico = Math.max(1, ...m.horasHoje.slice(ini, fim + 1));
    const barras = el('span', { className: 'ov-mini', 'aria-hidden': 'true' });
    for (let h = ini; h <= fim; h++) {
      const b = el('i', { className: h > horaAtual ? 'ov-mini__futuro' : '' });
      b.style.height = m.horasHoje[h] > 0 ? `${Math.max(12, Math.round((m.horasHoje[h] / pico) * 100))}%` : '6%';
      if (m.horasHoje[h] > 0) b.classList.add('ov-mini__tem');
      barras.append(b);
    }
    return barras;
  }

  function cartao(m) {
    const info = METRICAS.find((x) => x.id === m.id);
    const selecionado = estado.escolhida === m.id;
    const v = m.variacao;
    const principal = formatar(m, m.hoje);
    const botao = el(
      'button',
      { type: 'button', className: `ov-cartao${selecionado ? ' ov-cartao--escolhido' : ''}`, 'aria-pressed': String(selecionado) },
      el('span', { className: 'ov-cartao__rotulo', textContent: info.rotulo }),
      el('span', { className: 'ov-cartao__valor', textContent: principal }),
      el('span', { className: `ov-var ov-var--${v.tipo}` }, el('b', { textContent: textoVariacao(v) }), el('span', { textContent: ` ${frase(m)}` })),
      el('span', { className: 'ov-cartao__sub', textContent: sub(m) }),
      m.restrito ? el('span', { className: 'ov-cartao__sub', textContent: 'Valor em R$: só para quem tem acesso total.' }) : minibarras(m, estado.dados.horaAtual),
    );
    botao.setAttribute('aria-label', `${info.rotulo}: ${principal} hoje. ${textoVariacao(v)} ${frase(m)}. Ontem até agora ${formatar(m, m.ontemAteAgora)}. Ver por horário.`);
    botao.addEventListener('click', () => {
      estado.escolhida = m.id;
      desenhar();
      refs.detalhe.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    });
    return botao;
  }

  function sub(m) {
    const qt = m.id === 'contratos' && !m.restrito ? ` · ${num(m.qtd.hoje)} ${m.qtd.hoje === 1 ? 'contrato' : 'contratos'}` : '';
    return `Ontem: ${formatar(m, m.ontemAteAgora)} até agora · ${formatar(m, m.ontemTotal)} no dia${qt}`;
  }

  function desenharDetalhe() {
    const d = estado.dados;
    const m = d.metricas.find((x) => x.id === estado.escolhida) ?? d.metricas[0];
    const info = METRICAS.find((x) => x.id === m.id);
    if (m.restrito) {
      refs.detalhe.replaceChildren(el('h3', { className: 'ov-detalhe__titulo', textContent: `${info.rotulo} por horário` }), el('p', { className: 'adm-sub', textContent: 'O detalhe por horário (em reais) é só de quem tem acesso total. Você vê aqui quantos contratos foram fechados hoje.' }));
      return;
    }
    const [ini, fim] = faixaDeHoras(m, d.horaAtual);
    const pico = Math.max(1, ...m.horasHoje.slice(ini, fim + 1), ...m.horasOntem.slice(ini, fim + 1));
    const dinheiro = m.id === 'contratos';
    const fmtBarra = (n) => (dinheiro ? reaisCurto(n) : num(n));
    const grade = el('ol', { className: 'ov-grafico', 'aria-label': `${info.rotulo} por horário, hoje e ontem` });
    let horaPico = null;
    for (let h = ini; h <= fim; h++) {
      if (m.horasHoje[h] > 0 && (horaPico == null || m.horasHoje[h] > m.horasHoje[horaPico])) horaPico = h;
      const futura = h > d.horaAtual;
      const ontem = el('i', { className: 'ov-barra ov-barra--ontem' });
      const hoje = el('i', { className: 'ov-barra ov-barra--hoje' });
      ontem.style.height = m.horasOntem[h] > 0 ? `${Math.max(4, Math.round((m.horasOntem[h] / pico) * 100))}%` : '0';
      hoje.style.height = !futura && m.horasHoje[h] > 0 ? `${Math.max(4, Math.round((m.horasHoje[h] / pico) * 100))}%` : '0';
      const coluna = el(
        'li',
        { className: `ov-coluna${futura ? ' ov-coluna--futura' : ''}${h === d.horaAtual ? ' ov-coluna--agora' : ''}` },
        el('span', { className: 'ov-coluna__valor', textContent: !futura && m.horasHoje[h] > 0 ? fmtBarra(m.horasHoje[h]) : '' }),
        el('span', { className: 'ov-coluna__barras', 'aria-hidden': 'true' }, ontem, hoje),
        el('span', { className: 'ov-coluna__hora', textContent: hh(h) }),
      );
      coluna.setAttribute('aria-label', `${hh(h)}: hoje ${futura ? 'ainda não chegou' : formatar(m, m.horasHoje[h])}, ontem ${formatar(m, m.horasOntem[h])}`);
      grade.append(coluna);
    }
    const legenda = el('p', { className: 'ov-legenda' }, el('span', { className: 'ov-legenda__item' }, el('i', { className: 'ov-barra ov-barra--hoje' }), 'Hoje'), el('span', { className: 'ov-legenda__item' }, el('i', { className: 'ov-barra ov-barra--ontem' }), 'Ontem'));
    const resumo = horaPico == null ? 'Ainda sem movimento hoje.' : `Melhor horário de hoje: ${hh(horaPico)} (${formatar(m, m.horasHoje[horaPico])}).`;
    refs.detalhe.replaceChildren(
      el('div', { className: 'ov-detalhe__topo' }, el('h3', { className: 'ov-detalhe__titulo', textContent: `${rotuloMetrica(m.id)} por horário` }), legenda),
      el('p', { className: 'adm-pequeno', textContent: `${info.ajuda} ${resumo}` }),
      el('div', { className: 'ov-rolagem' }, grade),
    );
  }

  /* ───────── ciclo de vida ───────── */
  function parar() {
    clearInterval(timer);
    timer = null;
    document.removeEventListener('visibilitychange', aoVoltar);
  }
  function aoVoltar() {
    if (document.visibilityState === 'visible' && !raiz.hidden) carregar();
  }

  return {
    abrir() {
      montar();
      carregar();
      parar();
      timer = setInterval(() => document.visibilityState === 'visible' && !raiz.hidden && carregar(), ATUALIZAR_MS);
      document.addEventListener('visibilitychange', aoVoltar);
    },
    fechar: parar,
  };
}
