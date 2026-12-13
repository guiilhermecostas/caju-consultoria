// Desempenho por pessoa e por nicho (aba Atividade, só dono): as MESMAS sete medidas do Overview, somadas num período e
// comparadas com o período anterior de mesmo tamanho. Serve para saber quem rende mais e quais nichos fecham mais.
// Os números vêm prontos do servidor (GET /api/admin/desempenho). Nomes de pessoas e de nichos: sempre por textContent.
import { rotuloFuncao } from '../../shared/acesso.js';
import { METRICAS, PERIODOS_DESEMPENHO, textoVariacao } from '../../shared/desempenho.js';
import { formatarReais } from '../../shared/kpi.js';
import { chamar } from '../lib/http.js';
import { baixarCsv } from './csv.js';
import { el } from './dom.js';
import { avisar, dataCalendario, textoDoErro } from './ui.js';
import './desempenho.css';

const num = (n) => Number(n || 0).toLocaleString('pt-BR');
const fmt = (id, v) => (id === 'contratos' ? formatarReais(v) : num(v));

export function criarDesempenho({ raiz, aoSessaoExpirar }) {
  const estado = { periodo: '7d', dados: null, ordem: { pessoas: 'contratos', nichos: 'contratos' } };
  const refs = {};
  let montado = false;
  let rodada = 0;

  function montar() {
    montado = true;
    const periodos = el('div', { className: 'dsp-periodos', role: 'radiogroup', 'aria-label': 'Período' });
    for (const p of PERIODOS_DESEMPENHO) {
      const id = `dsp-periodo-${p.id}`;
      periodos.append(el('input', { type: 'radio', name: 'dsp-periodo', value: p.id, id, checked: p.id === estado.periodo }), el('label', { htmlFor: id, textContent: p.rotulo }));
    }
    periodos.addEventListener('change', (e) => {
      if (e.target.name !== 'dsp-periodo') return;
      estado.periodo = e.target.value;
      carregar();
    });
    refs.atualizar = el('button', { type: 'button', className: 'adm-btn adm-btn--fantasma adm-btn--mini', textContent: 'Atualizar' });
    refs.atualizar.addEventListener('click', () => carregar());
    refs.status = el('p', { className: 'adm-pequeno dsp-status', role: 'status' });
    refs.corpo = el('div', { className: 'dsp-corpo' });
    raiz.replaceChildren(
      el('p', { className: 'adm-sub', textContent: 'As mesmas sete medidas do Overview, por pessoa e por nicho, para você ver quem rende mais e onde estão as vendas. O % compara com o período anterior de mesmo tamanho (no mesmo ponto do tempo).' }),
      el('div', { className: 'dsp-barra' }, periodos, refs.atualizar),
      refs.status,
      refs.corpo,
    );
  }

  async function carregar() {
    const minha = ++rodada;
    refs.status.textContent = 'Calculando…';
    refs.corpo.setAttribute('aria-busy', 'true');
    try {
      const r = await chamar(`/admin/desempenho?periodo=${encodeURIComponent(estado.periodo)}`);
      if (minha !== rodada) return;
      estado.dados = r;
      desenhar();
    } catch (err) {
      if (minha !== rodada) return;
      if (!aoSessaoExpirar(err)) {
        refs.status.textContent = textoDoErro(err);
        avisar(textoDoErro(err), 'erro');
      }
    } finally {
      if (minha === rodada) refs.corpo.removeAttribute('aria-busy');
    }
  }

  function celula(id, c, melhor) {
    const v = c.variacao;
    const principal = fmt(id, c.atual);
    const extra = id === 'contratos' && c.quantidade ? ` · ${num(c.quantidade)}` : '';
    const td = el(
      'td',
      { className: melhor ? 'dsp-melhor' : '' },
      el('span', { className: 'dsp-num', textContent: principal + extra }),
      el('span', { className: `dsp-var dsp-var--${v.tipo}`, textContent: textoVariacao(v), title: `Período anterior: ${fmt(id, c.anterior)}` }),
    );
    td.setAttribute('data-rotulo', METRICAS.find((m) => m.id === id).curto);
    return td;
  }

  /** Uma tabela: linhas = pessoas ou nichos; coluna clicável para ordenar; o melhor de cada coluna ganha destaque. */
  function tabela(chave, titulo, linhas, extra = null, rotuloPrimeira = 'Pessoa') {
    const ord = estado.ordem[chave];
    const ordenadas = [...linhas].sort((a, b) => b.metricas[ord].atual - a.metricas[ord].atual);
    const melhores = Object.fromEntries(METRICAS.map((m) => [m.id, Math.max(0, ...ordenadas.map((l) => l.metricas[m.id].atual))]));
    const cab = el('tr', {}, el('th', { scope: 'col', className: 'dsp-col-texto', textContent: rotuloPrimeira }));
    for (const m of METRICAS) {
      const b = el('button', { type: 'button', className: `dsp-ordenar${ord === m.id ? ' dsp-ordenar--ativo' : ''}`, textContent: m.curto, title: m.ajuda });
      b.setAttribute('aria-label', `Ordenar por ${m.rotulo}`);
      b.addEventListener('click', () => {
        estado.ordem[chave] = m.id;
        desenhar();
      });
      const th = el('th', { scope: 'col', 'aria-sort': ord === m.id ? 'descending' : 'none' }, b);
      cab.append(th);
    }
    const corpo = el('tbody');
    if (!ordenadas.length) corpo.append(el('tr', {}, el('td', { className: 'dsp-vazio', colSpan: METRICAS.length + 1, textContent: 'Nada para mostrar neste período.' })));
    for (const l of ordenadas) {
      const tr = el('tr', {}, el('th', { scope: 'row', className: 'dsp-col-texto' }, el('span', { textContent: l.nome ?? l.rotulo }), l.funcao ? el('small', { textContent: rotuloFuncao(l.funcao) }) : ''));
      for (const m of METRICAS) tr.append(celula(m.id, l.metricas[m.id], melhores[m.id] > 0 && l.metricas[m.id].atual === melhores[m.id]));
      corpo.append(tr);
    }
    const rodape = extra ? el('tfoot', {}, extra) : '';
    const csv = el('button', { type: 'button', className: 'adm-btn adm-btn--fantasma adm-btn--mini', textContent: 'Baixar CSV' });
    csv.addEventListener('click', () => {
      const d = estado.dados.periodo;
      baixarCsv(`desempenho-${chave}-${d.de}-a-${d.ate}.csv`, [rotuloPrimeira, ...METRICAS.flatMap((m) => (m.id === 'contratos' ? ['Contratos (valor R$)', 'Contratos (quantidade)'] : [m.rotulo]))], ordenadas.map((l) => [l.nome ?? l.rotulo, ...METRICAS.flatMap((m) => (m.id === 'contratos' ? [(l.metricas.contratos.atual / 100).toFixed(2).replace('.', ','), l.metricas.contratos.quantidade] : [l.metricas[m.id].atual]))]));
    });
    return el(
      'section',
      { className: 'adm-cartao dsp-secao' },
      el('div', { className: 'dsp-secao__topo' }, el('h3', { textContent: titulo }), csv),
      el('div', { className: 'dsp-rolagem' }, el('table', { className: 'dsp-tabela' }, el('thead', {}, cab), corpo, rodape)),
    );
  }

  function desenhar() {
    const d = estado.dados;
    const p = d.periodo;
    refs.status.textContent = `${p.de === p.ate ? dataCalendario(p.de) : `${dataCalendario(p.de)} a ${dataCalendario(p.ate)}`} · comparado com ${d.comparadoCom.de === d.comparadoCom.ate ? dataCalendario(d.comparadoCom.de) : `${dataCalendario(d.comparadoCom.de)} a ${dataCalendario(d.comparadoCom.ate)}`}.`;
    const total = el('tr', { className: 'dsp-total' }, el('th', { scope: 'row', className: 'dsp-col-texto', textContent: 'Total da empresa' }));
    for (const m of METRICAS) total.append(celula(m.id, d.total[m.id], false));
    const pessoas = [...d.pessoas, ...(d.semResponsavel ? [{ ...d.semResponsavel, funcao: 'site, encaixe ou sem registro' }] : [])];
    refs.corpo.replaceChildren(
      ...(d.truncado ? [el('p', { className: 'adm-aviso', textContent: 'Há registros demais: os números mais antigos podem estar incompletos.' })] : []),
      tabela('pessoas', 'Por pessoa', pessoas, total),
      tabela('nichos', 'Por nicho', d.nichos, null, 'Nicho'),
      el('p', { className: 'adm-pequeno', textContent: 'Reuniões marcadas pelo site e encaixes sem cliente no CRM não têm pessoa responsável e ficam em “sem responsável”. Contratos aparecem com valor e quantidade. Nicho é o segmento buscado pelo SDR (ou a categoria do Google).' }),
    );
  }

  return {
    abrir() {
      if (!montado) montar();
      carregar();
    },
    fechar() {
      rodada += 1;
    },
  };
}
