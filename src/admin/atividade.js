// Relatório de tempo e atividade da equipe (só o administrador principal vê). Mostra, por pessoa e por dia: quando entrou, até quando
// ficou ativo, quanto tempo trabalhou de fato (sinais de 30 s com movimento na tela), cliques e áreas visitadas, e a linha do tempo do dia.
// Nomes e textos vêm de pessoas da equipe: sempre por textContent.
import { LIMITES_ATIVIDADE, ROTULO_TIPO, formatarDuracao } from '../../shared/atividade.js';
import { rotuloFuncao } from '../../shared/acesso.js';
import { ErroApi, chamar } from '../lib/http.js';
import { criarDesempenho } from './desempenho.js';
import { el } from './dom.js';
import { avisar, comTrava, dataCalendario, textoDoErro } from './ui.js';
import './atividade.css';

const FUSO = 'America/Sao_Paulo';
const fHoraSeg = new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, hour: '2-digit', minute: '2-digit', second: '2-digit' });
const fHora = new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, hour: '2-digit', minute: '2-digit' });
const fDiaCurto = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', weekday: 'short', day: '2-digit', month: '2-digit' });
const hojeSP = () => new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date());
const somarDias = (d, n) => {
  const [a, m, di] = d.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, di + n)).toISOString().slice(0, 10);
};
const horaDe = (iso) => (iso ? fHora.format(new Date(iso)) : '—');
const NOME_SECAO = { overview: 'Overview', reunioes: 'Reuniões', meet: 'Meet', sdr: 'Novos clientes', crm: 'CRM', suporte: 'Suporte', equipe: 'Equipe', metas: 'Metas', kpi: 'KPI', sdria: 'SDR IA', atividade: 'Atividade' };

const PERIODOS = [
  ['hoje', 'Hoje', () => [hojeSP(), hojeSP()]],
  ['ontem', 'Ontem', () => [somarDias(hojeSP(), -1), somarDias(hojeSP(), -1)]],
  ['7', 'Últimos 7 dias', () => [somarDias(hojeSP(), -6), hojeSP()]],
  ['30', 'Últimos 30 dias', () => [somarDias(hojeSP(), -29), hojeSP()]],
  ['livre', 'Escolher datas…', null],
];

