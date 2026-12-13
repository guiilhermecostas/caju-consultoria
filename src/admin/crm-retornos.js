// Retornos do CRM: "o cliente pediu para ligar de novo neste dia e horário". Três peças:
//  · painelRetornos: a aba "Retornos" do cartão do cliente (marcar, concluir, reagendar, cancelar);
//  · criarVisaoRetornos: a visão "Retornos" do CRM (todos os retornos pendentes, agrupados em atrasados / hoje / próximos);
//  · camposDeHorario / abrirReagendar: dia + horário com atalhos, usados pelas duas.
// Quem decide o que é "hoje", "atrasado" e qual é o instante certo é o servidor (relógio de São Paulo); a tela só mostra o que ele devolve.
// Nota do cliente e nomes entram no DOM só por textContent.
import { rotuloEtapa } from '../../shared/crm.js';
import { LIMITES_RETORNO, atalhosRetorno, partesSP, rotuloQuando, situacaoRetorno } from '../../shared/retornos.js';
import { chamar } from '../lib/http.js';
import { el } from './dom.js';
import { motivoSemLigacaoDoCliente } from './ligacao-cliente.js';
import { avisar, comTrava, confirmar, formatarZap, textoDoErro } from './ui.js';
import './crm-retornos.css';

const SITUACOES = {
  perdido: ['Retorno perdido', 'adm-chip--perigo'],
  sumiu: ['Cliente sumiu', 'adm-chip--marca'],
  atrasado: ['Atrasado', 'adm-chip--perigo'],
  'em-breve': ['Em até 1 hora', 'adm-chip--alerta'],
  hoje: ['Hoje', 'adm-chip--roxo'],
  proximo: ['Agendado', ''],
  feito: ['Feito', 'adm-chip--ok'],
};
const GRUPOS = [
  ['atrasado', 'Atrasados', 'O horário já passou. "Cliente sumiu": tentaram ligar e ele não atendeu (a IA do SDR chama pelo WhatsApp para marcar uma videochamada rápida). "Perdido": ninguém tentou.'],
  ['hoje', 'Hoje', 'Ainda dá tempo de ligar hoje (amarelo: falta 1 hora ou menos).'],
  ['proximo', 'Próximos dias', ''],
];
/** Cada fase vai para um dos 3 grupos da tela (as fases urgentes ficam juntas em "Atrasados"). */
const grupoDe = (sit) => (['perdido', 'sumiu', 'atrasado'].includes(sit) ? 'atrasado' : ['hoje', 'em-breve'].includes(sit) ? 'hoje' : sit);

const agoraDe = (ctx) => (ctx.agora ? ctx.agora() : new Date().toISOString());
const maiuscula = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const apenasDigitos = (t) => String(t ?? '').replace(/\D/g, '');
const pendentes = (lista) => lista.filter((r) => !r.feitoEm);

/** Número para o link "Ligar": só dígitos (o servidor já guarda o WhatsApp assim); outro texto qualquer nunca vira link. */
function linkDeLigacao(cliente) {
  const zap = apenasDigitos(cliente?.whatsapp);
  if (zap.length >= 10 && zap.length <= 15) return `tel:+${zap}`;
  const tel = apenasDigitos(cliente?.telefone);
  return tel.length >= 8 && tel.length <= 15 ? `tel:${tel}` : null;
}

/** Dia + horário (com atalhos de um toque). O valor é só o que a pessoa vê; o servidor converte para o instante certo. */
export function camposDeHorario(ctx, inicial = null) {
  const agora = agoraDe(ctx);
  const atalhos = atalhosRetorno(agora);
  const base = inicial ?? atalhos[1];
  const data = el('input', { type: 'date', name: 'data', required: true, value: base.data, min: partesSP(agora).data });
  const hora = el('input', { type: 'time', name: 'hora', required: true, value: base.hora, step: 300 });
  const botoes = atalhos.map((a) => {
    const b = el('button', { type: 'button', className: 'crm-ret__atalho', textContent: a.rotulo, 'data-rastro': 'Atalho de horário do retorno' });
    b.addEventListener('click', () => {
      data.value = a.data;
      hora.value = a.hora;
      for (const x of botoes) x.setAttribute('aria-pressed', String(x === b));
    });
    b.setAttribute('aria-pressed', 'false');
    return b;
  });
  const limpar = () => botoes.forEach((b) => b.setAttribute('aria-pressed', 'false'));
  data.addEventListener('input', limpar);
  hora.addEventListener('input', limpar);
  const elemento = el(
    'div',
    { className: 'crm-ret__quando' },
    el('div', { className: 'crm-ret__atalhos', role: 'group', 'aria-label': 'Horários rápidos' }, ...botoes),
    el('div', { className: 'crm-grade2' }, el('label', { className: 'adm-campo' }, el('span', { textContent: 'Dia' }), data), el('label', { className: 'adm-campo' }, el('span', { textContent: 'Horário' }), hora)),
  );
  return { elemento, data, hora };
}

