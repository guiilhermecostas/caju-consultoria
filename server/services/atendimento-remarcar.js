// Atendimento automático de REMARCAÇÃO no WhatsApp (aba Suporte): quem responde ao lembrete da reunião pedindo para remarcar
// é atendido aqui. A conversa é guiada por regras fixas (nada de IA e nada de texto do cliente "executado"): o cliente diz o dia
// e o horário, a gente confere a agenda (grade de 30 min, nunca sobrepõe outra reunião), oferece um horário antes e outro depois
// quando o escolhido está ocupado e só remarca depois de uma resposta clara. O servidor decide tudo; o cliente só vê texto.
//
// Garantias:
//  · só atende número que tem reunião CONFIRMADA e futura (o número vem do WhatsApp, não do texto da mensagem);
//  · espera de 3 a 5 s antes de cada resposta (e mostra "digitando…"); mensagens que chegam nessa espera viram UMA resposta só;
//  · mensagem repetida (mesmo id) nunca é tratada duas vezes; uma conversa nunca é processada em paralelo;
//  · se uma pessoa da equipe respondeu há pouco, o automático se cala; pediu atendente, quis cancelar, perguntou se é robô
//    ou não foi entendido duas vezes: passa para uma pessoa (resposta honesta + e-mail à equipe) e para por 12 h;
//  · teto de respostas por hora, de remarcações por reunião e de idade da mensagem (nada de responder o que ficou velho).
import { REMARCAR } from '../../shared/opcoes.js';
import { partesSP, rotuloQuando } from '../../shared/retornos.js';
import { chaveZap } from '../../shared/zap.js';
import { ErroHttp } from '../lib/erros.js';
import { escolherOpcao, lerQuando, normalizar, parteAfirmativa, querCancelar, querHumano, querRemarcar, simOuNao } from '../lib/conversa-remarcar.js';
import { hojeSP, somarDias } from '../lib/tempo.js';
import { emailAvisoAtendimento } from '../mailer/modelos.js';

export const ESPERA_MIN_MS = 3_000; // a resposta nunca sai antes disto…
export const ESPERA_MAX_MS = 5_000; // …nem depois disto (contado a partir da primeira mensagem do lote)
const ESTADO_VALE_MS = 30 * 60_000; // conversa parada por mais que isso recomeça do zero
const HUMANO_RESPONDEU_MS = 15 * 60_000; // alguém da equipe escreveu há menos que isso: o automático se cala
const SILENCIO_MS = 12 * 3_600_000; // depois de passar para uma pessoa, o automático não volta por 12 h
const IDADE_MAX_MSG_MS = 120_000; // mensagem mais velha que isso (ex.: chegou na reconexão) não é respondida
const RESPOSTAS_POR_HORA = 15;
const MAX_VISTAS = 2000;
const MAX_TEXTO_LOTE = 600;

const DIAS_SEMANA = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
const minutos = (hora) => Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3));

/** '15:00' → '15h' · '15:30' → '15h30' · '09:00' → '9h'. */
export const horaFalada = (hora) => {
  const h = Number(hora.slice(0, 2));
  const m = hora.slice(3);
  return m === '00' ? `${h}h` : `${h}h${m}`;
};

/** 'AAAA-MM-DD' → "hoje", "amanhã" ou "segunda-feira (14/12)". */
export function diaFalado(data, hoje) {
  if (data === hoje) return 'hoje';
  if (data === somarDias(hoje, 1)) return 'amanhã';
  const [a, m, d] = data.split('-').map(Number);
  return `${DIAS_SEMANA[new Date(Date.UTC(a, m - 1, d)).getUTCDay()]} (${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')})`;
}
const quandoFalado = (data, hora, hoje) => `${diaFalado(data, hoje)} às ${horaFalada(hora)}`;

