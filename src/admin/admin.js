// Painel do administrador. Todo texto de cliente entra no DOM por textContent (nunca innerHTML): sem XSS.
import '@fontsource-variable/inter/wght.css';
import './admin.css';
import { podeAcessar, podeGerirEquipe } from '../../shared/acesso.js';
import { AVISO_MONITORAMENTO } from '../../shared/atividade.js';
import { EQUIPES, FATURAMENTOS, rotuloDe } from '../../shared/opcoes.js';
import { ErroApi, chamar } from '../lib/http.js';
import { criarAtividade } from './atividade.js';
import { criarApresentacao } from './apresentacao.js';
import { criarOverview } from './overview.js';
import { criarKpi } from './kpi.js';
import { criarSdrIa } from './sdria.js';
import { semEmailReal } from '../../shared/crm.js';
import { AREAS_AVULSAS, GRUPOS_NAV, IDS_AREAS, ROTULO_SECAO, grupoDaSecao } from '../../shared/navegacao.js';
import { criarCrm } from './crm.js';
import { $, $$, copiar, el } from './dom.js';
import { criarEncaixe } from './encaixe.js';
import { criarResultadoReuniao } from './resultado-reuniao.js';
import { criarEquipe } from './equipe.js';
import { criarMetas } from './metas.js';
import { criarDiscador } from './discador.js';
import { criarLigacao } from './ligacao.js';
import { criarFaixaMetas } from './metas-faixa.js';
import { criarPwa } from './pwa.js';
import { criarRastro } from './rastro.js';
import { criarAvisoRetornos } from './retornos-aviso.js';
import { criarSdr } from './sdr.js';
import { criarSuporte } from './suporte.js';
import { comTrava, textoDoErro } from './ui.js';