/** Janela para mudar o dia/horário de um retorno pendente. */
export function abrirReagendar(ctx, retorno, aoSalvar) {
  const d = el('dialog', { className: 'adm-dialogo' });
  d.setAttribute('aria-labelledby', 'ret-reag-titulo');
  const futuro = new Date(retorno.quando).getTime() > new Date(agoraDe(ctx)).getTime();
  const horario = camposDeHorario(ctx, futuro ? partesSP(retorno.quando) : null);
  const erro = el('p', { className: 'adm-erro', role: 'alert' });
  const salvar = el('button', { className: 'adm-btn adm-btn--laranja', type: 'submit', textContent: 'Reagendar', 'data-rastro': 'Salvar novo horário do retorno' });
  const cancelar = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Cancelar' });
  cancelar.addEventListener('click', () => d.close());
  const form = el(
    'form',
    { className: 'adm-form-grade', noValidate: true },
    el('h2', { id: 'ret-reag-titulo', textContent: 'Reagendar retorno' }),
    ...(retorno.cliente ? [el('p', { className: 'adm-pequeno', textContent: retorno.cliente.nome })] : []),
    horario.elemento,
    erro,
    el('div', { className: 'adm-dialogo__acoes' }, cancelar, salvar),
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    comTrava(salvar, async () => {
      erro.textContent = '';
      try {
        const r = await chamar(`/admin/crm/retornos/${encodeURIComponent(retorno.id)}`, { metodo: 'PATCH', corpo: { data: horario.data.value, hora: horario.hora.value } });
        d.close();
        avisar(`Retorno reagendado para ${rotuloQuando(r.retorno.quando, agoraDe(ctx))}.`);
        aoSalvar(r.retorno);
      } catch (err) {
        if (!ctx.aoSessaoExpirar(err)) erro.textContent = textoDoErro(err);
      }
    });
  });
  d.append(form);
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
  horario.hora.focus();
}

/**
 * Um retorno na lista. `aoMudar(retornoNovo | null)`: recebe o retorno atualizado (concluir/reabrir/reagendar) ou `null` quando foi cancelado.
 * `abrirCliente` só existe na visão geral (no cartão do cliente a pessoa já está nele).
 */