/** Primeiro nome só com letras (o nome vem do cadastro do cliente: nada além de letras entra na mensagem). */
export function primeiroNomeSeguro(nome) {
  const p = String(nome ?? '').trim().split(/\s+/)[0] ?? '';
  const limpo = p.replace(/[^\p{L}'’-]/gu, '').slice(0, 24);
  return limpo ? limpo[0].toUpperCase() + limpo.slice(1) : '';
}

export function criarAtendimentoRemarcar({ whatsapp, agenda, repo, crm = null, mailer, config, relogio = () => new Date(), log = console, agendar = (fn, ms) => setTimeout(fn, ms).unref?.() ?? 0, sortear = Math.random }) {
  const ativo = config.whatsapp.remarcarAuto !== false;
  const estados = new Map(); // chatId → { fase, agId, data, hora, opcoes, erros, em }
  const lotes = new Map(); // chatId → { textos[], numero }
  const filas = new Map(); // chatId → promessa (uma conversa nunca é processada em paralelo)
  const vistas = new Set(); // ids de mensagens já tratadas
  const silencio = new Map(); // chatId → instante (ms) até quando fica calado
  const respostas = new Map(); // chatId → instantes das respostas da última hora
  const remarcacoes = new Map(); // id da reunião → instantes das remarcações das últimas 24 h

  const agora = () => relogio().getTime();
  const variante = (lista) => lista[Math.min(lista.length - 1, Math.floor(sortear() * lista.length))];

  // ───────── passar para uma pessoa ─────────
  async function passarParaPessoa(chatId, ag, motivo, nomeCrm) {
    silencio.set(chatId, agora() + SILENCIO_MS);
    estados.delete(chatId);
    try {
      await mailer.enviar({ para: config.adminEmail, ...emailAvisoAtendimento(ag, motivo), chaveIdempotencia: `atendimento-${chatId}-${Math.floor(agora() / 3_600_000)}` });
    } catch (erro) {
      log.error('[atendimento] não consegui avisar a equipe por e-mail:', erro.message);
    }
    await anotarNoCrm(ag, `${nomeCrm}: ${motivo}`);
  }

  async function anotarNoCrm(ag, texto) {
    if (!crm || !ag?.whatsapp) return;
    try {
      const lead = await crm.leadPorTelefone(ag.whatsapp);
      if (lead) await crm.anotarPara(lead.id, 'Atendimento automático (WhatsApp)', texto);
    } catch (erro) {
      log.error('[atendimento] não consegui anotar no CRM:', erro.message);
    }
  }

  // ───────── oferecer horários ─────────
  /** Até 2 horários livres do dia perto de `hora`: um antes e um depois; se só há de um lado, os dois mais próximos desse lado. */
  function vizinhos(livres, hora) {
    const alvo = minutos(hora);
    const antes = livres.filter((h) => minutos(h) < alvo).reverse(); // do mais perto para o mais longe
    const depois = livres.filter((h) => minutos(h) > alvo);
    let escolhidos;
    if (antes.length && depois.length) escolhidos = [antes[0], depois[0]];
    else escolhidos = [...(antes.length ? antes : depois)].slice(0, 2);
    return escolhidos.sort((a, b) => minutos(a) - minutos(b));
  }

  const frasesOpcoes = (data, horas, hoje) => {
    const dia = diaFalado(data, hoje);
    if (horas.length === 1) return `Consigo ${dia} às ${horaFalada(horas[0])}. Pode ser?`;
    return `Consigo ${dia} às ${horaFalada(horas[0])} ou às ${horaFalada(horas[1])}. Qual dos dois fica melhor para você?`;
  };

  /** Resposta para "dia + hora": confirma, oferece antes/depois ou pede outro dia. Devolve { resposta, estado }. */
  async function avaliar(ag, e, data, hora, { corrida = false } = {}) {
    const hoje = hojeSP(relogio());
    const atual = partesSP(ag.inicio);
    if (atual.data === data && atual.hora === hora) {
      return { resposta: 'Esse já é o horário que está marcado 🙂 Se quiser mudar, me diz outro dia ou horário.', estado: { ...e, fase: 'quando', data: null, hora: null } };
    }
    const motivo = agenda.motivoHorarioInvalido(data, hora, relogio());
    const livres = await agenda.horariosLivresParaRemarcar(ag, data);

    if (!motivo && livres.includes(hora)) {
      return { resposta: variante([`Tenho sim! ${quandoFalado(data, hora, hoje)}. Posso confirmar para você?`, `Esse horário está livre: ${quandoFalado(data, hora, hoje)}. Posso confirmar?`]), estado: { ...e, fase: 'confirma', data, hora, opcoes: null, erros: 0 } };
    }
    if (motivo === `Escolha um dia de hoje até ${REMARCAR.diasAFrente} dias à frente.`) {
      return { resposta: `Consigo remarcar para qualquer dia dos próximos ${REMARCAR.diasAFrente} dias. Qual dia fica melhor para você?`, estado: { ...e, fase: 'quando', data: null, hora: null } };
    }
    if (!livres.length) {
      return { resposta: variante([`Poxa, ${diaFalado(data, hoje)} já está sem horário livre por aqui. Pode ser em outro dia?`, `${diaFalado(data, hoje)} está lotado, infelizmente. Qual outro dia fica bom para você?`]), estado: { ...e, fase: 'quando', data: null, hora: null } };
    }
    const horas = vizinhos(livres, hora);
    const oferta = frasesOpcoes(data, horas, hoje);
    const baixa = (txt) => txt[0].toLowerCase() + txt.slice(1);
    let resposta;
    if (corrida) resposta = `Putz, acabaram de ocupar esse horário. ${oferta}`;
    else if (motivo?.startsWith('Os horários vão')) resposta = `A gente trabalha das 9h às 18h, em horários de meia em meia hora. ${oferta}`;
    else if (motivo?.includes('em cima da hora')) resposta = `Esse horário está muito em cima da hora para eu conseguir ajustar. Mas ${baixa(oferta)}`;
    else resposta = `${variante(['Esse horário já está ocupado por aqui 😕 Mas ', 'Esse horário eu não consigo, já tem outra conversa marcada. Mas '])}${baixa(oferta)}`;
    return { resposta, estado: { ...e, fase: 'escolha', data, hora: null, opcoes: horas.map((h) => ({ data, hora: h })), erros: 0 } };
  }

  /** Cliente deu só o dia e o período ("amanhã de manhã"): oferece os dois primeiros horários livres dali. */
  async function ofertaPorPeriodo(ag, e, data, periodo) {
    const hoje = hojeSP(relogio());
    const livres = (await agenda.horariosLivresParaRemarcar(ag, data)).filter((h) => {
      const m = minutos(h);
      return periodo === 'manha' ? m < 12 * 60 : periodo === 'tarde' ? m >= 12 * 60 && m < 18 * 60 : false;
    });
    if (!livres.length) return { resposta: `${periodo === 'noite' ? 'À noite a gente não atende, só das 9h às 18h.' : `${diaFalado(data, hoje)} nesse período está sem horário livre.`} Qual outro horário ou dia fica bom para você?`, estado: { ...e, fase: 'quando', data, hora: null } };
    const horas = livres.length > 1 ? [livres[0], livres[Math.min(livres.length - 1, Math.floor(livres.length / 2))]] : livres;
    const unicas = [...new Set(horas)];
    return { resposta: frasesOpcoes(data, unicas, hoje), estado: { ...e, fase: 'escolha', data, hora: null, opcoes: unicas.map((h) => ({ data, hora: h })), erros: 0 } };
  }

  // ───────── remarcar de verdade ─────────
  async function efetivar(chatId, ag, e, { data, hora }) {
    const hoje = hojeSP(relogio());
    const nome = primeiroNomeSeguro(ag.nome);
    const recentes = (remarcacoes.get(ag.id) ?? []).filter((t) => t > agora() - 24 * 3_600_000);
    if (recentes.length >= REMARCAR.maxPorDia) {
      await passarParaPessoa(chatId, ag, 'O cliente já remarcou várias vezes hoje pelo atendimento automático e pediu de novo.', 'Passou para a equipe');
      return { resposta: 'Já fizemos algumas mudanças nessa reunião hoje, então vou pedir para alguém da equipe te ajudar com esta, tudo bem?', estado: null, fim: true };
    }
    let r;
    try {
      r = await agenda.remarcar(ag.id, { data, hora });
    } catch (erro) {
      if (erro instanceof ErroHttp && erro.codigo === 'HORARIO_INDISPONIVEL') return { ...(await avaliar(ag, { ...e, fase: 'quando' }, data, hora, { corrida: true })) };
      if (erro instanceof ErroHttp && (erro.codigo === 'REUNIAO_CANCELADA' || erro.codigo === 'REUNIAO_JA_COMECOU' || erro.codigo === 'NAO_ENCONTRADO')) {
        await passarParaPessoa(chatId, ag, `Tentativa de remarcar falhou: ${erro.message}`, 'Passou para a equipe');
        return { resposta: 'Vou pedir para alguém da equipe confirmar essa reunião com você por aqui, tudo bem? Já já te respondem.', estado: null, fim: true };
      }
      if (erro instanceof ErroHttp && erro.status === 422) return { resposta: `${erro.mensagem} Qual outro dia e horário ficam bons para você?`, estado: { ...e, fase: 'quando', data: null, hora: null, opcoes: null } };
      throw erro;
    }
    remarcacoes.set(ag.id, [...recentes, agora()]);
    const iso = r.agendamento.inicio;
    await anotarNoCrm(ag, `Cliente remarcou a reunião pelo WhatsApp: de ${rotuloQuando(ag.inicio, relogio().toISOString())} para ${rotuloQuando(iso, relogio().toISOString())}.`);
    const resposta = variante([
      `Pronto${nome ? `, ${nome}` : ''}! Remarquei para ${quandoFalado(data, hora, hoje)} ✅ Já te mando um e-mail com a confirmação. O link da sala é o mesmo de antes.`,
      `Fechado${nome ? `, ${nome}` : ''}! Ficou ${quandoFalado(data, hora, hoje)} ✅ Você vai receber a confirmação por e-mail também, e o link da sala continua o mesmo.`,
    ]);
    return { resposta, estado: null, fim: true };
  }

  // ───────── o que responder ─────────
  async function decidir(chatId, ag, estadoAtual, texto) {
    const hoje = hojeSP(relogio());
    const nome = primeiroNomeSeguro(ag.nome);
    const norm = normalizar(texto);

    if (querHumano(texto)) {
      await passarParaPessoa(chatId, ag, 'O cliente pediu para falar com uma pessoa (ou perguntou se é um robô).', 'Passou para a equipe');
      return { resposta: 'Esse atendimento inicial é automático, mas já chamei alguém da equipe para continuar com você por aqui 🙂 Já já te respondem.', estado: null, fim: true };
    }
    if (querCancelar(texto) && !/\b(remarc\w*|reagend\w*)\b/.test(norm)) {
      await passarParaPessoa(chatId, ag, 'O cliente falou em cancelar ou desistir da reunião.', 'Passou para a equipe');
      return { resposta: `Entendi${nome ? `, ${nome}` : ''}. Vou avisar a equipe agora para falar com você sobre isso, tudo bem?`, estado: null, fim: true };
    }

    const novo = !estadoAtual;
    let e = estadoAtual ?? { fase: 'quando', agId: ag.id, erros: 0 };

    if (e.fase === 'confirma') {
      const r = simOuNao(texto);
      if (r === 'sim') return efetivar(chatId, ag, e, { data: e.data, hora: e.hora });
      if (r === 'nao') return { resposta: variante(['Sem problema! Qual dia e horário ficam melhores para você?', 'Tranquilo! Me diz o dia e o horário que preferir.']), estado: { ...e, fase: 'quando', data: null, hora: null, erros: 0 } };
      e = { ...e, fase: 'quando', hora: null }; // disse outra coisa (ex.: "melhor às 16h"): lê como um novo pedido, mantendo só o dia já combinado
    } else if (e.fase === 'escolha') {
      const i = escolherOpcao(texto, e.opcoes, hoje);
      if (i >= 0) return efetivar(chatId, ag, e, e.opcoes[i]);
      if (simOuNao(texto) === 'nao') return { resposta: 'Sem problema! Qual outro dia e horário ficam melhores para você?', estado: { ...e, fase: 'quando', data: null, hora: null, opcoes: null, erros: 0 } };
      e = { ...e, fase: 'quando', hora: null, opcoes: null }; // mantém o dia oferecido: "melhor às 9h30" vale para ele
    }

    const q = lerQuando(parteAfirmativa(texto), hoje, { esperaHora: !!e.data && !novo });
    if (q.invalida) return { resposta: 'Hmm, essa data não existe 🤔 Pode me dizer de novo o dia?', estado: { ...e, erros: e.erros } };
    const data = q.data ?? e.data ?? null;
    const hora = q.hora ?? e.hora ?? null;

    if (data && hora) return avaliar(ag, e, data, hora);
    if (data && q.periodo) return ofertaPorPeriodo(ag, e, data, q.periodo);
    if (data) return { resposta: variante([`Beleza, ${diaFalado(data, hoje)}! E que horas fica melhor para você? A gente atende das 9h às 18h.`, `Combinado, ${diaFalado(data, hoje)}. Qual horário você prefere? Atendemos das 9h às 18h.`]), estado: { ...e, fase: 'quando', data, hora: null, erros: 0 } };
    if (hora) return { resposta: `Certo, às ${horaFalada(hora)}! Para qual dia seria?`, estado: { ...e, fase: 'quando', data: null, hora, erros: 0 } };
    if (q.periodo) return { resposta: `Certo, ${q.periodo === 'manha' ? 'de manhã' : q.periodo === 'tarde' ? 'à tarde' : 'à noite'}! Para qual dia seria?`, estado: { ...e, fase: 'quando', erros: 0 } };

    if (novo) {
      const atual = partesSP(ag.inicio);
      const quando = quandoFalado(atual.data, atual.hora, hoje);
      return {
        resposta: variante([
          `Oi${nome ? `, ${nome}` : ''}! Tudo bem? Sem problema, a gente remarca sim 😊 A nossa conversa está marcada para ${quando}. Qual dia e horário ficam melhores para você?`,
          `Olá${nome ? `, ${nome}` : ''}! Claro, vamos encontrar um horário que funcione para você 🙂 Sua conversa está marcada para ${quando}. Qual o melhor dia e horário?`,
        ]),
        estado: { ...e, fase: 'quando', erros: 0 },
      };
    }
    // não entendi
    if (e.erros >= 1) {
      await passarParaPessoa(chatId, ag, 'O atendimento automático não entendeu o que o cliente quis dizer ao remarcar.', 'Passou para a equipe');
      return { resposta: 'Desculpa, não consegui entender direitinho 😅 Vou pedir para alguém da equipe te responder por aqui, tudo bem?', estado: null, fim: true };
    }
    return { resposta: 'Desculpa, não entendi direito 😅 Me diz o dia e o horário que ficam melhores (por exemplo: "quinta às 15h").', estado: { ...e, erros: e.erros + 1 } };
  }

  // ───────── uma rodada completa (já na fila da conversa) ─────────
  async function atender(chatId, numero, texto) {
    const t = agora();
    if ((silencio.get(chatId) ?? 0) > t) return;
    let conv;
    try {
      conv = whatsapp.conversa(chatId);
    } catch {
      return; // a conversa sumiu
    }
    // uma pessoa da equipe respondeu há pouco: ela assume e o automático para (e esquece o que estava fazendo)
    if (conv.mensagens.some((m) => m.deMim && !m.auto && m.em > t - HUMANO_RESPONDEU_MS)) {
      estados.delete(chatId);
      return;
    }
    const recentes = (respostas.get(chatId) ?? []).filter((x) => x > t - 3_600_000);
    if (recentes.length >= RESPOSTAS_POR_HORA) return;

    const chave = chaveZap(numero);
    const proximas = (await repo.listarAgendamentos({ filtro: 'proximos', agora: relogio(), limite: 500 })).filter((a) => chave && chaveZap(a.whatsapp) === chave);
    if (!proximas.length) {
      estados.delete(chatId);
      return; // sem reunião futura: não é com o automático
    }
    let estado = estados.get(chatId) ?? null;
    if (estado && t - estado.em > ESTADO_VALE_MS) estado = null; // parada por muito tempo: recomeça do zero
    let ag = estado ? proximas.find((a) => a.id === estado.agId) : null;
    if (estado && !ag) estado = null; // a reunião da conversa mudou/sumiu
    if (!estado) {
      estados.delete(chatId);
      if (!querHumano(texto) && !querCancelar(texto) && !querRemarcar(texto)) return; // conversa velha: só reabre se pedir de novo
      ag = proximas[0];
    }

    const decisao = await decidir(chatId, ag, estado, texto);
    await whatsapp.responder(chatId, decisao.resposta);
    respostas.set(chatId, [...recentes, t]);
    if (decisao.estado) estados.set(chatId, { ...decisao.estado, em: agora() });
    else estados.delete(chatId);
  }

  function processarLote(chatId) {
    const lote = lotes.get(chatId);
    lotes.delete(chatId);
    if (!lote) return;
    const texto = lote.textos.join(' ').slice(0, MAX_TEXTO_LOTE);
    const anterior = filas.get(chatId) ?? Promise.resolve();
    const fila = anterior
      .then(() => atender(chatId, lote.numero, texto))
      .catch((erro) => log.error(`[atendimento] falha ao atender ${chatId}:`, erro.message))
      .finally(() => {
        if (filas.get(chatId) === fila) filas.delete(chatId);
      });
    filas.set(chatId, fila);
    return fila;
  }

  /** Chamado a cada mensagem NOVA de texto recebida (o WhatsApp avisa por `aoReceber`). Não responde na hora: agenda a resposta. */
  function receber({ chatId, numero, texto, msgId, em }) {
    if (!ativo || !numero || typeof texto !== 'string') return;
    if (vistas.has(msgId)) return; // o WhatsApp reenviou a mesma mensagem
    vistas.add(msgId);
    if (vistas.size > MAX_VISTAS) vistas.delete(vistas.values().next().value);
    if (agora() - em > IDADE_MAX_MSG_MS) return;
    if ((silencio.get(chatId) ?? 0) > agora()) return;
    const parada = estados.get(chatId);
    if (parada && agora() - parada.em > ESTADO_VALE_MS) estados.delete(chatId);
    const conversando = estados.has(chatId);
    if (!conversando && !querHumano(texto) && !querCancelar(texto) && !querRemarcar(texto)) return;

    const lote = lotes.get(chatId);
    if (lote) {
      lote.textos.push(texto); // chegou durante a espera: entra na MESMA resposta
      return;
    }
    lotes.set(chatId, { textos: [texto], numero });
    whatsapp.digitando(chatId).catch(() => {});
    agendar(() => processarLote(chatId), ESPERA_MIN_MS + Math.floor(sortear() * (ESPERA_MAX_MS - ESPERA_MIN_MS + 1)));
  }

  /** Liga o atendimento ao WhatsApp (chamado uma vez ao montar o app). */
  function ligar() {
    whatsapp.aoReceber(receber);
  }

  return { ligar, receber, aguardar: () => Promise.all([...filas.values()]), estadoDe: (chatId) => estados.get(chatId) ?? null };
}