const FUSO = 'America/Sao_Paulo';
const fmt = (opcoes) => new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, ...opcoes });
const fDia = fmt({ weekday: 'short', day: '2-digit', month: 'short' });
const fHora = fmt({ hour: '2-digit', minute: '2-digit' });
const fCriado = fmt({ day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
let filtro = 'proximos';
let emailPedido = '';
let reenvioTimer = null;

function mostrar(tela) {
  if (tela !== 'painel') {
    pararAreas();
    rastro.parar();
  }
  $$('[data-tela]').forEach((s) => (s.hidden = s.dataset.tela !== tela));
  document.body.classList.toggle('no-painel', tela === 'painel'); // o painel usa a largura toda (barra lateral + conteúdo)
  $('[data-usuario]').hidden = tela !== 'painel';
  const foco = { email: 'input[name=email]', codigo: 'input[name=codigo]' }[tela];
  if (foco) $(foco)?.focus();
}

/* ───────── login ───────── */
function contagemReenvio() {
  const b = $('[data-reenviar]');
  let s = 30;
  clearInterval(reenvioTimer);
  b.disabled = true;
  const atualiza = () => (b.textContent = s > 0 ? `Reenviar código (${s}s)` : 'Reenviar código');
  atualiza();
  reenvioTimer = setInterval(() => {
    s -= 1;
    atualiza();
    if (s <= 0) {
      clearInterval(reenvioTimer);
      b.disabled = false;
    }
  }, 1000);
}

async function pedirCodigo(email) {
  await chamar('/admin/codigo', { metodo: 'POST', corpo: { email } });
  emailPedido = email;
  $('[data-sub-codigo]').textContent = `Se ${email} for o e-mail do administrador, o código chega em instantes e vale por 10 minutos.`;
  $('input[name=codigo]').value = '';
  $('[data-erro-codigo]').textContent = '';
  mostrar('codigo');
  contagemReenvio();
}

$('[data-form-email]').addEventListener('submit', async (e) => {
  e.preventDefault();
  const erro = $('[data-erro-email]');
  const botao = $('button[type=submit]', e.target);
  const email = e.target.elements.email.value.trim().toLowerCase();
  erro.textContent = '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return (erro.textContent = 'Digite um e-mail válido.');
  botao.disabled = true;
  try {
    await pedirCodigo(email);
  } catch (err) {
    erro.textContent = err.message;
  } finally {
    botao.disabled = false;
  }
});

$('[data-form-codigo]').addEventListener('submit', async (e) => {
  e.preventDefault();
  const erro = $('[data-erro-codigo]');
  const botao = $('button[type=submit]', e.target);
  const codigo = e.target.elements.codigo.value.replace(/\D/g, '');
  erro.textContent = '';
  if (codigo.length !== 6) return (erro.textContent = 'O código tem 6 números.');
  botao.disabled = true;
  try {
    await chamar('/admin/entrar', { metodo: 'POST', corpo: { email: emailPedido, codigo } });
    await abrirPainel();
  } catch (err) {
    erro.textContent = err.message;
    e.target.elements.codigo.select();
  } finally {
    botao.disabled = false;
  }
});
$('input[name=codigo]').addEventListener('input', (e) => {
  e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6);
});
$('[data-reenviar]').addEventListener('click', async () => {
  try {
    await pedirCodigo(emailPedido);
  } catch (err) {
    $('[data-erro-codigo]').textContent = err.message;
  }
});
$('[data-trocar-email]').addEventListener('click', () => mostrar('email'));

/* ───────── painel ───────── */
const sessaoExpirou = (err) => {
  if (!(err instanceof ErroApi) || err.status !== 401) return false;
  mostrar('email');
  $('[data-erro-email]').textContent = 'Sua sessão expirou. Entre de novo.';
  return true;
};

const chaveDia = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(d); // AAAA-MM-DD no fuso de São Paulo
const fMes = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', month: 'long', year: 'numeric' });
const fDiaLongo = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
const urlDaSala = (sala) => `${location.origin}/reuniao/${sala}`;

const encaixe = criarEncaixe({
  hoje: () => chaveDia(new Date()),
  aoSessaoExpirar: (err) => sessaoExpirou(err),
  aoCriar: async (dia) => {
    await carregarTudo();
    diaSel = dia; // mostra o dia onde a reunião entrou
    mesVisto = { ano: Number(dia.slice(0, 4)), mes: Number(dia.slice(5, 7)) - 1 };
    pintarCalendario();
    pintarDia();
  },
});

const resultadoReuniao = criarResultadoReuniao({
  hoje: () => chaveDia(new Date()),
  aoSalvar: () => carregarTudo(),
  aoSessaoExpirar: (err) => sessaoExpirou(err),
});

let secao = 'overview';
let usuario = null; // { email, nome, papel, funcao, permissoes } vindo do servidor; o navegador só usa para esconder o que não é da pessoa (o servidor recusa de qualquer jeito)
const ligacao = criarLigacao({ aoSessaoExpirar: (err) => sessaoExpirou(err) }); // painel flutuante da ligação (Suporte, CRM e SDR); sobrevive à troca de aba
const discador = criarDiscador({ ligacao }); // lista de ligações automática (a partir do SDR ou do CRM)
const sdr = criarSdr({ aoSessaoExpirar: () => sessaoExpirou(new ErroApi(401, 'NAO_AUTENTICADO', '')), usuario: () => usuario, irPara: (...a) => trocarSecao(...a), ligacao, discador });
let areas = {}; // overview, apresentacao, crm, suporte, metas, kpi, sdria, equipe, atividade: criadas a cada login (dependem de quem entrou)
let faixaMetas = null; // faixa fixa com as metas da pessoa, visível em todas as áreas
let avisoRetornos = null; // aviso fixo "hora de ligar" (retornos do CRM), visível em todas as áreas para quem tem CRM
const rastro = criarRastro({ aoSessaoExpirar: () => sessaoExpirou(new ErroApi(401, 'NAO_AUTENTICADO', '')) }); // contador de atividade: só liga para quem não é o dono
let confirmadas = []; // próximas + passadas confirmadas (alimenta calendário, "dia" e "hoje")
let hojeChave = chaveDia(new Date());
let mesVisto = { ano: Number(hojeChave.slice(0, 4)), mes: Number(hojeChave.slice(5, 7)) - 1 };
let diaSel = hojeChave;

const expirou = (err) => sessaoExpirou(err);
const SECOES = Object.fromEntries(IDS_AREAS.map((id) => [id, ROTULO_SECAO[id]])); // na ordem do menu (a primeira liberada abre ao entrar)
const liberada = (id) => !!usuario && (id === 'metas' || id === 'sdria' || id === 'overview' ? true : id === 'atividade' ? usuario.papel === 'dono' : id === 'equipe' || id === 'kpi' ? podeGerirEquipe(usuario) : podeAcessar(usuario, id)); // Atividade: só o dono
const primeiraLiberada = () => Object.keys(SECOES).find(liberada) ?? 'overview';
const secaoDoHash = () => {
  const h = location.hash.slice(1);
  return Object.hasOwn(SECOES, h) && liberada(h) ? h : primeiraLiberada();
};

function pararAreas() {
  discador.encerrar(); // a lista para ANTES de derrubar a ligação (senão ela puxaria o próximo contato)
  ligacao.encerrar(); // sair, sessão vencida ou outra pessoa entrando: a ligação em andamento é derrubada
  for (const a of Object.values(areas)) a.fechar?.();
  faixaMetas?.parar();
  avisoRetornos?.parar();
}

function montarAreas() {
  pararAreas();
  for (const id of ['overview', 'apresentacao', 'crm', 'suporte', 'metas', 'kpi', 'sdria', 'equipe', 'atividade']) $(`[data-conteudo=${id}]`).replaceChildren(); // outra pessoa pode ter usado este navegador
  const base = { usuario, aoSessaoExpirar: expirou };
  faixaMetas = criarFaixaMetas({ ...base, raiz: $('[data-metas-faixa]'), irPara: (...a) => trocarSecao(...a), aoMudou: () => secao === 'metas' && areas.metas?.abrir() });
  avisoRetornos = criarAvisoRetornos({ ...base, ligacao, raiz: $('[data-aviso-retornos]'), irPara: (...a) => trocarSecao(...a) });
  areas = {
    overview: criarOverview({ aoSessaoExpirar: expirou, raiz: $('[data-conteudo=overview]'), usuario: () => usuario }),
    apresentacao: criarApresentacao({ aoSessaoExpirar: expirou, raiz: $('[data-conteudo=apresentacao]') }),
    crm: criarCrm({ ...base, ligacao, discador, raiz: $('[data-conteudo=crm]'), irPara: (...a) => trocarSecao(...a) }),
    suporte: criarSuporte({ ...base, ligacao, raiz: $('[data-conteudo=suporte]') }),
    metas: criarMetas({ ...base, raiz: $('[data-conteudo=metas]'), irPara: (...a) => trocarSecao(...a), aoMudou: () => faixaMetas?.atualizar() }),
    kpi: criarKpi({ aoSessaoExpirar: expirou, raiz: $('[data-conteudo=kpi]') }),
    sdria: criarSdrIa({ aoSessaoExpirar: expirou, raiz: $('[data-conteudo=sdria]'), usuario: () => usuario }),
    equipe: criarEquipe({ ...base, raiz: $('[data-conteudo=equipe]') }),
    atividade: criarAtividade({ aoSessaoExpirar: expirou, raiz: $('[data-conteudo=atividade]') }),
  };
}

async function abrirPainel() {
  usuario = await chamar('/admin/sessao');
  $('[data-email-admin]').textContent = usuario.nome && usuario.nome !== usuario.email ? `${usuario.nome} · ${usuario.email}` : usuario.email;
  atualizarMenu();
  $('[data-so-reunioes]').hidden = !liberada('reunioes');
  montarAreas();
  const medido = usuario.papel !== 'dono'; // quem é medido vê um aviso fixo em todas as áreas
  const aviso = $('[data-rastro-aviso]');
  aviso.textContent = medido ? AVISO_MONITORAMENTO : '';
  aviso.hidden = !medido;
  mostrar('painel');
  if (medido) rastro.iniciar();
  faixaMetas.iniciar();
  avisoRetornos.iniciar();
  trocarSecao(secaoDoHash());
  if (liberada('reunioes')) await carregarTudo();
}

function trocarSecao(nova, params = {}) {
  if (!Object.hasOwn(SECOES, nova) || !liberada(nova)) nova = primeiraLiberada();
  const mudou = nova !== secao;
  if (mudou) areas[secao]?.fechar?.();
  secao = nova;
  if (mudou) faixaMetas?.atualizar(); // o andamento pode ter mudado com o que a pessoa acabou de fazer
  $$('[data-secao]').forEach((b) => {
    if (b.dataset.secao === nova) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  ultimaDoGrupo.set(grupoDaSecao(nova), nova); // tocar no grupo (celular) volta para a última área dele que a pessoa estava usando
  pintarGrupos();
  $('[data-secao][aria-current=page]')?.scrollIntoView({ block: 'nearest', inline: 'center' }); // sub-abas roláveis no celular: mantém a área atual à vista
  $$('[data-conteudo]').forEach((c) => (c.hidden = c.dataset.conteudo !== nova));
  rastro.navegou(nova);
  document.body.classList.toggle('secao-chat', nova === 'sdria'); // a SDR IA é um chat de tela cheia (sem o título grande)
  document.body.classList.toggle('secao-larga', nova === 'overview' || nova === 'crm' || nova === 'suporte' || nova === 'kpi' || nova === 'sdria'); // o quadro do CRM e as conversas pedem mais largura
  $('[data-titulo-secao]').textContent = SECOES[nova];
  $('[data-atualizar]').hidden = nova !== 'reunioes';
  history.replaceState(null, '', nova === primeiraLiberada() ? location.pathname + location.search : `#${nova}`);
  if (nova === 'sdr') sdr.abrir();
  else areas[nova]?.abrir(params);
  window.scrollTo({ top: 0 });
}

async function carregarTudo() {
  hojeChave = chaveDia(new Date());
  await Promise.all([carregar(), carregarCalendario(), resultadoReuniao.carregarPaineis({ pendentes: $('[data-resultados-pendentes]'), vendas: $('[data-vendas-agendadas]') })]);
}

async function carregar() {
  const aviso = $('[data-aviso]');
  const lista = $('[data-lista]');
  aviso.textContent = 'Carregando…';
  try {
    const r = await chamar(`/admin/agendamentos?filtro=${filtro}`);
    lista.replaceChildren(...r.agendamentos.map((a) => cartao(a)));
    aviso.textContent = r.agendamentos.length ? '' : { proximos: 'Nenhuma conversa marcada pela frente.', passados: 'Nenhuma conversa passada.', cancelados: 'Nenhuma conversa cancelada.' }[filtro];
  } catch (err) {
    if (!sessaoExpirou(err)) aviso.textContent = err.message;
  }
}

async function carregarCalendario() {
  try {
    const [p, q] = await Promise.all([chamar('/admin/agendamentos?filtro=proximos'), chamar('/admin/agendamentos?filtro=passados')]);
    confirmadas = [...p.agendamentos, ...q.agendamentos].sort((a, b) => a.inicio.localeCompare(b.inicio));
    pintarCalendario();
    pintarDia();
    pintarHoje();
  } catch (err) {
    if (!sessaoExpirou(err)) $('[data-dia-aviso]').textContent = err.message;
  }
}

/* calendário do mês: cada dia mostra quantas reuniões tem; clicar mostra as do dia */
function pintarCalendario() {
  const { ano, mes } = mesVisto;
  $('[data-cal-titulo]').textContent = fMes.format(new Date(Date.UTC(ano, mes, 1)));
  const porDia = new Map();
  for (const a of confirmadas) {
    const k = chaveDia(new Date(a.inicio));
    porDia.set(k, (porDia.get(k) ?? 0) + 1);
  }
  const vazios = new Date(Date.UTC(ano, mes, 1)).getUTCDay();
  const total = new Date(Date.UTC(ano, mes + 1, 0)).getUTCDate();
  const celulas = Array.from({ length: vazios }, () => el('span', { className: 'adm-cal__vazio' }));
  for (let d = 1; d <= total; d++) {
    const chave = `${ano}-${dois(mes + 1)}-${dois(d)}`;
    const n = porDia.get(chave) ?? 0;
    const b = el('button', { type: 'button', className: `adm-cal__dia${chave === hojeChave ? ' hoje' : ''}${n ? ' tem' : ''}` });
    b.dataset.dia = chave;
    b.setAttribute('aria-pressed', String(chave === diaSel));
    b.setAttribute('aria-label', `${fDiaLongo.format(new Date(Date.UTC(ano, mes, d)))}${n ? `, ${n} ${n === 1 ? 'reunião' : 'reuniões'}` : ', sem reuniões'}`);
    b.append(el('span', { className: 'adm-cal__n', textContent: String(d) }));
    if (n) b.append(el('span', { className: 'adm-cal__qtd', textContent: String(n) }));
    celulas.push(b);
  }
  $('[data-cal-grade]').replaceChildren(...celulas);
}

const dois = (n) => String(n).padStart(2, '0');

function pintarDia() {
  const [a, m, d] = diaSel.split('-').map(Number);
  const rotulo = fDiaLongo.format(new Date(Date.UTC(a, m - 1, d)));
  $('[data-dia-titulo]').textContent = diaSel === hojeChave ? `Hoje · ${rotulo}` : rotulo;
  const doDia = confirmadas.filter((x) => chaveDia(new Date(x.inicio)) === diaSel);
  $('[data-dia-lista]').replaceChildren(...doDia.map((x) => cartao(x)));
  $('[data-dia-aviso]').textContent = doDia.length ? '' : 'Nenhuma reunião neste dia.';
}

function pintarHoje() {
  const hoje = confirmadas.filter((x) => chaveDia(new Date(x.inicio)) === hojeChave);
  $('[data-hoje-lista]').replaceChildren(
    ...hoje.map((a) =>
      el(
        'li',
        { className: 'adm-item adm-item--compacto' },
        el('p', { className: 'adm-quando' }, el('span', { textContent: fHora.format(new Date(a.inicio)) }), ` · ${a.nome}`, el('small', { className: 'adm-pequeno', textContent: ` ${a.empresa}` })),
        botoesDaSala(a),
      ),
    ),
  );
  $('[data-hoje-aviso]').textContent = hoje.length ? '' : 'Nenhuma reunião agendada para hoje.';
}

$('[data-cal-grade]').addEventListener('click', (e) => {
  const b = e.target.closest('[data-dia]');
  if (!b) return;
  diaSel = b.dataset.dia;
  $$('[data-dia]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  pintarDia();
});
const irMes = (delta) => {
  const d = new Date(Date.UTC(mesVisto.ano, mesVisto.mes + delta, 1));
  mesVisto = { ano: d.getUTCFullYear(), mes: d.getUTCMonth() };
  pintarCalendario();
};
$('[data-cal-ant]').addEventListener('click', () => irMes(-1));
$('[data-cal-prox]').addEventListener('click', () => irMes(1));
$('[data-cal-hoje]').addEventListener('click', () => {
  hojeChave = chaveDia(new Date());
  mesVisto = { ano: Number(hojeChave.slice(0, 4)), mes: Number(hojeChave.slice(5, 7)) - 1 };
  diaSel = hojeChave;
  pintarCalendario();
  pintarDia();
});

function botoesDaSala(a) {
  const copia = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Copiar link' });
  copia.addEventListener('click', () => copiar(urlDaSala(a.sala), copia, 'Link copiado!'));
  const nome = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Nome na sala', title: 'Corrigir o nome com que o cliente aparece na reunião' });
  nome.addEventListener('click', () => editarNomeNaSala(a));
  return el('div', { className: 'adm-sala' }, el('a', { className: 'adm-btn adm-btn--laranja adm-btn--mini', href: `/reuniao/${encodeURIComponent(a.sala)}`, target: '_blank', rel: 'noopener', textContent: 'Entrar na sala' }), copia, nome);
}

/** O cliente é chamado pelo nome do cadastro na abertura da reunião; aqui a equipe corrige se veio errado (ex.: só o primeiro nome). */
function editarNomeNaSala(a) {
  const d = el('dialog', { className: 'adm-dialogo' });
  d.setAttribute('aria-labelledby', 'nome-sala-titulo');
  const campo = el('input', { name: 'nome', type: 'text', value: a.nome, minLength: 3, maxLength: 40, required: true, autocomplete: 'off' });
  const erro = el('p', { className: 'adm-erro', role: 'alert' });
  const salvar = el('button', { className: 'adm-btn adm-btn--laranja', type: 'submit', textContent: 'Salvar' });
  const fechar = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Fechar' });
  fechar.addEventListener('click', () => d.close());
  const form = el(
    'form',
    { className: 'adm-form-grade' },
    el('h2', { id: 'nome-sala-titulo', textContent: 'Nome na sala' }),
    el('p', { className: 'adm-sub', textContent: 'É assim que o cliente é chamado na abertura da reunião ("Bem-vindo(a), …") e aparece para os outros na sala.' }),
    el('label', { className: 'adm-campo' }, el('span', { textContent: 'Nome (3 a 40 letras)' }), campo),
    erro,
    el('div', { className: 'adm-dialogo__acoes' }, fechar, salvar),
  );
  form.noValidate = true;
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    erro.textContent = '';
    comTrava(salvar, async () => {
      try {
        await chamar(`/admin/agendamentos/${encodeURIComponent(a.id)}`, { metodo: 'PATCH', corpo: { nome: campo.value } });
        d.close();
        await carregarTudo();
      } catch (err) {
        if (!sessaoExpirou(err)) erro.textContent = textoDoErro(err);
      }
    });
  });
  d.append(form);
  document.body.append(d);
  d.addEventListener('close', () => d.remove());
  d.showModal();
  campo.select();
}

const ROTULO_LEMBRETE = { '3h': '3 h', '1h': '1 h', '20min': '20 min' };
const CANAL_LEMBRETE = { email: 'e-mail', whatsapp: 'WhatsApp' };
const SITUACAO_LEMBRETE = { enviado: '✓', enviando: '…', falhou: 'não saiu', ignorado: 'número sem WhatsApp' };

/** O que o cliente já recebeu de lembrete (3 h, 1 h e 20 min antes), ou o que vai receber. */
function linhaLembretes(a) {
  const lista = a.lembretes ?? [];
  const futura = new Date(a.inicio) > new Date();
  if (!lista.length) return futura ? 'Lembretes automáticos ao cliente: 3 h, 1 h e 20 min antes (e-mail e WhatsApp).' : 'Nenhum lembrete foi enviado.';
  const partes = Object.keys(ROTULO_LEMBRETE)
    .map((tipo) => {
      const itens = lista.filter((l) => l.tipo === tipo).sort((x, y) => x.canal.localeCompare(y.canal)).map((l) => `${CANAL_LEMBRETE[l.canal] ?? l.canal} ${SITUACAO_LEMBRETE[l.estado] ?? l.estado}`);
      return itens.length ? `${ROTULO_LEMBRETE[tipo]}: ${itens.join(', ')}` : null;
    })
    .filter(Boolean);
  return `Lembretes ao cliente · ${partes.join(' · ')}`;
}

function cartao(a) {
  const dia = fDia.format(new Date(a.inicio)).replace('.', '');
  const encaixada = a.origem === 'encaixe'; // incluída pelo painel: sem o questionário do site
  const chips = [a.equipe && `Equipe: ${rotuloDe(EQUIPES, a.equipe)}`, a.faturamento && `Faturamento: ${rotuloDe(FATURAMENTOS, a.faturamento)}`].filter(Boolean);
  const insta = !a.instagram ? null : a.instagram === 'N/A' ? el('span', { className: 'adm-chip', textContent: 'Sem Instagram' }) : el('a', { className: 'adm-chip', href: `https://www.instagram.com/${encodeURIComponent(a.instagram)}/`, target: '_blank', rel: 'noopener noreferrer', textContent: `@${a.instagram}` });
  const contatos = el('div', { className: 'adm-contatos' }, semEmailReal(a.email) ? el('span', { className: 'adm-pequeno', textContent: 'Sem e-mail (combinado pelo WhatsApp)' }) : el('a', { href: `mailto:${a.email}`, textContent: a.email }));
  if (a.whatsapp) contatos.append(el('a', { href: `https://wa.me/${a.whatsapp.replace(/\D/g, '')}`, target: '_blank', rel: 'noopener noreferrer', textContent: `WhatsApp ${a.whatsapp.replace(/^55(\d{2})(\d{4,5})(\d{4})$/, '($1) $2-$3')}` }));

  const topo = el('div', { className: 'adm-item__topo' }, el('p', { className: 'adm-quando' }, `${dia} · `, el('span', { textContent: fHora.format(new Date(a.inicio)) })));
  if (encaixada) topo.append(el('span', { className: 'adm-selo adm-selo--encaixe', textContent: 'Encaixe' }));
  if (a.status === 'cancelado') topo.append(el('span', { className: 'adm-selo adm-selo--cancelado', textContent: 'Cancelada' }));
  else if (!a.email_enviado) topo.append(el('span', { className: 'adm-selo', textContent: 'E-mail não enviado', title: 'A confirmação não saiu. Fale com o cliente pelo WhatsApp ou e-mail.' }));

  const rodape = el('div', { className: 'adm-item__rodape' }, el('span', { className: 'adm-pequeno', textContent: `${encaixada ? 'Encaixada' : 'Agendado'} em ${fCriado.format(new Date(a.criado_em))}${a.interesse ? ` · veio de "${a.interesse}"` : ''}` }));
  if (a.status === 'confirmado' && new Date(a.inicio) > new Date()) {
    const remarcar = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Remarcar', title: 'Trocar o dia e o horário desta reunião' });
    remarcar.addEventListener('click', () => encaixe.abrir(null, { remarcar: a }));
    const b = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Cancelar conversa' });
    b.addEventListener('click', () => confirmarCancelamento(a, `${dia}, ${fHora.format(new Date(a.inicio))} com ${a.nome} (${a.empresa})`));
    rodape.append(el('div', { className: 'adm-item__acoes' }, remarcar, b));
  }

  return el(
    'li',
    { className: 'adm-item' },
    topo,
    el('p', { className: 'adm-quem' }, a.nome, el('span', { textContent: ` · ${a.empresa}` })),
    ...(insta || chips.length ? [el('div', { className: 'adm-meta' }, ...(insta ? [insta] : []), ...chips.map((c) => el('span', { className: 'adm-chip', textContent: c })))] : []),
    contatos,
    ...(a.status === 'confirmado' ? [el('p', { className: 'adm-pequeno adm-lembretes', textContent: linhaLembretes(a) })] : []),
    ...(a.dor ? [el('details', {}, el('summary', { textContent: encaixada ? 'Observação' : 'Maior dor' }), el('p', { textContent: a.dor }))] : []),
    ...[resultadoReuniao.blocoDoCartao(a)].filter(Boolean),
    ...(a.status === 'confirmado' ? [botoesDaSala(a)] : []),
    rodape,
  );
}

function confirmarCancelamento(a, descricao) {
  const d = $('[data-dialogo]');
  $('[data-dialogo-texto]').textContent = descricao;
  d.returnValue = '';
  d.showModal();
  d.addEventListener(
    'close',
    async () => {
      if (d.returnValue !== 'sim') return;
      try {
        const r = await chamar(`/admin/agendamentos/${encodeURIComponent(a.id)}/cancelar`, { metodo: 'POST' });
        await carregarTudo();
        if (!r.emailEnviado) $('[data-aviso]').textContent = 'Cancelada, mas o e-mail de aviso não saiu. Avise o cliente por conta própria.';
      } catch (err) {
        if (!sessaoExpirou(err)) $('[data-aviso]').textContent = err.message;
      }
    },
    { once: true },
  );
}

$$('[data-filtro]').forEach((b) =>
  b.addEventListener('click', () => {
    filtro = b.dataset.filtro;
    $$('[data-filtro]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    carregar();
  }),
);
$('[data-atualizar]').addEventListener('click', carregarTudo);
$('[data-encaixe-abrir]').addEventListener('click', () => encaixe.abrir());
$('[data-encaixe-dia]').addEventListener('click', () => encaixe.abrir(diaSel));
$$('[data-secao]').forEach((b) => b.addEventListener('click', () => trocarSecao(b.dataset.secao)));

/* ───────── menu em grupos (Agendamento · Clientes · Time) ───────── */
const celular = matchMedia('(max-width: 860px)');
const ultimaDoGrupo = new Map();
const ATRASO_FECHAR_MS = 180; // tira o mouse sem querer por um instante e o grupo não pisca fechando
/** Por grupo: o que o mantém aberto no computador (mouse em cima, foco do teclado ou "fixado" por um clique/toque). */
const abertura = new Map(GRUPOS_NAV.map((g) => [g.id, { mouse: false, foco: false, fixado: false, timer: null }]));
const estaAberto = (id) => {
  const a = abertura.get(id);
  return a.mouse || a.foco || a.fixado;
};

/** Mostra só o que a pessoa pode usar (o servidor recusa o resto de qualquer jeito) e esconde grupos que ficaram vazios. */
function atualizarMenu() {
  $$('[data-secao]').forEach((b) => (b.hidden = !liberada(b.dataset.secao)));
  let visiveis = AREAS_AVULSAS.filter(liberada).length; // o Overview também é uma coluna da barra de baixo no celular
  for (const g of GRUPOS_NAV) {
    const caixa = $(`[data-grupo=${g.id}]`);
    const algum = g.secoes.some(liberada);
    caixa.hidden = !algum;
    if (algum) visiveis += 1;
  }
  $('.adm-lateral').style.setProperty('--n-grupos', String(Math.max(visiveis, 1)));
  pintarGrupos();
}

/**
 * O grupo da área aberta fica marcado e mostra o nome da área ao lado ("Clientes · CRM"), porque as sub-abas começam fechadas.
 * `aria-expanded` e `inert` dizem a verdade: fechado no computador = os botões de dentro não recebem foco nem clique.
 * Celular: o grupo ativo mostra as sub-abas numa linha em cima da barra (sem animação de abrir/fechar).
 */
function pintarGrupos() {
  for (const g of GRUPOS_NAV) {
    const caixa = $(`[data-grupo=${g.id}]`);
    const ativo = g.secoes.includes(secao);
    const aberto = celular.matches ? ativo : estaAberto(g.id);
    caixa.toggleAttribute('data-ativo', ativo);
    caixa.classList.toggle('adm-grupo-nav--aberto', !celular.matches && aberto);
    $('[data-grupo-botao]', caixa).setAttribute('aria-expanded', String(aberto));
    $('.adm-grupo-nav__itens', caixa).inert = celular.matches ? !ativo : !aberto;
    $('.adm-grupo-nav__atual', caixa).textContent = ativo ? ROTULO_SECAO[secao] : '';
  }
}

for (const g of GRUPOS_NAV) {
  const caixa = $(`[data-grupo=${g.id}]`);
  const estado = abertura.get(g.id);
  caixa.addEventListener('pointerenter', (e) => {
    if (e.pointerType !== 'mouse' || celular.matches) return; // toque não tem "passar o mouse": ali vale o clique no nome do grupo
    clearTimeout(estado.timer);
    estado.mouse = true;
    pintarGrupos();
  });
  caixa.addEventListener('pointerleave', (e) => {
    if (e.pointerType !== 'mouse') return;
    clearTimeout(estado.timer);
    estado.timer = setTimeout(() => {
      estado.mouse = false;
      pintarGrupos();
    }, ATRASO_FECHAR_MS);
  });
  caixa.addEventListener('focusin', (e) => {
    estado.foco = e.target.matches(':focus-visible'); // só o foco do TECLADO mantém aberto: depois de um clique do mouse o botão fica focado, mas o grupo deve fechar ao tirar o mouse
    pintarGrupos();
  });
  caixa.addEventListener('focusout', (e) => {
    if (caixa.contains(e.relatedTarget)) return; // o foco só andou de um botão para outro do mesmo grupo
    estado.foco = false;
    pintarGrupos();
  });
  caixa.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !estaAberto(g.id)) return;
    estado.fixado = false;
    estado.mouse = false;
    estado.foco = false;
    $('[data-grupo-botao]', caixa).blur();
    pintarGrupos();
  });
}

