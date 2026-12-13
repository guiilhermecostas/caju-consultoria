// KPI do SDR (só dono e quem tem acesso total): ligações, atendimento, agendamento, tempo até a reunião, nichos e tamanho da empresa
// na mídia, tudo por SDR. Os números vêm prontos do servidor (GET /api/admin/kpi); aqui só se desenha, filtra e exporta.
// Nomes de nicho, de empresa e de pessoas vêm de texto digitado: sempre por textContent.
import { PERIODOS_KPI, formatarPercentual, formatarReais, formatarTempo } from '../../shared/kpi.js';
import { chamar } from '../lib/http.js';
import { baixarCsv } from './csv.js';
import { el } from './dom.js';
import { avisar, dataCalendario, textoDoErro } from './ui.js';
import './kpi.css';

const FUSO = 'America/Sao_Paulo';
const fHoraDia = new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const num = (v) => (v == null ? '—' : Number(v).toLocaleString('pt-BR'));
const diaMes = (d) => `${d.slice(8)}/${d.slice(5, 7)}`;

/** Colunas das tabelas. `v` é o valor para ordenar e exportar; `f` é o texto na tela. */
const COL = {
  contatadas: { id: 'leads', rotulo: 'Empresas contatadas', ajuda: 'Empresas cujo primeiro contato (ligação ou WhatsApp) caiu no período', v: (l) => l.leads, f: (l) => num(l.leads) },
  buscas: { id: 'buscas', rotulo: 'Buscas', ajuda: 'Buscas de empresas feitas na aba Novos clientes', v: (l) => l.buscas, f: (l) => num(l.buscas) },
  salvos: { id: 'salvos', rotulo: 'Salvas no CRM', ajuda: 'Empresas salvas no CRM', v: (l) => l.salvos, f: (l) => num(l.salvos) },
  abordagens: { id: 'abordagens', rotulo: 'Abordagens WhatsApp', ajuda: 'Mensagens de abertura enviadas pelo SDR', v: (l) => l.abordagens, f: (l) => num(l.abordagens) },
  ligacoes: { id: 'ligacoes', rotulo: 'Ligações', ajuda: 'Ligações feitas (atendida, sem resposta, ocupado ou cancelada). Falha técnica não conta.', v: (l) => l.ligacoes, f: (l) => num(l.ligacoes) },
  atendidas: { id: 'atendidas', rotulo: 'Atendidas', ajuda: 'Ligações atendidas (menos as marcadas como caixa postal, não atendeu ou número errado)', v: (l) => l.atendidas, f: (l) => num(l.atendidas) },
  taxaAtend: { id: 'taxaAtendimento', rotulo: '% atendimento', ajuda: 'Atendidas ÷ ligações feitas', v: (l) => l.taxaAtendimento, f: (l) => formatarPercentual(l.taxaAtendimento) },
  duracao: { id: 'duracaoMediaSeg', rotulo: 'Duração média', ajuda: 'Duração média das ligações atendidas', v: (l) => l.duracaoMediaSeg, f: (l) => formatarTempo(l.duracaoMediaSeg) },
  agendaram: { id: 'agendados', rotulo: 'Agendaram', ajuda: 'Das empresas contatadas no período, quantas já têm reunião agendada', v: (l) => l.agendados, f: (l) => num(l.agendados) },
  taxaAgend: { id: 'taxaAgendamento', rotulo: '% agendamento', ajuda: 'Empresas que agendaram ÷ empresas contatadas', v: (l) => l.taxaAgendamento, f: (l) => formatarPercentual(l.taxaAgendamento) },
  tempo: { id: 'tempoMedianoSeg', rotulo: 'Tempo até a reunião', ajuda: 'Tempo mediano do primeiro contato até a reunião agendada (reuniões agendadas no período)', v: (l) => l.tempoMedianoSeg, f: (l) => formatarTempo(l.tempoMedianoSeg) },
  vendas: { id: 'vendas', rotulo: 'Vendas', ajuda: 'Vendas registradas no período', v: (l) => l.vendas, f: (l) => num(l.vendas) },
  valor: { id: 'valorCentavos', rotulo: 'Valor vendido', ajuda: 'Soma das vendas registradas no período', v: (l) => l.valorCentavos, f: (l) => (l.vendas ? formatarReais(l.valorCentavos) : '—') },
};

