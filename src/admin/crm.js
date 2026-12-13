// CRM: quadro de clientes por etapa e a visão "Retornos" (quem pediu para ligar de novo, com dia e horário).
// Arraste o cartão entre as colunas (no celular, abra o cartão e troque a etapa).
// Nome, notas e etiquetas são texto digitado pela equipe: sempre por textContent. O servidor é quem decide e guarda a ordem;
// a tela só antecipa o movimento (e desfaz se o servidor recusar).
import { candidatosDaFuncao, podeGerirEquipe } from '../../shared/acesso.js';
import { DISCADOR } from '../../shared/discador.js';
import { ETAPAS, rotuloEtapa } from '../../shared/crm.js';
import { rotuloQuando, situacaoRetorno } from '../../shared/retornos.js';
import { formatarReais } from '../../shared/vendas.js';
import { chamar } from '../lib/http.js';
import { abrirDetalhe, formatarZap } from './crm-detalhe.js';
import { ligarParaCliente, motivoSemLigacaoDoCliente } from './ligacao-cliente.js';
import { criarVisaoRetornos } from './crm-retornos.js';
import { abrirGerenciador } from './crm-etiquetas.js';
import { criarEncaixe } from './encaixe.js';
import { el } from './dom.js';
import { abas, avisar, chipEtiqueta, comTrava, textoDoErro } from './ui.js';
import './crm.css';

const PASSO_ORDEM = 1024; // igual ao do servidor (services/crm.js)
const diaDeSaoPaulo = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }); // AAAA-MM-DD
const POR_PAGINA = 60; // cartões mostrados por coluna antes de "mostrar mais"
const ATUALIZA_MS = 30_000;

const primeiroNome = (nome) => String(nome ?? '').trim().split(/\s+/)[0] || nome;
const normaliza = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function icone(caminho) {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('class', 'crm-ico');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', caminho);
  s.append(p);
  return s;
}
const ICONES = {
  comentario: 'M4 5h16v10H9l-5 4z',
  arquivo: 'M8 12.5l6.5-6.5a3 3 0 014.2 4.2l-8 8a5 5 0 01-7-7l7.5-7.5',
  tarefa: 'M5 12.5l4.5 4.5L19 7.5',
  retorno: 'M12 7v5l3.5 2M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
};