$$('[data-grupo-botao]').forEach((b) =>
  b.addEventListener('click', () => {
    const grupo = GRUPOS_NAV.find((g) => g.id === b.dataset.grupoBotao);
    if (celular.matches) {
      // celular: o grupo é uma aba; abre a última área dele (ou a primeira liberada)
      const alvo = ultimaDoGrupo.get(grupo.id);
      trocarSecao(alvo && liberada(alvo) ? alvo : grupo.secoes.find(liberada));
      return;
    }
    const a = abertura.get(grupo.id);
    a.fixado = !a.fixado; // clique/toque (ou Enter): deixa aberto até clicar de novo (essencial em tela de toque, onde não há "passar o mouse")
    pintarGrupos();
  }),
);
celular.addEventListener('change', pintarGrupos);
addEventListener('hashchange', () => !$('[data-tela=painel]').hidden && trocarSecao(secaoDoHash()));

/* ───────── Meet: criar sala na hora ou entrar em uma existente ───────── */
$('[data-meet-criar]').addEventListener('click', async (e) => {
  const botao = e.currentTarget;
  const erro = $('[data-meet-erro-criar]');
  erro.textContent = '';
  botao.disabled = true;
  try {
    const r = await chamar('/admin/salas', { metodo: 'POST' });
    const local = urlDaSala(r.link.split('/reuniao/')[1]); // usa o endereço em que o painel está aberto
    $('[data-meet-link]').value = local;
    $('[data-meet-entrar-nova]').href = new URL(local).pathname;
    $('[data-meet-criada]').hidden = false;
    botao.textContent = 'Criar outra sala';
    $('[data-meet-entrar-nova]').focus();
  } catch (err) {
    if (!sessaoExpirou(err)) erro.textContent = err.message;
  } finally {
    botao.disabled = false;
  }
});
$('[data-copiar-nova]').addEventListener('click', (e) => copiar($('[data-meet-link]').value, e.currentTarget, 'Link copiado!'));
$('[data-meet-link]').addEventListener('focus', (e) => e.target.select());