function itemRetorno(r, { ctx, aoMudar, abrirCliente = null }) {
  const agora = agoraDe(ctx);
  const sit = situacaoRetorno(r.quando, agora, r.feitoEm, r.tentativa);
  const [textoSit, classeSit] = SITUACOES[sit];
  const li = el('li', { className: `crm-ret__item crm-ret__item--${sit}` });

  const quem = el('div', { className: 'crm-ret__quem' });
  if (r.cliente && abrirCliente) {
    const nome = el('button', { className: 'crm-ret__cliente', type: 'button', textContent: r.cliente.nome, 'data-rastro': 'Abrir cliente do retorno' });
    nome.addEventListener('click', () => abrirCliente(r.cliente.id));
    const contato = r.cliente.whatsapp ? formatarZap(r.cliente.whatsapp) : r.cliente.telefone ?? '';
    quem.append(nome, el('span', { className: 'crm-ret__contato', textContent: [contato, rotuloEtapa(r.cliente.etapa)].filter(Boolean).join(' · ') }));
  }

  const topo = el(
    'div',
    { className: 'crm-ret__topo' },
    el('strong', { className: 'crm-ret__hora', textContent: maiuscula(rotuloQuando(r.quando, agora)) }),
    el('span', { className: `adm-chip ${classeSit}`.trim(), textContent: textoSit }),
  );
  const detalhes = [];
  if (r.nota) detalhes.push(el('p', { className: 'crm-ret__nota', textContent: r.nota }));
  const meta = [`Quem liga: ${r.responsavel.nome}`];
  if (r.feitoEm) meta.push(`Concluído por ${r.feitoPor ?? '—'} ${rotuloQuando(r.feitoEm, agora)}`);
  detalhes.push(el('p', { className: 'adm-pequeno crm-ret__meta', textContent: meta.join(' · ') }));

  const acoes = el('div', { className: 'crm-ret__acoes' });
  const botao = (rotulo, classe, rastro, acao) => {
    const b = el('button', { className: `adm-btn adm-btn--mini ${classe}`.trim(), type: 'button', textContent: rotulo, 'data-rastro': rastro });
    b.addEventListener('click', () => comTrava(b, async () => {
      try {
        await acao();
      } catch (err) {
        ctx.falha(err);
      }
    }));
    return b;
  };
  if (r.cliente && !r.feitoEm) {
    if (ctx.ligar) {
      // Liga pelo painel (a Twilio): só funciona na lista geral, onde o cartão do cliente não está aberto numa janela modal.
      if (abrirCliente) {
        const b = el('button', { className: 'adm-btn adm-btn--mini adm-btn--laranja adm-btn--ligar', type: 'button', textContent: 'Ligar', 'data-rastro': 'Ligar para o cliente' });
        const motivo = motivoSemLigacaoDoCliente(r.cliente);
        b.setAttribute('aria-disabled', motivo ? 'true' : 'false');
        b.title = motivo ?? 'Ligar para este cliente pelo painel';
        b.addEventListener('click', () => ctx.ligar(r.cliente));
        acoes.append(b);
      }
    } else {
      const ligar = linkDeLigacao(r.cliente);
      if (ligar) acoes.append(el('a', { className: 'adm-btn adm-btn--mini adm-btn--fantasma', href: ligar, textContent: 'Ligar', 'data-rastro': 'Ligar para o cliente' }));
    }
  }
  if (r.feitoEm) {
    acoes.append(botao('Reabrir', 'adm-btn--fantasma', 'Reabrir retorno', async () => aoMudar((await chamar(`/admin/crm/retornos/${encodeURIComponent(r.id)}/concluir`, { metodo: 'POST', corpo: { feito: false } })).retorno)));
  } else {
    acoes.append(
      botao('Já liguei', 'adm-btn--laranja', 'Concluir retorno', async () => {
        const x = (await chamar(`/admin/crm/retornos/${encodeURIComponent(r.id)}/concluir`, { metodo: 'POST', corpo: { feito: true } })).retorno;
        avisar('Retorno concluído.');
        aoMudar(x);
      }),
      botao('Reagendar', 'adm-btn--fantasma', 'Reagendar retorno', async () => abrirReagendar(ctx, r, (x) => aoMudar(x))),
    );
  }
  acoes.append(
    botao('Cancelar', 'adm-btn--fantasma crm-perigo', 'Cancelar retorno', async () => {
      if (!(await confirmar({ titulo: 'Cancelar este retorno?', texto: 'Ele deixa de aparecer na lista. O cliente continua no CRM.', ok: 'Cancelar retorno', perigo: true }))) return;
      await chamar(`/admin/crm/retornos/${encodeURIComponent(r.id)}`, { metodo: 'DELETE' });
      avisar('Retorno cancelado.');
      aoMudar(null);
    }),
  );
  li.append(...(quem.children.length ? [quem] : []), topo, ...detalhes, acoes);
  return li;
}