export function criarCrm({ raiz, usuario, aoSessaoExpirar, irPara, ligacao = null, discador = null }) {
  const gestor = podeGerirEquipe(usuario);
  let montado = false;
  let aberto = false;
  let timer = null;
  let rodada = 0;
  let arrastando = null; // id do cartão em movimento
  let estado = { leads: [], etiquetas: [], pessoas: [], retornos: { meusAtrasados: 0, meusHoje: 0, atrasados: 0, hoje: 0 } };
  let visao = 'quadro';
  // Relógio do SERVIDOR (o aparelho pode estar adiantado ou atrasado): a última hora que ele informou + o tempo que passou desde então.
  let relogio = { base: Date.now(), t0: performance.now() };
  let resumo = null;
  const filtros = { busca: '', sdr: '', closer: '', etiqueta: '' };
  // Modo "lista de ligações": marcar clientes do quadro para ligar em sequência (o discador é o mesmo do SDR).
  const selecao = { ativa: false, ids: new Set() };
  const mostrar = Object.fromEntries(ETAPAS.map((e) => [e.id, POR_PAGINA]));
  const refs = {};

  // Reunião marcada pelo cartão do cliente: mesma janela do encaixe da área Reuniões, só que com os dados do cliente e as rotas do CRM.
  const encaixe = criarEncaixe({ hoje: () => diaDeSaoPaulo.format(new Date(ctx.agora())), aoCriar: () => {}, aoSessaoExpirar });

  const ctx = {
    agora: () => new Date(relogio.base + (performance.now() - relogio.t0)).toISOString(),
    sincronizarRelogio(iso) {
      if (Number.isFinite(Date.parse(iso))) relogio = { base: Date.parse(iso), t0: performance.now() };
    },
    usuario,
    gestor,
    etiquetas: () => estado.etiquetas,
    pessoas: () => estado.pessoas,
    aoEtiquetas(lista) {
      estado = { ...estado, etiquetas: lista };
      montarFiltros();
    },
    aoSessaoExpirar,
    falha(err) {
      if (aoSessaoExpirar(err)) return true;
      avisar(textoDoErro(err), 'erro');
      return false;
    },
    irPara,
    aoFechar: () => carregar({ silencioso: true }),
    /** Botão "Agendar reunião" do cartão: abre o encaixe já com os dados do cliente; `aoCriar` roda depois que a reunião entrou na agenda. */
    agendarReuniao: (cliente, aoCriar) => encaixe.abrir(null, { cliente, aoCriar }),
    /** Botão "Ligar" do cliente (nulo se a tela não tiver o painel de ligação). O painel flutuante fica fora de janelas modais: quem chama fecha a sua antes. */
    ligar: ligacao ? (cliente) => ligarParaCliente({ ligacao, cliente: () => cliente, aoFim: () => carregar({ silencioso: true }) })() : null,
  };

  const nomeDe = (email) => estado.pessoas.find((p) => p.email === email)?.nome ?? String(email ?? '').split('@')[0];
  const ordenados = (lista) => [...lista].sort((a, b) => a.ordem - b.ordem || a.criadoEm.localeCompare(b.criadoEm));

  /* ───────── dados ───────── */
  async function carregar({ silencioso = false } = {}) {
    const minha = ++rodada;
    if (!silencioso) refs.aviso.textContent = 'Carregando…';
    try {
      const [p, r] = await Promise.all([chamar('/admin/crm/painel'), chamar('/admin/crm/resumo')]);
      if (minha !== rodada || arrastando) return; // chegou uma resposta mais nova (ou há um arrasto em andamento): descarta
      estado = p;
      resumo = r;
      ctx.sincronizarRelogio(p.agora);
      refs.aviso.textContent = '';
      montarFiltros();
      desenhar();
      desenharRetornos();
    } catch (err) {
      if (aoSessaoExpirar(err)) return;
      if (!silencioso) refs.aviso.textContent = textoDoErro(err);
    }
  }

  /* ───────── filtros ───────── */
  const passa = (l) => {
    if (filtros.busca) {
      const alvo = normaliza(`${l.nome} ${l.categoria ?? ''} ${l.instagram ?? ''} ${l.endereco ?? ''}`) + ` ${l.whatsapp ?? ''} ${l.telefone ?? ''}`;
      const termo = normaliza(filtros.busca.trim());
      const digitos = filtros.busca.replace(/\D/g, '');
      if (!alvo.includes(termo) && !(digitos.length >= 4 && alvo.includes(digitos))) return false;
    }
    if (filtros.sdr === '-') {
      if (l.sdr) return false;
    } else if (filtros.sdr && l.sdr !== filtros.sdr) return false;
    if (filtros.closer === '-') {
      if (l.closer) return false;
    } else if (filtros.closer && l.closer !== filtros.closer) return false;
    if (filtros.etiqueta === '-') {
      if (l.etiquetas.length) return false;
    } else if (filtros.etiqueta && !l.etiquetas.some((e) => e.id === filtros.etiqueta)) return false;
    return true;
  };
  const filtrando = () => Object.values(filtros).some(Boolean);

  function montarFiltros() {
    const preencher = (select, chave, primeira, extras) => {
      const atual = filtros[chave];
      select.replaceChildren(el('option', { value: '', textContent: primeira }), ...extras.map(([v, t]) => el('option', { value: v, textContent: t })));
      if (![...select.options].some((o) => o.value === atual)) filtros[chave] = '';
      select.value = filtros[chave];
    };
    const emailsUsados = (campo) => new Set(estado.leads.map((l) => l[campo]).filter(Boolean));
    const pessoasDe = (funcao, campo) => {
      const base = candidatosDaFuncao(estado.pessoas, funcao).map((p) => [p.email, p.nome]);
      const conhecidos = new Set(base.map(([e]) => e));
      return [...base, ...[...emailsUsados(campo)].filter((e) => !conhecidos.has(e)).map((e) => [e, nomeDe(e)])];
    };
    preencher(refs.fSdr, 'sdr', 'Todos os SDRs', [['-', 'Sem SDR'], ...pessoasDe('sdr', 'sdr')]);
    preencher(refs.fCloser, 'closer', 'Todos os Closers', [['-', 'Sem Closer'], ...pessoasDe('closer', 'closer')]);
    preencher(refs.fEtiqueta, 'etiqueta', 'Todas as etiquetas', [['-', 'Sem etiqueta'], ...estado.etiquetas.map((e) => [e.id, e.nome])]);
  }

  /* ───────── desenho ───────── */
  function desenharResumo() {
    if (!resumo) return;
    const v = resumo.vendas;
    const itens = [
      ['Clientes', String(resumo.leads.total)],
      ['Vendido', formatarReais(v.vendidoCentavos)],
      ['Recebido', formatarReais(v.recebidoCentavos)],
      ['A receber', formatarReais(v.aReceberCentavos)],
      ['Atrasado', formatarReais(v.atrasadoCentavos), v.atrasadoCentavos > 0],
    ];
    refs.resumo.replaceChildren(...itens.map(([k, valor, alerta]) => el('div', { className: `crm-numero${alerta ? ' crm-numero--alerta' : ''}` }, el('dt', { textContent: k }), el('dd', { textContent: valor }))));
  }

  function cartao(l) {
    const li = el('li', { className: `crm-card${selecao.ativa ? ' crm-card--escolher' : ''}`, draggable: !selecao.ativa });
    li.dataset.id = l.id;
    const contagens = el('span', { className: 'crm-card__contagens' });
    const conta = (ic, n, rotulo, texto) => {
      const s = el('span', { className: 'crm-card__conta', title: `${n} ${rotulo}` }, icone(ICONES[ic]), texto ?? String(n));
      s.setAttribute('aria-label', `${n} ${rotulo}`);
      return s;
    };
    if (l.comentarios) contagens.append(conta('comentario', l.comentarios, l.comentarios === 1 ? 'comentário' : 'comentários'));
    if (l.arquivos) contagens.append(conta('arquivo', l.arquivos, l.arquivos === 1 ? 'arquivo' : 'arquivos'));
    if (l.tarefas) contagens.append(conta('tarefa', l.tarefas.feitas, `de ${l.tarefas.total} tarefas concluídas`, `${l.tarefas.feitas}/${l.tarefas.total}`));

    const pessoas = el('span', { className: 'crm-card__pessoas' });
    if (l.sdr) pessoas.append(el('span', { className: 'adm-chip crm-papel', title: `SDR: ${nomeDe(l.sdr)}`, textContent: `SDR ${primeiroNome(nomeDe(l.sdr))}` }));
    if (l.closer) pessoas.append(el('span', { className: 'adm-chip crm-papel crm-papel--closer', title: `Closer: ${nomeDe(l.closer)}`, textContent: `Closer ${primeiroNome(nomeDe(l.closer))}` }));

    const etqs = el('span', { className: 'crm-card__etqs' }, ...l.etiquetas.slice(0, 3).map(chipEtiqueta));
    if (l.etiquetas.length > 3) etqs.append(el('span', { className: 'adm-etq adm-etq--cinza', title: l.etiquetas.slice(3).map((e) => e.nome).join(', '), textContent: `+${l.etiquetas.length - 3}` }));

    const sub = l.categoria || (l.whatsapp ? formatarZap(l.whatsapp) : l.instagram ? `@${l.instagram}` : '');
    const botao = el('button', { className: 'crm-card__abrir', type: 'button', 'data-rastro': 'Abrir cartão do cliente' }, el('strong', { className: 'crm-card__nome', textContent: l.nome }), ...(sub ? [el('span', { className: 'crm-card__sub', textContent: sub })] : []));
    botao.addEventListener('click', () => abrirDetalhe(ctx, l.id));
    if (selecao.ativa) li.append(caixaSelecao(l));
    li.append(botao);
    if (l.proximoRetorno) {
      const agora = ctx.agora();
      const sit = situacaoRetorno(l.proximoRetorno.quando, agora, null, l.proximoRetorno.tentativa); // o relógio vira roxo → amarelo → vermelho sozinho; "perdido" e "sumiu" o servidor decide
      const quando = rotuloQuando(l.proximoRetorno.quando, agora);
      const texto = sit === 'perdido' ? `Retorno perdido · ${quando}` : sit === 'sumiu' ? `Cliente sumiu · ${quando}` : `Retorno ${quando}`;
      li.append(el('span', { className: `crm-card__retorno crm-card__retorno--${sit}`, title: texto }, icone(ICONES.retorno), texto));
    }
    if (l.etiquetas.length) li.append(etqs);
    if (l.venda) li.append(el('span', { className: 'crm-card__venda', textContent: `${formatarReais(l.venda.vendidoCentavos)} · recebido ${formatarReais(l.venda.recebidoCentavos)}` }));
    if (pessoas.children.length || contagens.children.length) li.append(el('div', { className: 'crm-card__rodape' }, pessoas, contagens));
    return li;
  }

  function desenhar() {
    desenharResumo();
    const visiveis = estado.leads.filter(passa);
    refs.limpar.hidden = !filtrando();
    for (const e of ETAPAS) {
      const todos = estado.leads.filter((l) => l.etapa === e.id);
      const lista = ordenados(visiveis.filter((l) => l.etapa === e.id));
      const col = refs.colunas[e.id];
      const soma = e.id === 'vendido' ? todos.reduce((s, l) => s + (l.venda?.vendidoCentavos ?? 0), 0) : 0;
      col.cont.textContent = filtrando() ? `${lista.length} de ${todos.length}` : String(todos.length);
      col.soma.textContent = soma ? formatarReais(soma) : '';
      col.soma.hidden = !soma;
      col.ul.replaceChildren(...lista.slice(0, mostrar[e.id]).map(cartao));
      if (!lista.length) col.ul.append(el('li', { className: 'crm-col__vazia', textContent: filtrando() ? 'Nenhum cliente com esses filtros.' : 'Arraste um cliente para cá.' }));
      const resto = lista.length - mostrar[e.id];
      col.mais.hidden = resto <= 0;
      col.mais.textContent = `Mostrar mais (${resto})`;
      col.marcar.hidden = !selecao.ativa || !lista.length;
    }
    refs.vazio.hidden = estado.leads.length > 0;
    pintarSelecao();
  }

  /* ───────── retornos: aba, aviso no topo e troca de visão ───────── */
  function desenharRetornos() {
    const { meusAtrasados, meusHoje } = estado.retornos;
    const total = meusAtrasados + meusHoje;
    refs.visoes.rotular('retornos', total ? `Retornos (${total})` : 'Retornos');
    const partes = [];
    if (meusAtrasados) partes.push(`${meusAtrasados} atrasado${meusAtrasados === 1 ? '' : 's'}`);
    if (meusHoje) partes.push(`${meusHoje} para hoje`);
    refs.alertaRetornos.hidden = visao !== 'quadro' || !total;
    refs.alertaRetornos.classList.toggle('crm-alerta-retornos--atrasado', meusAtrasados > 0);
    refs.alertaTexto.textContent = `Você tem ${total === 1 ? '1 retorno' : `${total} retornos`} para fazer: ${partes.join(' e ')}.`;
  }

  function trocarVisao(id) {
    visao = id;
    refs.vistaQuadro.hidden = id !== 'quadro';
    refs.visaoRetornos.raiz.hidden = id !== 'retornos';
    desenharRetornos();
    if (id === 'retornos') refs.visaoRetornos.abrir();
    else refs.visaoRetornos.parar();
  }

  /* ───────── arrastar e soltar ───────── */
  const marcador = el('li', { className: 'crm-marcador', 'aria-hidden': 'true' });

  function cartaoSeguinte(lista, y) {
    for (const c of lista.querySelectorAll('.crm-card:not(.arrastando)')) {
      const r = c.getBoundingClientRect();
      if (y < r.top + r.height / 2) return c;
    }
    return null;
  }

  function limparArrasto() {
    arrastando = null;
    marcador.remove();
    document.body.classList.remove('crm-arrastando');
    for (const c of refs.quadro.querySelectorAll('.arrastando, .crm-col--alvo')) c.classList.remove('arrastando', 'crm-col--alvo');
  }

  async function mover(id, etapa, antesDe) {
    const lead = estado.leads.find((l) => l.id === id);
    if (!lead) return;
    const coluna = ordenados(estado.leads.filter((l) => l.etapa === etapa && l.id !== id));
    let i = antesDe ? coluna.findIndex((l) => l.id === antesDe) : coluna.length;
    if (i < 0) i = coluna.length;
    const naMesmaPosicao = lead.etapa === etapa && i === ordenados(estado.leads.filter((l) => l.etapa === etapa)).findIndex((l) => l.id === id); // soltou onde já estava
    if (naMesmaPosicao) return desenhar();
    const antes = coluna[i - 1]?.ordem;
    const depois = coluna[i]?.ordem;
    const ordem = antes === undefined && depois === undefined ? PASSO_ORDEM : antes === undefined ? depois - PASSO_ORDEM : depois === undefined ? antes + PASSO_ORDEM : (antes + depois) / 2;
    const anterior = { etapa: lead.etapa, ordem: lead.ordem };
    Object.assign(lead, { etapa, ordem });
    desenhar();
    try {
      const r = await chamar(`/admin/crm/leads/${encodeURIComponent(id)}/mover`, { metodo: 'POST', corpo: { etapa, ...(antesDe ? { antesDe } : {}) } });
      Object.assign(lead, { etapa: r.lead.etapa, ordem: r.lead.ordem });
      desenhar();
      if (anterior.etapa !== etapa) {
        if (etapa === 'vendido' && !lead.venda) avisar('Movido para “Vendido”. Abra o cartão → Vendas para registrar o valor e o pagamento.');
        carregar({ silencioso: true }); // atualiza os totais e a ordem real (o servidor pode ter renumerado a coluna)
      }
    } catch (err) {
      Object.assign(lead, anterior);
      desenhar();
      ctx.falha(err);
    }
  }

  function ligarArrasto(quadro) {
    quadro.addEventListener('dragstart', (e) => {
      const li = e.target instanceof Element ? e.target.closest('.crm-card') : null;
      if (!li) return;
      arrastando = li.dataset.id;
      e.dataTransfer.setData('text/plain', arrastando);
      e.dataTransfer.effectAllowed = 'move';
      marcador.style.height = `${li.offsetHeight}px`;
      requestAnimationFrame(() => {
        li.classList.add('arrastando'); // depois do "retrato" do arrasto, para o retrato sair inteiro
        document.body.classList.add('crm-arrastando');
      });
    });
    quadro.addEventListener('dragend', limparArrasto);
    quadro.addEventListener('dragover', (e) => {
      if (!arrastando) return;
      const col = e.target instanceof Element ? e.target.closest('.crm-col') : null;
      if (!col) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      for (const c of quadro.querySelectorAll('.crm-col--alvo')) if (c !== col) c.classList.remove('crm-col--alvo');
      col.classList.add('crm-col--alvo');
      const ul = col.querySelector('.crm-col__lista');
      const alvo = cartaoSeguinte(ul, e.clientY);
      if (marcador.parentNode !== ul || marcador.nextElementSibling !== alvo) ul.insertBefore(marcador, alvo);
      const r = quadro.getBoundingClientRect(); // rolagem lateral perto das bordas
      if (e.clientX < r.left + 56) quadro.scrollLeft -= 18;
      else if (e.clientX > r.right - 56) quadro.scrollLeft += 18;
    });
    quadro.addEventListener('drop', (e) => {
      if (!arrastando) return;
      const col = e.target instanceof Element ? e.target.closest('.crm-col') : null;
      if (!col) return;
      e.preventDefault();
      let proximo = marcador.parentNode ? marcador.nextElementSibling : null;
      while (proximo && !proximo.matches('.crm-card:not(.arrastando)')) proximo = proximo.nextElementSibling;
      const id = arrastando;
      const etapa = col.dataset.etapa;
      const antesDe = proximo?.dataset.id ?? null;
      limparArrasto();
      mover(id, etapa, antesDe);
    });
  }

  /* ───────── lista de ligações a partir do CRM ───────── */
  const contatoDe = (l) => ({ chave: l.id, leadId: l.id, nome: l.nome, sub: l.categoria || '', whatsapp: l.whatsapp ?? '', telefone: l.telefone ?? '' });
  const dáParaLigar = (l) => !motivoSemLigacaoDoCliente(l);

  function caixaSelecao(l) {
    const motivo = motivoSemLigacaoDoCliente(l);
    const caixa = el('input', { type: 'checkbox', checked: selecao.ids.has(l.id), disabled: !!motivo });
    caixa.setAttribute('aria-label', `Escolher ${l.nome} para a lista de ligações`);
    caixa.addEventListener('change', () => {
      if (caixa.checked) selecao.ids.add(l.id);
      else selecao.ids.delete(l.id);
      pintarSelecao();
    });
    return el('label', { className: 'crm-card__sel', title: motivo ?? 'Escolher para a lista de ligações' }, caixa);
  }

  function marcarColuna(etapa) {
    const alvo = ordenados(estado.leads.filter((l) => l.etapa === etapa && passa(l))).filter(dáParaLigar);
    const todos = alvo.length && alvo.every((l) => selecao.ids.has(l.id));
    for (const l of alvo) {
      if (todos) selecao.ids.delete(l.id);
      else if (selecao.ids.size < DISCADOR.maxItens) selecao.ids.add(l.id);
    }
    if (!todos && selecao.ids.size >= DISCADOR.maxItens) avisar(`Uma lista tem no máximo ${DISCADOR.maxItens} contatos.`);
    desenhar();
  }

  /** Só entram os clientes escolhidos que continuam no quadro (alguém pode ter apagado/movido no meio) e têm telefone que dê para ligar. */
  const escolhidos = () => [...selecao.ids].map((id) => estado.leads.find((l) => l.id === id)).filter((l) => l && dáParaLigar(l));

  function pintarSelecao() {
    if (!refs.selecao) return;
    refs.selecao.hidden = !selecao.ativa;
    refs.alternarLista.setAttribute('aria-pressed', String(selecao.ativa));
    if (!selecao.ativa) return;
    const n = escolhidos().length;
    refs.selecaoTxt.textContent = n ? `${n} ${n === 1 ? 'cliente escolhido' : 'clientes escolhidos'}` : 'Marque os clientes que quer ligar em sequência (ou use “Marcar coluna”).';
    refs.criarLista.disabled = !n;
    refs.limparLista.disabled = !selecao.ids.size;
  }

  function alternarSelecao(ativa) {
    selecao.ativa = ativa;
    if (!ativa) selecao.ids.clear();
    desenhar();
  }

  function criarLista() {
    if (discador.aberto()) return avisar('Já existe uma lista de ligações aberta. Termine ou feche ela antes de criar outra.', 'erro');
    const lista = escolhidos().slice(0, DISCADOR.maxItens);
    if (!lista.length) return;
    discador.abrir({ titulo: 'Lista de ligações do CRM', subtitulo: 'Clientes do CRM', contatos: lista.map(contatoDe), aoFechar: () => carregar({ silencioso: true }) });
    alternarSelecao(false);
  }

  /* ───────── novo cliente ───────── */
  function abrirNovo() {
    const d = el('dialog', { className: 'adm-dialogo adm-dialogo--largo' });
    d.setAttribute('aria-labelledby', 'crm-novo-titulo');
    const campo = (nome, rotulo, extra = {}) => {
      const i = el('input', { type: 'text', name: nome, autocomplete: 'off', ...extra });
      return { i, rotulo: el('label', { className: 'adm-campo' }, el('span', { textContent: rotulo }), i) };
    };
    const f = {
      nome: campo('nome', 'Empresa', { maxLength: 160, required: true }),
      categoria: campo('categoria', 'Segmento', { maxLength: 120 }),
      whatsapp: campo('whatsapp', 'WhatsApp', { inputMode: 'tel', maxLength: 30, placeholder: '(11) 99999-8888' }),
      telefone: campo('telefone', 'Telefone', { inputMode: 'tel', maxLength: 40 }),
      instagram: campo('instagram', 'Instagram (sem @)', { maxLength: 31, autocapitalize: 'none', spellcheck: false }),
      site: campo('site', 'Site', { inputMode: 'url', maxLength: 300, autocapitalize: 'none', spellcheck: false, placeholder: 'https://' }),
    };
    const etapa = el('select', { className: 'adm-select' }, ...ETAPAS.map((e) => el('option', { value: e.id, textContent: e.rotulo })));
    const pessoa = (funcao, rotulo) => {
      const lista = candidatosDaFuncao(estado.pessoas, funcao);
      const s = el('select', { className: 'adm-select' }, el('option', { value: '', textContent: 'Ninguém' }), ...lista.map((p) => el('option', { value: p.email, textContent: p.nome })));
      if (usuario.funcao === funcao && lista.some((p) => p.email === usuario.email)) s.value = usuario.email; // quem cadastra já vem como responsável da própria função
      return { s, rotulo: el('label', { className: 'adm-campo' }, el('span', { textContent: rotulo }), s) };
    };
    const sdr = pessoa('sdr', 'SDR responsável');
    const closer = pessoa('closer', 'Closer responsável');
    const notas = el('textarea', { className: 'adm-area', rows: 3, maxLength: 4000, placeholder: 'Anotações iniciais (opcional)' });
    const erro = el('p', { className: 'adm-erro', role: 'alert' });
    const salvar = el('button', { className: 'adm-btn adm-btn--laranja', type: 'submit', textContent: 'Adicionar cliente' });
    const cancelar = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Cancelar' });
    cancelar.addEventListener('click', () => d.close());
    const form = el(
      'form',
      { className: 'adm-form-grade', noValidate: true },
      el('h2', { id: 'crm-novo-titulo', textContent: 'Novo cliente' }),
      el('div', { className: 'crm-grade2' }, ...Object.values(f).map((x) => x.rotulo)),
      el('div', { className: 'crm-grade2' }, el('label', { className: 'adm-campo' }, el('span', { textContent: 'Etapa' }), etapa), sdr.rotulo, closer.rotulo),
      el('label', { className: 'adm-campo' }, el('span', { textContent: 'Notas' }), notas),
      erro,
      el('div', { className: 'adm-dialogo__acoes' }, cancelar, salvar),
    );
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      comTrava(salvar, async () => {
        erro.textContent = '';
        if (!f.nome.i.value.trim()) return (erro.textContent = 'Informe o nome da empresa.');
        const corpo = { nome: f.nome.i.value, origem: 'manual', etapa: etapa.value };
        for (const k of ['categoria', 'whatsapp', 'telefone', 'instagram', 'site']) if (f[k].i.value.trim()) corpo[k] = f[k].i.value;
        if (notas.value.trim()) corpo.notas = notas.value;
        if (sdr.s.value) corpo.sdr = sdr.s.value;
        if (closer.s.value) corpo.closer = closer.s.value;
        try {
          const r = await chamar('/admin/crm/leads', { metodo: 'POST', corpo });
          d.close();
          if (r.jaExistia) avisar(`Este contato já está no CRM (${rotuloEtapa(r.lead.etapa)}).`, 'erro');
          else avisar('Cliente adicionado.');
          await carregar({ silencioso: true });
          if (r.jaExistia) abrirDetalhe(ctx, r.lead.id);
        } catch (err) {
          if (!aoSessaoExpirar(err)) erro.textContent = textoDoErro(err);
        }
      });
    });
    d.append(form);
    d.addEventListener('close', () => d.remove());
    document.body.append(d);
    d.showModal();
    f.nome.i.focus();
  }

  /* ───────── montagem ───────── */
  function montar() {
    montado = true;
    const busca = el('input', { type: 'search', className: 'crm-busca', placeholder: 'Buscar cliente, @, telefone…', 'aria-label': 'Buscar cliente', autocomplete: 'off', maxLength: 80 });
    let esperaBusca = null;
    busca.addEventListener('input', () => {
      clearTimeout(esperaBusca);
      esperaBusca = setTimeout(() => {
        filtros.busca = busca.value;
        desenhar();
      }, 160);
    });
    const seletor = (chave, rotulo) => {
      const s = el('select', { className: 'adm-select crm-filtro', 'aria-label': rotulo });
      s.addEventListener('change', () => {
        filtros[chave] = s.value;
        desenhar();
      });
      return s;
    };
    refs.fSdr = seletor('sdr', 'Filtrar por SDR');
    refs.fCloser = seletor('closer', 'Filtrar por Closer');
    refs.fEtiqueta = seletor('etiqueta', 'Filtrar por etiqueta');
    refs.limpar = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Limpar filtros', hidden: true });
    refs.limpar.addEventListener('click', () => {
      Object.assign(filtros, { busca: '', sdr: '', closer: '', etiqueta: '' });
      busca.value = '';
      montarFiltros();
      desenhar();
    });
    const novo = el('button', { className: 'adm-btn adm-btn--laranja adm-btn--mini', type: 'button', textContent: '+ Novo cliente' });
    novo.addEventListener('click', abrirNovo);
    const etq = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Etiquetas' });
    etq.addEventListener('click', () => abrirGerenciador(ctx));
    const atualizar = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Atualizar' });
    atualizar.addEventListener('click', () => carregar());

    refs.alternarLista = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Lista de ligações', hidden: !(ligacao && discador), 'data-rastro': 'Lista de ligações do CRM' });
    refs.alternarLista.setAttribute('aria-pressed', 'false');
    refs.alternarLista.title = 'Escolha vários clientes e ligue para um de cada vez, automaticamente';
    refs.alternarLista.addEventListener('click', () => alternarSelecao(!selecao.ativa));
    refs.selecaoTxt = el('p', { className: 'crm-selecao__txt', role: 'status' });
    refs.limparLista = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Limpar' });
    refs.limparLista.addEventListener('click', () => {
      selecao.ids.clear();
      desenhar();
    });
    refs.criarLista = el('button', { className: 'adm-btn adm-btn--laranja adm-btn--mini', type: 'button', textContent: 'Criar lista de ligações', 'data-rastro': 'Criar lista de ligações' });
    refs.criarLista.addEventListener('click', criarLista);
    const sairLista = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Cancelar' });
    sairLista.addEventListener('click', () => alternarSelecao(false));
    refs.selecao = el('div', { className: 'crm-selecao', hidden: true }, refs.selecaoTxt, el('div', { className: 'crm-selecao__acoes' }, refs.limparLista, sairLista, refs.criarLista));
    refs.resumo = el('dl', { className: 'crm-resumo' });
    refs.aviso = el('p', { className: 'adm-aviso', role: 'status' });
    refs.vazio = el('p', { className: 'adm-vazio', hidden: true, textContent: 'O CRM está vazio. Adicione um cliente ou salve empresas na aba Novos clientes.' });
    refs.quadro = el('div', { className: 'crm-quadro', role: 'group', 'aria-label': 'Quadro de clientes por etapa' });
    refs.colunas = {};
    for (const e of ETAPAS) {
      const cont = el('span', { className: 'crm-col__cont' });
      const soma = el('span', { className: 'crm-col__soma', hidden: true });
      const ul = el('ul', { className: 'crm-col__lista', 'aria-label': e.rotulo });
      const mais = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini crm-col__mais', type: 'button', hidden: true });
      mais.addEventListener('click', () => {
        mostrar[e.id] += POR_PAGINA;
        desenhar();
      });
      const col = el('section', { className: 'crm-col' }, el('header', { className: 'crm-col__cab' }, el('h2', { className: 'crm-col__titulo', textContent: e.rotulo }), cont, soma), el('p', { className: 'crm-col__ajuda adm-pequeno', textContent: e.ajuda }), ul, mais);
      const marcar = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini crm-col__marcar', type: 'button', textContent: 'Marcar coluna', hidden: true });
      marcar.addEventListener('click', () => marcarColuna(e.id));
      col.querySelector('.crm-col__cab').append(marcar);
      col.dataset.etapa = e.id;
      refs.colunas[e.id] = { cont, soma, ul, mais, marcar };
      refs.quadro.append(col);
    }
    ligarArrasto(refs.quadro);

    refs.vistaQuadro = el(
      'div',
      { className: 'crm-visao' },
      refs.resumo,
      el('div', { className: 'crm-barra' }, busca, refs.fSdr, refs.fCloser, refs.fEtiqueta, refs.limpar, el('span', { className: 'crm-barra__espaco' }), refs.alternarLista, etq, atualizar, novo),
      refs.selecao,
      refs.aviso,
      refs.vazio,
      refs.quadro,
      el('p', { className: 'adm-pequeno crm-dica', textContent: 'Arraste os cartões entre as colunas. No celular, abra o cartão e troque a etapa. Valores de venda ficam visíveis para quem tem acesso ao CRM.' }),
    );
    refs.visaoRetornos = criarVisaoRetornos({ ctx, abrirCliente: (id) => abrirDetalhe(ctx, id, { aba: 'retornos' }), aoMudar: () => carregar({ silencioso: true }) });
    refs.visoes = abas([['quadro', 'Quadro'], ['retornos', 'Retornos']], trocarVisao);
    refs.alertaTexto = el('span');
    const verRetornos = el('button', { className: 'adm-btn adm-btn--mini', type: 'button', textContent: 'Ver retornos', 'data-rastro': 'Ver retornos pendentes' });
    verRetornos.addEventListener('click', () => refs.visoes.marcar('retornos'));
    refs.alertaRetornos = el('div', { className: 'crm-alerta-retornos', role: 'status', hidden: true }, refs.alertaTexto, verRetornos);
    raiz.append(el('div', { className: 'crm-visoes' }, refs.visoes.barra), refs.alertaRetornos, refs.vistaQuadro, refs.visaoRetornos.raiz);
    refs.visoes.marcar('quadro');
  }

  const ocupado = () => !!document.querySelector('dialog[open]') || !!arrastando;

  return {
    abrir({ lead } = {}) {
      if (!montado) montar();
      aberto = true;
      clearInterval(timer);
      timer = setInterval(() => {
        if (aberto && document.visibilityState === 'visible' && !ocupado()) {
          carregar({ silencioso: true });
          if (visao === 'retornos') refs.visaoRetornos.atualizar({ silencioso: true });
        }
      }, ATUALIZA_MS);
      carregar().then(() => {
        if (lead && aberto) abrirDetalhe(ctx, lead);
      });
    },
    fechar() {
      aberto = false;
      selecao.ativa = false;
      selecao.ids.clear();
      clearInterval(timer);
      rodada += 1; // respostas em voo deixam de valer
      refs.visaoRetornos?.parar();
    },
  };
}