$('[data-meet-form]').addEventListener('submit', (e) => {
  e.preventDefault();
  const erro = $('[data-meet-erro]');
  let valor = e.target.elements.codigo.value.trim();
  try {
    valor = decodeURIComponent(new URL(valor).pathname.split('/').filter(Boolean).pop() ?? '');
  } catch {
    /* não é um link: pode ser o código puro */
  }
  if (!/^[A-Za-z0-9_-]{32,64}$/.test(valor)) return (erro.textContent = 'Não reconhecemos esse link ou código. Cole o link completo da sala.');
  erro.textContent = '';
  window.open(`/reuniao/${encodeURIComponent(valor)}`, '_blank', 'noopener');
});

$('[data-sair]').addEventListener('click', async () => {
  try {
    await rastro.parar(); // manda os últimos cliques antes de encerrar a sessão
    await chamar('/admin/sair', { metodo: 'POST' });
  } finally {
    mostrar('email');
  }
});

/* a barra lateral é fixa logo abaixo do topo: mede a altura real do topo (muda com o botão "Sair") */
const topo = $('.adm-topo');
const medirTopo = () => document.documentElement.style.setProperty('--topo-h', `${topo.offsetHeight}px`);
new ResizeObserver(medirTopo).observe(topo);
medirTopo();

criarPwa(); // app instalável (ícone, "Instalar app", aviso de versão nova)

/* ───────── início: já existe sessão? ───────── */
abrirPainel().catch((e) => {
  if (!(e instanceof ErroApi && e.status === 401)) console.error('painel: não consegui abrir', e); // sem sessão é o caso normal (mostra o login); qualquer outro erro fica visível no console
  mostrar('email');
});