const TABELAS = [
  { id: 'sdr', titulo: 'Desempenho por SDR', dica: 'Ligações e ações de cada pessoa; as taxas por empresa contam as empresas de que ela é a SDR no CRM.', primeira: 'SDR', dados: (d) => d.porSdr, colunas: [COL.buscas, COL.salvos, COL.abordagens, COL.ligacoes, COL.atendidas, COL.taxaAtend, COL.duracao, COL.contatadas, COL.agendaram, COL.taxaAgend, COL.tempo, COL.vendas, COL.valor] },
  { id: 'nicho', titulo: 'Por nicho', dica: 'O nicho é o que a pessoa buscou na aba Novos clientes (clientes antigos usam a categoria do Google).', primeira: 'Nicho', dados: (d) => d.porNicho, colunas: [COL.buscas, COL.contatadas, COL.ligacoes, COL.atendidas, COL.taxaAtend, COL.agendaram, COL.taxaAgend, COL.tempo, COL.vendas, COL.valor] },
  { id: 'seguidores', titulo: 'Por tamanho no Instagram', dica: 'Número de seguidores do Instagram da empresa.', primeira: 'Seguidores', dados: (d) => d.porPorte.seguidores, colunas: [COL.contatadas, COL.ligacoes, COL.atendidas, COL.taxaAtend, COL.agendaram, COL.taxaAgend, COL.tempo, COL.vendas] },
  { id: 'avaliacoes', titulo: 'Por avaliações no Google', dica: 'Quantas avaliações a ficha da empresa tem no Google Meu Negócio.', primeira: 'Avaliações', dados: (d) => d.porPorte.avaliacoes, colunas: [COL.contatadas, COL.ligacoes, COL.atendidas, COL.taxaAtend, COL.agendaram, COL.taxaAgend, COL.tempo, COL.vendas] },
  { id: 'presenca', titulo: 'Por presença digital', dica: 'Uma empresa aparece em mais de uma linha (ex.: tem site e também tem Instagram).', primeira: 'Presença', dados: (d) => d.porPorte.presenca, colunas: [COL.contatadas, COL.ligacoes, COL.atendidas, COL.taxaAtend, COL.agendaram, COL.taxaAgend, COL.tempo, COL.vendas] },
];