/* ───────── aba "Retornos" do cartão do cliente ───────── */
export function painelRetornos({ leadId, retornos, ctx, contar }) {
  let lista = [...retornos];
  const ul = el('ul', { className: 'crm-ret__lista', 'aria-label': 'Retornos deste cliente' });
  const erro = el('p', { className: 'adm-erro', role: 'alert' });

  const horario = camposDeHorario(ctx);
  const eu = ctx.usuario.email;
  const quemLiga = el('select', { className: 'adm-select', name: 'responsavel', 'aria-label': 'Quem vai ligar' });
  const pessoas = ctx.pessoas();
  for (const p of pessoas.some((x) => x.email === eu) ? pessoas : [{ email: eu, nome: ctx.usuario.nome ?? eu }, ...pessoas]) quemLiga.append(el('option', { value: p.email, textContent: p.email === eu ? `${p.nome} (eu)` : p.nome }));
  quemLiga.value = eu;
  const nota = el('textarea', { className: 'adm-area', rows: 2, maxLength: LIMITES_RETORNO.nota, placeholder: 'Ex.: pediu para ligar depois do almoço (opcional)', name: 'nota' });
  const salvar = el('button', { className: 'adm-btn adm-btn--laranja', type: 'submit', textContent: 'Marcar retorno', 'data-rastro': 'Marcar retorno' });
  const form = el(
    'form',
    { className: 'crm-ret__form adm-form-grade', noValidate: true },
    el('h3', { className: 'crm-sub', textContent: 'Marcar um retorno' }),
    el('p', { className: 'adm-pequeno', textContent: 'O cliente pediu para ligar de novo? Escolha o dia e o horário: ele aparece na aba Retornos do CRM.' }),
    horario.elemento,
    el('label', { className: 'adm-campo' }, el('span', { textContent: 'Quem vai ligar' }), quemLiga),
    el('label', { className: 'adm-campo' }, el('span', { textContent: 'Observação' }), nota),
    erro,
    el('div', { className: 'adm-dialogo__acoes' }, salvar),
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    comTrava(salvar, async () => {
      erro.textContent = '';
      const corpo = { data: horario.data.value, hora: horario.hora.value };
      if (nota.value.trim()) corpo.nota = nota.value;
      if (quemLiga.value && quemLiga.value !== eu) corpo.responsavel = quemLiga.value;
      try {
        const r = await chamar(`/admin/crm/leads/${encodeURIComponent(leadId)}/retornos`, { metodo: 'POST', corpo });
        lista = [...lista, r.retorno];
        nota.value = '';
        pintar();
        avisar(`Retorno marcado para ${rotuloQuando(r.retorno.quando, agoraDe(ctx))}.`);
      } catch (err) {
        if (!ctx.aoSessaoExpirar(err)) erro.textContent = textoDoErro(err);
      }
    });
  });

  const trocar = (novo, id) => {
    lista = novo ? lista.map((x) => (x.id === id ? novo : x)) : lista.filter((x) => x.id !== id);
    pintar();
  };
  function pintar() {
    contar(pendentes(lista).length || '');
    const ordenada = [...pendentes(lista).sort((a, b) => a.quando.localeCompare(b.quando)), ...lista.filter((r) => r.feitoEm).sort((a, b) => b.feitoEm.localeCompare(a.feitoEm))];
    ul.replaceChildren(...(ordenada.length ? ordenada.map((r) => itemRetorno(r, { ctx, aoMudar: (novo) => trocar(novo, r.id) })) : [el('li', { className: 'adm-vazio', textContent: 'Nenhum retorno marcado para este cliente.' })]));
  }
  pintar();
  return el('div', { className: 'crm-ret' }, form, el('h3', { className: 'crm-sub', textContent: 'Retornos deste cliente' }), ul);
}