export function criarAtividade({ raiz, aoSessaoExpirar }) {
  let montado = false;
  let rodada = 0;
  const refs = {};
  let pessoas = [];
  let modo = 'uso'; // 'uso' (tempo no painel) | 'desempenho' (o que a equipe produziu)
  let desempenho = null;

  const falha = (err) => {
    if (aoSessaoExpirar(err)) return true;
    avisar(textoDoErro(err), 'erro');
    return false;
  };

  function periodo() {
    const id = refs.periodo.value;
    if (id === 'livre') return [refs.de.value, refs.ate.value];
    return PERIODOS.find((p) => p[0] === id)[2]();
  }

  async function carregar() {
    const [de, ate] = periodo();
    if (!de || !ate) return;
    const minha = ++rodada;
    refs.aviso.textContent = 'Carregando…';
    try {
      const r = await chamar(`/admin/atividade/resumo?de=${encodeURIComponent(de)}&ate=${encodeURIComponent(ate)}`);
      if (minha !== rodada) return;
      pessoas = r.pessoas;
      refs.aviso.textContent = pessoas.length ? '' : 'Nenhuma pessoa na equipe ainda. Convide pessoas na aba Equipe.';
      desenhar();
    } catch (err) {
      if (minha === rodada && !aoSessaoExpirar(err)) refs.aviso.textContent = textoDoErro(err);
    }
  }

  function desenhar() {
    const total = pessoas.reduce((s, p) => s + p.ativoSegundos, 0);
    refs.total.textContent = pessoas.length ? `Total da equipe no período: ${formatarDuracao(total)} de tempo ativo · ${pessoas.reduce((s, p) => s + p.cliques, 0)} cliques` : '';
    const maior = Math.max(1, ...pessoas.map((p) => p.ativoSegundos));
    refs.lista.replaceChildren(
      ...pessoas.map((p) => {
        const barra = el('span', { className: 'atv-barra', 'aria-hidden': 'true' }, el('span', {}));
        barra.firstChild.style.width = `${Math.round((p.ativoSegundos / maior) * 100)}%`;
        const ver = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Ver dias' });
        ver.addEventListener('click', () => abrirPessoa(p));
        const numero = (rotulo, valor) => el('div', { className: 'atv-num' }, el('dt', { textContent: rotulo }), el('dd', { textContent: valor }));
        return el(
          'li',
          { className: `adm-cartao atv-pessoa${p.entradas || p.ativoSegundos ? '' : ' atv-pessoa--parada'}` },
          el('div', { className: 'atv-pessoa__topo' }, el('div', { className: 'atv-pessoa__id' }, el('strong', { textContent: p.nome }), el('span', { className: 'adm-pequeno', textContent: `${p.funcao ? rotuloFuncao(p.funcao) : 'ex-membro'} · ${p.email}` })), ver),
          el('div', { className: 'atv-tempo' }, el('strong', { textContent: formatarDuracao(p.ativoSegundos) }), el('span', { className: 'adm-pequeno', textContent: 'de tempo ativo' }), barra),
          el(
            'dl',
            { className: 'atv-nums' },
            numero('Entradas', String(p.entradas)),
            numero('Primeira atividade', p.primeira ? `${dataCalendario(p.primeira.slice(0, 10))} ${horaDe(p.primeira)}` : '—'),
            numero('Última atividade', p.ultima ? `${dataCalendario(p.ultima.slice(0, 10))} ${horaDe(p.ultima)}` : '—'),
            numero('Cliques', String(p.cliques)),
            numero('Áreas abertas', String(p.navegacoes)),
          ),
          ...(p.entradas || p.ativoSegundos ? [] : [el('p', { className: 'adm-pequeno', textContent: 'Sem atividade neste período.' })]),
        );
      }),
    );
  }

  /* ───────── detalhe de uma pessoa ───────── */
  function abrirPessoa(p) {
    const d = el('dialog', { className: 'adm-dialogo adm-dialogo--largo atv-dialogo' });
    d.setAttribute('aria-labelledby', 'atv-titulo');
    const dias = el('div', { className: 'atv-dias' });
    const linha = el('div', { className: 'atv-linha', 'aria-live': 'polite' });
    const fechar = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Fechar' });
    fechar.addEventListener('click', () => d.close());
    const [de, ate] = periodo();

    const diasPeriodo = [];
    for (let x = ate; x >= de; x = somarDias(x, -1)) diasPeriodo.push(x);
    const porDia = new Map(p.dias.map((x) => [x.dia, x]));
    dias.replaceChildren(
      ...diasPeriodo.map((dia) => {
        const x = porDia.get(dia);
        const b = el(
          'button',
          { className: 'atv-dia', type: 'button', disabled: !x },
          el('strong', { textContent: fDiaCurto.format(new Date(`${dia}T00:00:00Z`)) }),
          el('span', { textContent: x ? formatarDuracao(x.ativoSegundos) : 'sem atividade' }),
          el('span', { className: 'adm-pequeno', textContent: x ? `${horaDe(x.primeira)} – ${horaDe(x.ultima)} · ${x.cliques} cliques` : '' }),
        );
        b.dataset.dia = dia;
        b.addEventListener('click', () => abrirDia(dia, b));
        return el('div', { className: 'atv-dia__celula' }, b);
      }),
    );

    async function abrirDia(dia, botao) {
      for (const b of dias.querySelectorAll('.atv-dia')) b.setAttribute('aria-pressed', String(b === botao));
      linha.replaceChildren(el('p', { className: 'adm-aviso', textContent: 'Carregando…' }));
      try {
        const r = await chamar(`/admin/atividade/dia?email=${encodeURIComponent(p.email)}&dia=${encodeURIComponent(dia)}`);
        const secoes = Object.entries(r.porSecao).sort((a, b) => b[1] - a[1]);
        const maior = Math.max(1, ...secoes.map(([, s]) => s));
        linha.replaceChildren(
          el('h3', { className: 'atv-sub', textContent: `${dataCalendario(dia)} · ${formatarDuracao(r.total.ativoSegundos)} de tempo ativo` }),
          el('h4', { className: 'atv-sub2', textContent: 'Blocos de trabalho' }),
          el('ul', { className: 'atv-blocos' }, ...(r.blocos.length ? r.blocos.map((b) => el('li', {}, el('strong', { textContent: `${horaDe(b.inicio)} – ${horaDe(b.fim)}` }), ` · ${formatarDuracao(b.segundos)}`)) : [el('li', { className: 'adm-pequeno', textContent: 'Nenhum bloco de atividade.' })])),
          ...(secoes.length
            ? [
                el('h4', { className: 'atv-sub2', textContent: 'Tempo por área' }),
                el('ul', { className: 'atv-secoes' }, ...secoes.map(([s, seg]) => {
                  const barra = el('span', { className: 'atv-barra', 'aria-hidden': 'true' }, el('span', {}));
                  barra.firstChild.style.width = `${Math.round((seg / maior) * 100)}%`;
                  return el('li', {}, el('span', { textContent: NOME_SECAO[s] ?? s }), barra, el('span', { className: 'adm-pequeno', textContent: formatarDuracao(seg) }));
                })),
              ]
            : []),
          el('h4', { className: 'atv-sub2', textContent: 'Passo a passo' }),
          el(
            'ol',
            { className: 'atv-eventos' },
            ...(r.eventos.length
              ? r.eventos.map((e) => {
                  const texto = e.tipo === 'clique' ? `${ROTULO_TIPO.clique} “${e.alvo}”` : e.tipo === 'navegacao' ? `${ROTULO_TIPO.navegacao} ${NOME_SECAO[e.secao] ?? e.secao ?? ''}` : ROTULO_TIPO[e.tipo];
                  return el('li', { className: `atv-evento atv-evento--${e.tipo}` }, el('time', { textContent: fHoraSeg.format(new Date(e.em)) }), el('span', { textContent: texto }), ...(e.tipo === 'clique' && e.secao ? [el('span', { className: 'adm-pequeno', textContent: NOME_SECAO[e.secao] ?? e.secao })] : []));
                })
              : [el('li', { className: 'adm-pequeno', textContent: 'Nenhum registro.' })]),
          ),
        );
      } catch (err) {
        linha.replaceChildren();
        if (!aoSessaoExpirar(err)) linha.append(el('p', { className: 'adm-erro', textContent: textoDoErro(err) }));
      }
    }

    d.append(
      el(
        'div',
        { className: 'adm-form-grade' },
        el('h2', { id: 'atv-titulo', textContent: p.nome }),
        el('p', { className: 'adm-sub', textContent: `${dataCalendario(de)} a ${dataCalendario(ate)} · ${formatarDuracao(p.ativoSegundos)} de tempo ativo · ${p.cliques} cliques · ${p.entradas} ${p.entradas === 1 ? 'entrada' : 'entradas'}` }),
        el('p', { className: 'adm-pequeno', textContent: 'Escolha um dia para ver a linha do tempo. O tempo ativo conta só os momentos com a aba aberta e movimento na tela.' }),
        dias,
        linha,
        el('div', { className: 'adm-dialogo__acoes' }, fechar),
      ),
    );
    d.addEventListener('close', () => d.remove());
    document.body.append(d);
    d.showModal();
    const primeiro = dias.querySelector('.atv-dia:not([disabled])');
    if (primeiro) primeiro.click(); // já abre o dia mais recente com atividade
  }

  /* ───────── montagem ───────── */
  function montar() {
    montado = true;
    refs.periodo = el('select', { className: 'adm-select', 'aria-label': 'Período' }, ...PERIODOS.map(([id, rotulo]) => el('option', { value: id, textContent: rotulo, selected: id === 'hoje' })));
    refs.de = el('input', { type: 'date', value: somarDias(hojeSP(), -6), max: hojeSP(), 'aria-label': 'De' });
    refs.ate = el('input', { type: 'date', value: hojeSP(), max: hojeSP(), 'aria-label': 'Até' });
    refs.datas = el('div', { className: 'adm-linha', hidden: true }, refs.de, el('span', { textContent: 'até' }), refs.ate);
    const atualizar = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Atualizar' });
    refs.periodo.addEventListener('change', () => {
      refs.datas.hidden = refs.periodo.value !== 'livre';
      carregar();
    });
    for (const i of [refs.de, refs.ate]) i.addEventListener('change', carregar);
    atualizar.addEventListener('click', () => comTrava(atualizar, carregar));
    refs.aviso = el('p', { className: 'adm-aviso', role: 'status' });
    refs.total = el('p', { className: 'adm-sub atv-total' });
    refs.lista = el('ul', { className: 'atv-lista' });
    refs.uso = el(
      'div',
      { className: 'atv-modo-uso' },
      el('p', { className: 'adm-sub adm-sdr__intro', textContent: `Mede o tempo e a atividade das pessoas convidadas no painel. Elas veem um aviso fixo de que o uso é registrado. Guardamos ${LIMITES_ATIVIDADE.diasGuardados} dias; o que a pessoa digita nunca é gravado. Você (administrador principal) não é medido.` }),
      el('div', { className: 'crm-barra' }, refs.periodo, refs.datas, el('span', { className: 'crm-barra__espaco' }), atualizar),
      refs.total,
      refs.aviso,
      refs.lista,
    );
    // O que a equipe PRODUZ (ligações, reuniões, contratos…) por pessoa e por nicho: as mesmas medidas do Overview.
    refs.desempenho = el('div', { className: 'atv-modo-desempenho', hidden: true });
    desempenho = criarDesempenho({ raiz: refs.desempenho, aoSessaoExpirar });
    const modos = el('div', { className: 'atv-modos', role: 'radiogroup', 'aria-label': 'O que mostrar' });
    for (const [id, rotulo] of [['uso', 'Uso do painel'], ['desempenho', 'Desempenho da equipe']]) {
      const campo = `atv-modo-${id}`;
      modos.append(el('input', { type: 'radio', name: 'atv-modo', value: id, id: campo, checked: id === modo }), el('label', { htmlFor: campo, textContent: rotulo }));
    }
    modos.addEventListener('change', (e) => {
      if (e.target.name !== 'atv-modo') return;
      modo = e.target.value;
      mostrarModo();
    });
    raiz.append(modos, refs.uso, refs.desempenho);
  }

  function mostrarModo() {
    refs.uso.hidden = modo !== 'uso';
    refs.desempenho.hidden = modo !== 'desempenho';
    if (modo === 'desempenho') {
      rodada += 1; // o relatório de uso para de atualizar
      desempenho.abrir();
    } else {
      desempenho.fechar();
      carregar();
    }
  }

  return {
    abrir() {
      if (!montado) montar();
      mostrarModo();
    },
    fechar() {
      rodada += 1;
      desempenho?.fechar();
    },
  };
}