export function criarKpi({ raiz, aoSessaoExpirar }) {
  const estado = { periodo: '30d', de: '', ate: '', sdr: '', nicho: '', dados: null, carregando: false, ordem: new Map() };
  let montado = false;
  let rodada = 0;
  const refs = {};

  const falha = (err) => {
    if (aoSessaoExpirar(err)) return true;
    avisar(textoDoErro(err), 'erro');
    return false;
  };

  /* ───────── montagem (uma vez) ───────── */
  function montar() {
    if (montado) return;
    montado = true;

    const periodos = el('div', { className: 'kpi-periodos', role: 'radiogroup' });
    periodos.setAttribute('aria-label', 'Período');
    for (const p of PERIODOS_KPI) {
      const id = `kpi-periodo-${p.id}`;
      periodos.append(el('input', { type: 'radio', name: 'kpi-periodo', value: p.id, id, checked: p.id === estado.periodo }), el('label', { htmlFor: id, textContent: p.rotulo }));
    }
    periodos.addEventListener('change', (e) => {
      if (e.target.name !== 'kpi-periodo') return;
      estado.periodo = e.target.value;
      refs.datas.hidden = estado.periodo !== 'custom';
      if (estado.periodo !== 'custom') carregar();
      else refs.de.focus();
    });

    refs.de = el('input', { type: 'date', name: 'de' });
    refs.ate = el('input', { type: 'date', name: 'ate' });
    refs.aplicar = el('button', { type: 'button', className: 'adm-btn adm-btn--laranja adm-btn--mini', textContent: 'Aplicar datas' });
    refs.aplicar.addEventListener('click', () => {
      estado.de = refs.de.value;
      estado.ate = refs.ate.value;
      if (!estado.de || !estado.ate) return avisar('Escolha a data inicial e a final.', 'erro');
      carregar();
    });
    refs.datas = el('div', { className: 'kpi-datas', hidden: true }, el('label', { className: 'adm-campo' }, el('span', { textContent: 'De' }), refs.de), el('label', { className: 'adm-campo' }, el('span', { textContent: 'Até' }), refs.ate), refs.aplicar);

    refs.sdr = el('select', { name: 'sdr' }, el('option', { value: '', textContent: 'Todos os SDRs' }));
    refs.nicho = el('select', { name: 'nicho' }, el('option', { value: '', textContent: 'Todos os nichos' }));
    for (const [campo, sel] of [['sdr', refs.sdr], ['nicho', refs.nicho]]) {
      sel.addEventListener('change', () => {
        estado[campo] = sel.value;
        carregar();
      });
    }
    refs.atualizar = el('button', { type: 'button', className: 'adm-btn adm-btn--fantasma adm-btn--mini', textContent: 'Atualizar' });
    refs.atualizar.addEventListener('click', carregar);
    refs.limpar = el('button', { type: 'button', className: 'adm-btn adm-btn--fantasma adm-btn--mini', textContent: 'Limpar filtros' });
    refs.limpar.addEventListener('click', () => {
      estado.sdr = '';
      estado.nicho = '';
      refs.sdr.value = '';
      refs.nicho.value = '';
      carregar();
    });

    const filtros = el(
      'section',
      { className: 'adm-cartao kpi-filtros', 'aria-label': 'Filtros' },
      el('div', { className: 'kpi-filtros__linha' }, periodos),
      refs.datas,
      el('div', { className: 'kpi-filtros__linha kpi-filtros__linha--selects' }, el('label', { className: 'adm-campo' }, el('span', { textContent: 'SDR' }), refs.sdr), el('label', { className: 'adm-campo' }, el('span', { textContent: 'Nicho' }), refs.nicho), el('div', { className: 'kpi-filtros__botoes' }, refs.limpar, refs.atualizar)),
    );

    refs.status = el('p', { className: 'adm-pequeno kpi-status', role: 'status' });
    refs.aviso = el('p', { className: 'adm-aviso kpi-aviso', hidden: true });
    refs.corpo = el('div', { className: 'kpi-corpo' });

    raiz.replaceChildren(
      el('p', { className: 'adm-sub kpi-intro', textContent: 'Tudo o que o SDR faz fica registrado: buscas, ligações, abordagens, reuniões e vendas. Aqui você compara pessoas, nichos e o tamanho das empresas para decidir onde investir o tempo da equipe.' }),
      filtros,
      refs.status,
      refs.aviso,
      refs.corpo,
    );
  }

  /* ───────── dados ───────── */
  function consulta() {
    const p = new URLSearchParams({ periodo: estado.periodo });
    if (estado.periodo === 'custom') {
      p.set('de', estado.de);
      p.set('ate', estado.ate);
    }
    if (estado.sdr) p.set('sdr', estado.sdr);
    if (estado.nicho) p.set('nicho', estado.nicho);
    return p.toString();
  }

  async function carregar() {
    if (estado.periodo === 'custom' && (!estado.de || !estado.ate)) return;
    const minha = ++rodada; // só a resposta mais nova vale (trocar de filtro rápido não deixa dado velho na tela)
    estado.carregando = true;
    refs.status.textContent = 'Calculando…';
    refs.corpo.setAttribute('aria-busy', 'true');
    try {
      const d = await chamar(`/admin/kpi?${consulta()}`, { tempoMs: 30_000 });
      if (minha !== rodada) return;
      estado.dados = d;
      desenhar();
    } catch (err) {
      if (minha !== rodada) return;
      refs.status.textContent = '';
      falha(err);
    } finally {
      if (minha === rodada) {
        estado.carregando = false;
        refs.corpo.setAttribute('aria-busy', 'false');
      }
    }
  }

  /* ───────── desenho ───────── */
  function opcoesDosFiltros(d) {
    const refaz = (sel, vazio, itens, atual) => {
      sel.replaceChildren(el('option', { value: '', textContent: vazio }), ...itens.map(([valor, texto]) => el('option', { value: valor, textContent: texto })));
      sel.value = itens.some(([v]) => v === atual) ? atual : '';
    };
    refaz(refs.sdr, 'Todos os SDRs', d.opcoes.sdrs.map((s) => [s.email, s.nome]), estado.sdr);
    refaz(refs.nicho, 'Todos os nichos', d.opcoes.nichos.map((n) => [n.chave, n.rotulo]), estado.nicho);
    estado.sdr = refs.sdr.value;
    estado.nicho = refs.nicho.value;
  }

  function desenhar() {
    const d = estado.dados;
    opcoesDosFiltros(d);
    refs.de.value ||= d.periodo.de;
    refs.ate.value ||= d.periodo.ate;
    refs.status.textContent = `${dataCalendario(d.periodo.de)} a ${dataCalendario(d.periodo.ate)} (${d.periodo.dias} ${d.periodo.dias === 1 ? 'dia' : 'dias'}) · horário de São Paulo · atualizado às ${fHoraDia.format(new Date(d.geradoEm)).slice(-5)}`;
    refs.aviso.hidden = !d.truncado;
    refs.aviso.textContent = d.truncado ? 'Há registros demais: os números consideram só os mais recentes. Escolha um período menor para conferir.' : '';
    refs.corpo.replaceChildren(cartoes(d), funil(d), evolucao(d), tempoAteReuniao(d), ...TABELAS.map((t) => tabela(t, t.dados(d))), recentes(d));
  }

  function cartao(rotulo, valor, sub, ajuda, destaque = false) {
    const c = el('div', { className: `kpi-cartao${destaque ? ' kpi-cartao--destaque' : ''}` }, el('span', { className: 'kpi-cartao__rotulo', textContent: rotulo }), el('strong', { className: 'kpi-cartao__valor', textContent: valor }), el('span', { className: 'kpi-cartao__sub', textContent: sub }));
    c.title = ajuda;
    return c;
  }

  function cartoes(d) {
    const r = d.resumo;
    return el(
      'section',
      { className: 'kpi-cartoes', 'aria-label': 'Resumo do período' },
      cartao('Ligações feitas', num(r.ligacoes), r.falhas ? `${num(r.falhas)} com falha técnica (fora da conta)` : 'tentativas completadas', 'Atendida, sem resposta, ocupado ou cancelada. Falha técnica da operadora não entra.'),
      cartao('Ligações atendidas', num(r.atendidas), r.conversas ? `${num(r.conversas)} conversaram de verdade` : 'menos caixa postal e número errado', 'Atendidas pelo cliente. Se a pessoa marcou caixa postal, não atendeu ou número errado, a ligação deixa de contar como atendida.'),
      cartao('Taxa de atendimento', formatarPercentual(r.taxaAtendimento), r.duracaoMediaSeg ? `duração média ${formatarTempo(r.duracaoMediaSeg)}` : 'atendidas ÷ feitas', 'Ligações atendidas ÷ ligações feitas.', true),
      cartao('Reuniões agendadas', num(r.reunioes), 'marcadas no período', 'Reuniões marcadas pelo cartão do cliente ou clientes levados para "Reunião agendada" no período.'),
      cartao('Taxa de agendamento', formatarPercentual(r.taxaAgendamento), `${num(r.agendados)} de ${num(r.leads)} empresas contatadas`, 'Das empresas cujo primeiro contato caiu no período, quantas já têm reunião agendada.', true),
      cartao('Tempo até a reunião', formatarTempo(r.tempoMedianoSeg), 'mediana, do 1º contato à reunião', 'Mediana do tempo entre o primeiro contato (ligação ou WhatsApp) e a reunião agendada.', true),
      cartao('Buscas e abordagens', `${num(r.buscas)} · ${num(r.abordagens)}`, `${num(r.salvos)} empresas salvas no CRM`, 'Buscas feitas na aba Novos clientes · mensagens de abertura enviadas pelo WhatsApp.'),
      cartao('Vendas', num(r.vendas), r.vendas ? formatarReais(r.valorCentavos) : 'nenhuma no período', 'Vendas registradas no CRM no período.'),
    );
  }

  function secao(titulo, dica, ...filhos) {
    return el('section', { className: 'adm-cartao kpi-secao' }, el('div', { className: 'kpi-secao__topo' }, el('h2', { textContent: titulo }), ...(dica ? [el('p', { className: 'adm-pequeno', textContent: dica })] : [])), ...filhos);
  }

  function funil(d) {
    const maximo = Math.max(1, ...d.funil.map((f) => f.n));
    const linhas = d.funil.map((f, i) => {
      const anterior = i ? d.funil[i - 1].n : null;
      const barra = el('span', { className: 'kpi-funil__barra' }, el('span', { className: 'kpi-funil__cheio' }));
      barra.firstChild.style.width = `${Math.round((f.n / maximo) * 100)}%`;
      return el('li', {}, el('span', { className: 'kpi-funil__rotulo', textContent: f.rotulo }), barra, el('span', { className: 'kpi-funil__n' }, el('strong', { textContent: num(f.n) }), el('small', { textContent: anterior ? `${formatarPercentual(anterior > 0 ? f.n / anterior : null)} da etapa anterior` : 'base' })));
    });
    return secao('Funil por empresa', 'Das empresas cujo primeiro contato caiu no período.', el('ol', { className: 'kpi-funil' }, ...linhas));
  }

  function evolucao(d) {
    const { pontos, granularidade } = d.serie;
    const maximo = Math.max(1, ...pontos.flatMap((p) => [p.ligacoes, p.atendidas, p.reunioes]));
    const rotulo = (p) => (granularidade === 'semana' ? `sem. ${diaMes(p.chave)}` : diaMes(p.chave));
    const colunas = pontos.map((p) => {
      const barra = (classe, n) => {
        const b = el('span', { className: `kpi-barra kpi-barra--${classe}` });
        b.style.height = n ? `${Math.max(4, Math.round((n / maximo) * 100))}%` : '0';
        return b;
      };
      const c = el('div', { className: 'kpi-dia' }, el('div', { className: 'kpi-dia__barras' }, barra('ligacoes', p.ligacoes), barra('atendidas', p.atendidas), barra('reunioes', p.reunioes)), el('span', { className: 'kpi-dia__rotulo', textContent: rotulo(p) }));
      c.title = `${rotulo(p)}: ${p.ligacoes} ligações, ${p.atendidas} atendidas, ${p.reunioes} reuniões`;
      return c;
    });
    const tab = el(
      'table',
      { className: 'kpi-tabela kpi-tabela--simples' },
      el('thead', {}, el('tr', {}, ...[granularidade === 'semana' ? 'Semana de' : 'Dia', 'Ligações', 'Atendidas', 'Abordagens', 'Reuniões', 'Buscas'].map((t) => el('th', { scope: 'col', textContent: t })))),
      el('tbody', {}, ...pontos.map((p) => el('tr', {}, el('th', { scope: 'row', textContent: dataCalendario(p.chave) }), ...[p.ligacoes, p.atendidas, p.abordagens, p.reunioes, p.buscas].map((n) => el('td', { textContent: num(n) }))))),
    );
    return secao(
      granularidade === 'semana' ? 'Evolução por semana' : 'Evolução por dia',
      null,
      el('div', { className: 'kpi-legenda' }, ...[['ligacoes', 'Ligações'], ['atendidas', 'Atendidas'], ['reunioes', 'Reuniões agendadas']].map(([c, t]) => el('span', {}, el('i', { className: `kpi-barra--${c}` }), t))),
      el('div', { className: 'kpi-grafico', role: 'img', 'aria-label': `Ligações, atendidas e reuniões por ${granularidade}. Os números exatos estão na tabela logo abaixo.` }, ...colunas),
      el('details', { className: 'kpi-detalhes' }, el('summary', { textContent: 'Ver os números' }), el('div', { className: 'kpi-rolagem' }, tab)),
    );
  }

  function tempoAteReuniao(d) {
    const t = d.tempoAteReuniao;
    const maximo = Math.max(1, ...t.faixas.map((f) => f.n));
    const bloco = (rotulo, valor) => el('div', { className: 'kpi-mini' }, el('span', { textContent: rotulo }), el('strong', { textContent: valor }));
    return secao(
      'Tempo do primeiro contato até a reunião',
      t.n ? `${t.n} ${t.n === 1 ? 'reunião agendada' : 'reuniões agendadas'} no período.` : 'Nenhuma reunião agendada no período.',
      el('div', { className: 'kpi-minis' }, bloco('Mediana', formatarTempo(t.medianaSeg)), bloco('Média', formatarTempo(t.mediaSeg)), bloco('Mais rápida', formatarTempo(t.minimoSeg)), bloco('Mais demorada', formatarTempo(t.maximoSeg))),
      el(
        'ol',
        { className: 'kpi-funil kpi-funil--faixas' },
        ...t.faixas.map((f) => {
          const barra = el('span', { className: 'kpi-funil__barra' }, el('span', { className: 'kpi-funil__cheio' }));
          barra.firstChild.style.width = `${Math.round((f.n / maximo) * 100)}%`;
          return el('li', {}, el('span', { className: 'kpi-funil__rotulo', textContent: f.rotulo }), barra, el('span', { className: 'kpi-funil__n' }, el('strong', { textContent: num(f.n) })));
        }),
      ),
    );
  }

  /* ───────── tabelas (ordenar clicando no título; exportar CSV) ───────── */
  function tabela(def, linhas) {
    const ordem = estado.ordem.get(def.id);
    const colunas = [{ id: 'rotulo', rotulo: def.primeira, v: (l) => l.rotulo, f: (l) => l.rotulo, texto: true }, ...def.colunas];
    let lista = [...linhas];
    if (ordem) {
      const col = colunas.find((c) => c.id === ordem.col);
      if (col) lista.sort((a, b) => compara(col.v(a), col.v(b), ordem.dir));
    }
    const cabecalho = colunas.map((c) => {
      const aria = ordem?.col === c.id ? (ordem.dir === 'asc' ? 'ascending' : 'descending') : 'none';
      const th = el('th', { scope: 'col', 'aria-sort': aria, className: c.texto ? 'kpi-col-texto' : '' });
      const b = el('button', { type: 'button', className: 'kpi-ordenar', textContent: c.rotulo });
      if (c.ajuda) b.title = `${c.ajuda}. Clique para ordenar.`;
      b.addEventListener('click', () => {
        const atual = estado.ordem.get(def.id);
        estado.ordem.set(def.id, { col: c.id, dir: atual?.col === c.id && atual.dir === 'desc' ? 'asc' : 'desc' });
        substituir(def);
      });
      if (aria !== 'none') b.append(el('span', { className: 'kpi-seta', textContent: aria === 'ascending' ? ' ↑' : ' ↓', 'aria-hidden': 'true' }));
      th.append(b);
      return th;
    });
    const corpo = lista.length
      ? lista.map((l) => el('tr', {}, ...colunas.map((c) => (c.texto ? el('th', { scope: 'row', className: 'kpi-col-texto', textContent: c.f(l) }) : el('td', { textContent: c.f(l) })))))
      : [el('tr', {}, el('td', { colSpan: colunas.length, className: 'kpi-vazio', textContent: 'Sem dados neste período.' }))];
    const csv = el('button', { type: 'button', className: 'adm-btn adm-btn--fantasma adm-btn--mini', textContent: 'Exportar CSV' });
    csv.disabled = !lista.length;
    csv.addEventListener('click', () => baixarCsv(`kpi-${def.id}-${estado.dados.periodo.de}-a-${estado.dados.periodo.ate}.csv`, colunas.map((c) => c.rotulo), lista.map((l) => colunas.map((c) => csvValor(c, l)))));
    const s = secao(def.titulo, def.dica, el('div', { className: 'kpi-rolagem' }, el('table', { className: 'kpi-tabela' }, el('thead', {}, el('tr', {}, ...cabecalho)), el('tbody', {}, ...corpo))), el('div', { className: 'kpi-secao__rodape' }, csv));
    s.dataset.tabela = def.id;
    return s;
  }

  /** No CSV, percentuais e tempos vão no mesmo texto da tela; números puros ficam como número (a planilha soma e ordena). */
  const csvValor = (c, l) => (['taxaAtendimento', 'taxaAgendamento', 'duracaoMediaSeg', 'tempoMedianoSeg', 'valorCentavos'].includes(c.id) ? c.f(l) : c.texto ? c.f(l) : c.v(l));

  const compara = (a, b, dir) => {
    const fator = dir === 'asc' ? 1 : -1;
    if (typeof a === 'string' || typeof b === 'string') return fator * String(a ?? '').localeCompare(String(b ?? ''), 'pt-BR');
    if (a == null && b == null) return 0;
    if (a == null) return 1; // sem dado sempre vai para o fim
    if (b == null) return -1;
    return fator * (a - b);
  };

  /** Só a tabela clicada é refeita (a página não pula nem perde a posição de rolagem). */
  function substituir(def) {
    const atual = refs.corpo.querySelector(`[data-tabela="${def.id}"]`);
    if (atual) atual.replaceWith(tabela(def, def.dados(estado.dados)));
    refs.corpo.querySelector(`[data-tabela="${def.id}"] th:not([aria-sort="none"]) .kpi-ordenar`)?.focus(); // o foco volta para o título que a pessoa clicou
  }

  function recentes(d) {
    const lista = d.recentes.length
      ? el('ul', { className: 'kpi-feed' }, ...d.recentes.map((a) => el('li', {}, el('time', { dateTime: a.em, textContent: fHoraDia.format(new Date(a.em)) }), el('span', {}, el('strong', { textContent: a.por }), ` ${a.rotulo.toLowerCase()}`, ...(a.empresa ? [' · ', el('em', { textContent: a.empresa })] : []), ...(a.detalhe ? [el('small', { textContent: ` — ${a.detalhe}` })] : [])))))
      : el('p', { className: 'adm-vazio', textContent: 'Nenhuma ação registrada neste período.' });
    return secao('Atividade recente', 'As últimas ações da equipe, da mais nova para a mais antiga.', lista);
  }

  return {
    abrir() {
      montar();
      carregar();
    },
    fechar() {
      rodada += 1; // resposta que chegar depois de sair da aba é ignorada
    },
  };
}