/* ───────── visão geral: aba "Retornos" do CRM ───────── */
export function criarVisaoRetornos({ ctx, abrirCliente, aoMudar }) {
  let situacao = 'pendentes';
  let quem = 'eu';
  let dados = { retornos: [] };
  let rodada = 0;
  const raiz = el('section', { className: 'crm-ret-visao', 'aria-label': 'Retornos agendados' });
  const aviso = el('p', { className: 'adm-aviso', role: 'status' });
  const resumo = el('p', { className: 'crm-ret-visao__resumo', role: 'status' });
  const corpo = el('div', { className: 'crm-ret-visao__corpo' });

  const filtro = el('select', { className: 'adm-select crm-filtro', 'aria-label': 'Filtrar por quem liga' });
  filtro.addEventListener('change', () => {
    quem = filtro.value;
    desenhar();
  });
  const alternar = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Ver concluídos', 'data-rastro': 'Alternar retornos concluídos' });
  alternar.addEventListener('click', () => {
    situacao = situacao === 'pendentes' ? 'feitos' : 'pendentes';
    alternar.textContent = situacao === 'pendentes' ? 'Ver concluídos' : 'Ver pendentes';
    carregar();
  });
  const atualizar = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Atualizar' });
  atualizar.addEventListener('click', () => carregar());
  raiz.append(el('div', { className: 'crm-barra' }, filtro, el('span', { className: 'crm-barra__espaco' }), alternar, atualizar), resumo, aviso, corpo);

  function montarFiltro() {
    const pessoas = ctx.pessoas().filter((p) => p.email !== ctx.usuario.email);
    filtro.replaceChildren(el('option', { value: 'eu', textContent: 'Meus retornos' }), el('option', { value: 'todos', textContent: 'Todos' }), ...pessoas.map((p) => el('option', { value: p.email, textContent: p.nome })));
    if (![...filtro.options].some((o) => o.value === quem)) quem = 'eu';
    filtro.value = quem;
  }

  const meu = (r) => quem === 'todos' || r.responsavel.email === (quem === 'eu' ? ctx.usuario.email : quem);

  function desenhar() {
    const lista = dados.retornos.filter(meu);
    const agora = agoraDe(ctx);
    if (situacao === 'feitos') {
      resumo.textContent = lista.length ? `${lista.length} concluído${lista.length === 1 ? '' : 's'} recentemente.` : '';
      corpo.replaceChildren(lista.length ? secao('Concluídos recentemente', '', lista) : vazio('Nenhum retorno concluído ainda.'));
      return;
    }
    const por = { atrasado: [], hoje: [], proximo: [] };
    for (const r of lista) por[grupoDe(situacaoRetorno(r.quando, agora, r.feitoEm, r.tentativa))]?.push(r);
    const partes = [];
    if (por.atrasado.length) partes.push(`${por.atrasado.length} atrasado${por.atrasado.length === 1 ? '' : 's'}`);
    if (por.hoje.length) partes.push(`${por.hoje.length} para hoje`);
    if (por.proximo.length) partes.push(`${por.proximo.length} nos próximos dias`);
    resumo.textContent = partes.join(' · ');
    const secoes = GRUPOS.filter(([id]) => por[id].length).map(([id, titulo, ajuda]) => secao(titulo, ajuda, por[id], id));
    corpo.replaceChildren(...(secoes.length ? secoes : [vazio(quem === 'eu' ? 'Você não tem retornos pendentes. Quando um cliente pedir para ligar depois, abra o cartão dele → Retornos e marque o dia e o horário.' : 'Nenhum retorno pendente.')]));
  }

  const vazio = (texto) => el('p', { className: 'adm-vazio', textContent: texto });
  function secao(titulo, ajuda, itens, id = 'feito') {
    const ul = el('ul', { className: 'crm-ret__lista', 'aria-label': titulo });
    ul.append(...itens.map((r) => itemRetorno(r, { ctx, abrirCliente, aoMudar: () => { carregar({ silencioso: true }); aoMudar(); } })));
    return el('section', { className: `crm-ret__grupo crm-ret__grupo--${id}` }, el('h3', { className: 'crm-ret__grupo-titulo', textContent: `${titulo} (${itens.length})` }), ...(ajuda ? [el('p', { className: 'adm-pequeno', textContent: ajuda })] : []), ul);
  }

  async function carregar({ silencioso = false } = {}) {
    const minha = ++rodada;
    if (!silencioso) aviso.textContent = 'Carregando…';
    try {
      const r = await chamar(`/admin/crm/retornos?situacao=${situacao}`);
      if (minha !== rodada) return; // chegou uma resposta mais nova
      ctx.sincronizarRelogio?.(r.agora);
      dados = r;
      aviso.textContent = '';
      montarFiltro();
      desenhar();
    } catch (err) {
      if (ctx.aoSessaoExpirar(err)) return;
      if (!silencioso) aviso.textContent = textoDoErro(err);
    }
  }

  return {
    raiz,
    abrir: () => carregar(),
    atualizar: (opcoes) => carregar(opcoes),
    parar: () => {
      rodada += 1;
    },
  };
}
