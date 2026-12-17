// WhatsApp conectado ao sistema (aba Suporte): a equipe lê o QR code uma vez e o número fica ligado ao servidor.
// ⚠ Usa o protocolo NÃO oficial do WhatsApp Web (biblioteca Baileys). A Meta pode banir o número se houver spam.
//   Por isso: número dedicado, limite de envios por minuto e só conversas 1 a 1 (grupos e transmissões são ignorados).
// Segurança: a sessão fica cifrada em disco (lib/auth-cifrada.js). As conversas ficam na memória (é de onde a tela lê)
// E são gravadas no banco com o TEXTO CIFRADO (lib/cofre.js), por `retencaoDias` (90 por padrão): assim sobrevivem a
// reinícios e deploys, e o servidor apaga o que passou do prazo. Texto vindo do WhatsApp é tratado como não confiável
// (saneado aqui e mostrado com textContent no painel). Falha ao gravar no banco nunca derruba o atendimento: só vai para o log.
import { AUDIO_SUPORTE } from '../../shared/audio-suporte.js';
import { criarCofre } from '../lib/cofre.js';
import { ErroHttp } from '../lib/erros.js';
import { hojeSP, localParaUtc } from '../lib/tempo.js';
import { chaveZap } from '../../shared/zap.js';
import { ErroAuth, apagarSessaoEmDisco, credsPareadas, existeSessao } from '../lib/auth-cifrada.js';
import { abrirAuthReal, baixarMidiaReal, criarSocketReal, qrParaMatriz } from './whatsapp-baileys.js';

export const ESTADOS = Object.freeze(['desconectado', 'aguardando-qr', 'conectando', 'conectado']);
const ESPERAS_RECONEXAO = [1_000, 3_000, 8_000, 20_000, 60_000];
const MAX_TEXTO = 4000;
const CODIGO_DESLOGADO = 401;
const CODIGO_SUBSTITUIDA = 440;
const CODIGO_REINICIAR = 515;
const DIA_MS = 86_400_000;
const FAXINA_MS = 6 * 3_600_000; // de quanto em quanto tempo o servidor apaga o que passou da retenção
const ESPERA_FINAL_MS = 3_000; // ao desligar, espera as gravações pendentes por no máximo isso
const DIGITANDO_VALE_MS = 45_000; // "digitando…" sem novidade por mais que isto deixa de valer (o aviso de "parou" pode se perder)
const GRAVANDO_VALE_MS = 150_000; // áudio longo: o WhatsApp avisa uma vez só que começou a gravar
const ASSINATURA_PRESENCA_MS = 60_000; // de quanto em quanto tempo pede de novo a presença de uma conversa
const MAX_PRESENCAS = 500;

const controle = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩﻿]/g;
const sanear = (t, max) => String(t ?? '').normalize('NFC').replace(controle, '').slice(0, max);

/** 'JID' do WhatsApp → id de conversa (`<digitos>-s` = número de telefone, `<digitos>-l` = id oculto/LID). Grupos, status e canais → null. */
export function idDoJid(jid) {
  const m = /^(\d{5,20})(?::\d{1,4})?@(s\.whatsapp\.net|lid)$/.exec(String(jid ?? ''));
  return m ? `${m[1]}-${m[2] === 'lid' ? 'l' : 's'}` : null;
}
export function jidDoId(id) {
  const m = /^(\d{5,20})-([sl])$/.exec(String(id ?? ''));
  return m ? `${m[1]}@${m[2] === 'l' ? 'lid' : 's.whatsapp.net'}` : null;
}

/** Tira os "embrulhos" (mensagem temporária, visualização única, editada…) e devolve o conteúdo de verdade. */
function desembrulhar(message) {
  let m = message;
  for (let i = 0; i < 4 && m; i++) {
    const dentro = m.ephemeralMessage?.message ?? m.viewOnceMessage?.message ?? m.viewOnceMessageV2?.message ?? m.documentWithCaptionMessage?.message ?? m.editedMessage?.message?.protocolMessage?.editedMessage;
    if (!dentro) break;
    m = dentro;
  }
  return m ?? null;
}

const MIMES_AUDIO = new Set(['audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/webm', 'audio/x-m4a', 'audio/amr', 'audio/wav', 'audio/x-wav']);
/** `audio/ogg; codecs=opus` → `audio/ogg`; fora da lista → null (nunca guardamos nem servimos um tipo que não conhecemos). */
export const mimeDeAudio = (m) => {
  const base = String(m ?? '').split(';')[0].trim().toLowerCase();
  return MIMES_AUDIO.has(base) ? base : null;
};

/** Texto para mostrar de uma mensagem. Reações, protocolo e afins viram null (não aparecem). */
export function textoDaMensagem(message) {
  const m = desembrulhar(message);
  if (!m) return null;
  if (typeof m.conversation === 'string') return { texto: m.conversation, midia: false };
  if (typeof m.extendedTextMessage?.text === 'string') return { texto: m.extendedTextMessage.text, midia: false };
  const legenda = (rotulo, c) => ({ texto: c?.caption ? `${rotulo} ${c.caption}` : rotulo, midia: true });
  if (m.imageMessage) return legenda('[Imagem]', m.imageMessage);
  if (m.videoMessage) return legenda('[Vídeo]', m.videoMessage);
  if (m.audioMessage) return { texto: '[Áudio]', midia: true, audio: true, segundos: Math.max(0, Math.min(Math.round(Number(m.audioMessage.seconds) || 0), 3600)) };
  if (m.stickerMessage) return { texto: '[Figurinha]', midia: true };
  if (m.documentMessage) return { texto: `[Documento] ${sanear(m.documentMessage.fileName, 80)}`.trim(), midia: true };
  if (m.locationMessage || m.liveLocationMessage) return { texto: '[Localização]', midia: true };
  if (m.contactMessage || m.contactsArrayMessage) return { texto: '[Contato]', midia: true };
  return null;
}

export function criarServicoWhatsapp({
  config,
  repo,
  relogio = () => new Date(),
  log = console,
  abrirAuth = () => abrirAuthReal({ pasta: config.whatsapp.pasta, segredo: config.segredoSessao }),
  criarSocket = criarSocketReal,
  baixarMidia = baixarMidiaReal, // ({ msg, sock }) → Buffer; trocável nos testes (nunca toca a rede)
  gerarQr = qrParaMatriz,
  temSessaoGuardada = () => existeSessao(config.whatsapp.pasta),
  apagarEmDisco = () => apagarSessaoEmDisco(config.whatsapp.pasta),
  agendar = (fn, ms) => setTimeout(fn, ms).unref?.() ?? 0, // trocável nos testes
  cancelar = clearTimeout,
}) {
  const lim = config.whatsapp;
  let estado = 'desconectado';
  let motivo = null; // por que está desconectado (para a tela explicar)
  let qr = null;
  let sock = null;
  let auth = null;
  let geracao = 0; // cada conexão nova invalida os eventos atrasados da anterior
  let tentativas = 0;
  let espera = null;
  let perfil = { numero: null, nome: null };
  const chats = new Map(); // id → { id, jid, numero, nome, mensagens[], naoLidas, ultimoEm }
  const lidParaTelefone = new Map(); // id "-l" → id "-s" (quando o WhatsApp informa os dois)
  let envios = []; // instantes dos envios do último minuto
  const cofre = criarCofre(config.segredoSessao);
  const cofreAudio = criarCofre(config.segredoSessao, 'caju-zap-audios-v1'); // chave própria: o que se cifra para um fim não decifra com a do outro
  const audiosMaxBytes = lim.audiosMaxMb * 1024 * 1024;
  let bytesAudios = 0; // espaço usado pelos áudios no banco (conta aproximada, refeita na faxina)
  const cacheAudios = new Map(); // 'chat|msg' → { mime, segundos, bytes }: o que acabou de chegar/sair, para tocar sem ir ao banco
  let bytesCache = 0;
  let fila = Promise.resolve(); // gravações no banco, uma de cada vez e na ordem em que aconteceram (nunca rejeita)
  let carregou = null; // promessa do carregamento inicial (só guarda se deu certo)
  let faxina = null;

  const agora = () => relogio().getTime();
  const limiteRetencao = () => agora() - lim.retencaoDias * DIA_MS;
  const naoLidasTotal = () => [...chats.values()].reduce((s, c) => s + c.naoLidas, 0);

  // ───────── banco (conversas guardadas) ─────────
  function persistir(operacao, tarefa) {
    fila = fila.then(tarefa).catch((e) => log.error(`[whatsapp] não consegui guardar no banco (${operacao}):`, e.message));
    return fila;
  }

  const rotulo = (chatId, msgId) => `${chatId}|${msgId}`;

  async function carregar() {
    const lista = await repo.zapCarregar({ desdeMs: limiteRetencao(), maxConversas: lim.maxConversas, porConversa: lim.maxMensagens });
    let ilegiveis = 0;
    for (const r of lista) {
      if (chats.has(r.id)) continue;
      const mensagens = [];
      for (const m of r.mensagens) {
        const texto = cofre.decifrar(m.textoCifrado, rotulo(r.id, m.id));
        if (texto === null) ilegiveis += 1; // segredo do servidor mudou ou linha adulterada: pula só essa mensagem
        else mensagens.push({ id: m.id, deMim: m.deMim, texto: sanear(texto, MAX_TEXTO), em: m.em, midia: m.midia, ...(m.audio ? { audio: { segundos: m.audio.segundos, ok: true } } : {}) });
      }
      chats.set(r.id, { id: r.id, jid: jidDoId(r.id), numero: r.id.endsWith('-s') ? r.id.slice(0, -2) : null, nome: r.nome ? sanear(r.nome, 80) : null, donoNumero: r.donoNumero, mensagens, naoLidas: r.naoLidas, ultimoEm: r.ultimoEm });
    }
    if (ilegiveis) log.warn(`[whatsapp] ${ilegiveis} mensagem(ns) guardada(s) não puderam ser lidas (SESSION_SECRET mudou?).`);
    if (lista.length) log.info(`[whatsapp] ${lista.length} conversa(s) restaurada(s) do banco`);
    await renovarBytesDeAudios();
  }

  async function renovarBytesDeAudios() {
    try {
      bytesAudios = await repo.zapBytesDeAudios();
    } catch (e) {
      log.error('[whatsapp] não consegui medir o espaço dos áudios:', e.message);
    }
  }

  /** Lê as conversas do banco na primeira vez; se o banco falhar, tenta de novo na próxima conexão. */
  const carregarUmaVez = () =>
    (carregou ??= carregar().catch((e) => {
      carregou = null;
      log.error('[whatsapp] não consegui restaurar as conversas do banco:', e.message);
    }));

  /** Retenção: tira da memória e do banco o que passou do prazo. */
  async function expirar() {
    const antes = limiteRetencao();
    for (const [id, c] of chats) {
      if (c.ultimoEm < antes) chats.delete(id);
      else c.mensagens = c.mensagens.filter((m) => m.em >= antes);
    }
    let resultado = { conversas: 0, mensagens: 0 };
    await persistir('expirar', async () => {
      resultado = await repo.zapExpirar(antes);
    });
    await renovarBytesDeAudios();
    return resultado;
  }

  /** "Desconectar": apaga as conversas do banco AGORA e só segue se conseguiu (o aviso na tela promete que foram apagadas). */
  async function apagarConversasDoBanco() {
    await fila;
    try {
      await repo.zapApagarTudo();
    } catch (e) {
      log.error('[whatsapp] não consegui apagar as conversas do banco:', e.message);
      throw new ErroHttp(502, 'APAGAR_FALHOU', 'Não consegui apagar as conversas guardadas agora. Tente de novo em instantes.');
    }
  }

  // ───────── conversas ─────────
  /** Tira as conversas mais antigas quando passa do teto e devolve os ids removidos. */
  function podarChats() {
    if (chats.size <= lim.maxConversas) return [];
    const velhos = [...chats.values()].sort((a, b) => a.ultimoEm - b.ultimoEm).slice(0, chats.size - lim.maxConversas);
    for (const c of velhos) chats.delete(c.id);
    const ids = velhos.map((c) => c.id);
    persistir('podar', () => repo.zapApagarConversas(ids));
    return ids;
  }

  function resolverId(jid, jidAlternativo) {
    const id = idDoJid(jid);
    if (!id) return null;
    const alt = idDoJid(jidAlternativo);
    if (id.endsWith('-l') && alt?.endsWith('-s')) lidParaTelefone.set(id, alt); // aprende a ligação LID ↔ telefone
    return lidParaTelefone.get(id) ?? id;
  }

  /**
   * O WhatsApp esconde o telefone de alguns contatos (id "-l"). Quando descobrimos o telefone, a conversa do id oculto
   * passa a ser a do telefone (junta as mensagens, sem repetir) e o botão "Ligar" passa a funcionar.
   */
  function aprenderLid(lidJid, pnJid) {
    const lidId = idDoJid(lidJid);
    const pnId = idDoJid(pnJid);
    if (!lidId?.endsWith('-l') || !pnId?.endsWith('-s')) return;
    lidParaTelefone.set(lidId, pnId);
    const velho = chats.get(lidId);
    if (!velho) return;
    chats.delete(lidId);
    const c = chatDe(pnId, velho.nome);
    const ja = new Set(c.mensagens.map((m) => m.id));
    for (const m of velho.mensagens) if (!ja.has(m.id)) c.mensagens.push(m);
    c.mensagens.sort((a, b) => a.em - b.em);
    const saiu = c.mensagens.length > lim.maxMensagens ? c.mensagens.splice(0, c.mensagens.length - lim.maxMensagens) : [];
    c.ultimoEm = Math.max(c.ultimoEm, velho.ultimoEm);
    c.naoLidas += velho.naoLidas;
    c.donoNumero ??= velho.donoNumero;
    const chat = { id: c.id, jid: c.jid, numero: c.numero, nome: c.nome, donoNumero: c.donoNumero, naoLidas: c.naoLidas, ultimoEm: c.ultimoEm };
    const registros = velho.mensagens.filter((m) => !saiu.includes(m)).map((m) => ({ id: m.id, deMim: m.deMim, textoCifrado: cofre.cifrar(m.texto, rotulo(c.id, m.id)), midia: m.midia, em: m.em }));
    persistir('fundir-lid', async () => {
      for (const msg of registros) await repo.zapGravarMensagem({ chat, msg });
      await repo.zapApagarConversas([lidId]); // as linhas antigas (id oculto) saem; as do telefone já estão gravadas
    });
  }

  const lidsTentados = new Set(); // cada id oculto é consultado uma vez por conexão
  /** Pergunta à biblioteca se ela já sabe o telefone deste id oculto (consulta local, não manda nada ao contato). */
  async function descobrirTelefone(minha, s, lidId) {
    if (!lidId.endsWith('-l') || lidsTentados.has(lidId)) return;
    lidsTentados.add(lidId);
    try {
      const pn = await s.signalRepository?.lidMapping?.getPNForLID?.(jidDoId(lidId));
      if (pn && vigente(minha, s)) aprenderLid(jidDoId(lidId), pn);
    } catch {
      /* sem mapeamento: a conversa segue sem telefone */
    }
  }

  function chatDe(id, nome = null) {
    let c = chats.get(id);
    if (!c) {
      c = { id, jid: jidDoId(id), numero: id.endsWith('-s') ? id.slice(0, -2) : null, nome: null, donoNumero: perfil.numero, mensagens: [], naoLidas: 0, ultimoEm: 0 };
      chats.set(id, c);
    }
    if (nome) c.nome = sanear(nome, 80).trim() || c.nome;
    return c;
  }

  /** Guarda a mensagem na conversa. Devolve `{ chat, msg }` se ENTROU agora; `null` se já existia, é antiga demais ou não é 1 a 1. */
  function registrar(msg, { historico = false, auto = false } = {}) {
    const id = resolverId(msg?.key?.remoteJid, msg?.key?.remoteJidAlt);
    const conteudo = textoDaMensagem(msg?.message);
    if (!id || !conteudo || !msg.key?.id) return null;
    const segundos = Number(msg.messageTimestamp);
    const em = Number.isFinite(segundos) && segundos > 0 ? segundos * 1000 : agora();
    if (em < limiteRetencao()) return null; // mais velha que o prazo de guarda: nem entra (o histórico do pareamento traz coisa antiga)
    const c = chatDe(id, msg.key.fromMe ? null : msg.pushName);
    const msgId = sanear(msg.key.id, 64);
    if (c.mensagens.some((m) => m.id === msgId)) return null; // eco/duplicada
    const nova = { id: msgId, deMim: !!msg.key.fromMe, texto: sanear(conteudo.texto, MAX_TEXTO), em, midia: conteudo.midia, ...(conteudo.audio ? { audio: { segundos: conteudo.segundos, ok: false } } : {}), ...(auto ? { auto: true } : {}) };
    c.mensagens.push(nova);
    c.mensagens.sort((a, b) => a.em - b.em);
    const saiu = c.mensagens.length > lim.maxMensagens ? c.mensagens.splice(0, c.mensagens.length - lim.maxMensagens) : [];
    c.ultimoEm = Math.max(c.ultimoEm, em);
    if (!msg.key.fromMe && !historico) c.naoLidas += 1;
    const podadas = podarChats();
    // o que a memória descartou também sai do banco; e o que já nasceu descartado nem chega a ser gravado
    if (!saiu.includes(nova) && !podadas.includes(c.id)) {
      const chat = { id: c.id, jid: c.jid, numero: c.numero, nome: c.nome, donoNumero: c.donoNumero, naoLidas: c.naoLidas, ultimoEm: c.ultimoEm };
      const registro = { id: nova.id, deMim: nova.deMim, textoCifrado: cofre.cifrar(nova.texto, rotulo(c.id, nova.id)), midia: nova.midia, em: nova.em };
      persistir('mensagem', () => repo.zapGravarMensagem({ chat, msg: registro }));
    }
    const antigas = saiu.filter((m) => m !== nova).map((m) => m.id);
    if (antigas.length && !podadas.includes(c.id)) persistir('aparar', () => repo.zapApagarMensagens(c.id, antigas));
    return { chat: c, msg: nova };
  }

  // ───────── áudios (ouvir o que o cliente mandou e o que a equipe enviou) ─────────
  const rotuloAudio = (chatId, msgId) => `audio|${chatId}|${msgId}`;

  function lembrarNoCache(chave, item) {
    if (cacheAudios.has(chave)) bytesCache -= cacheAudios.get(chave).bytes.length;
    cacheAudios.delete(chave);
    cacheAudios.set(chave, item);
    bytesCache += item.bytes.length;
    while (cacheAudios.size > AUDIO_SUPORTE.cacheItens || bytesCache > AUDIO_SUPORTE.cacheBytes) {
      const [velha, v] = cacheAudios.entries().next().value;
      cacheAudios.delete(velha);
      bytesCache -= v.bytes.length;
    }
  }

  /** Cifra e grava o áudio da mensagem. Só marca "pronto para ouvir" depois de o banco confirmar. Devolve true/false (nunca lança). */
  async function guardarAudio(chat, msg, { mime, segundos, bytes }) {
    if (!audiosMaxBytes || !mimeDeAudio(mime) || !bytes?.length || bytes.length > AUDIO_SUPORTE.maxBytesGuardado) return false;
    if (bytesAudios + bytes.length > audiosMaxBytes) {
      log.warn('[whatsapp] espaço dos áudios do Suporte esgotado (WHATSAPP_AUDIOS_MAX_MB): este áudio não foi guardado.');
      return false;
    }
    bytesAudios += bytes.length; // reserva já, para dois áudios ao mesmo tempo não furarem o teto
    let gravado = false;
    await persistir('audio', async () => {
      gravado = await repo.zapGravarAudio({ chatId: chat.id, msgId: msg.id, mime, segundos, dados: cofreAudio.cifrarBytes(bytes, rotuloAudio(chat.id, msg.id)) });
    });
    if (!gravado) {
      bytesAudios -= bytes.length;
      return false;
    }
    lembrarNoCache(`${chat.id}|${msg.id}`, { mime, segundos, bytes });
    msg.audio = { segundos, ok: true };
    return true;
  }

  /** Áudio recebido: baixa pelo WhatsApp (já decifrado pela biblioteca), confere tipo/tamanho/duração e guarda. */
  async function baixarAudioRecebido(entrada, msg, s) {
    try {
      if (!audiosMaxBytes) return;
      const conteudo = desembrulhar(msg.message)?.audioMessage;
      const mime = mimeDeAudio(conteudo?.mimetype);
      const segundos = entrada.msg.audio.segundos;
      if (!mime || segundos > AUDIO_SUPORTE.maxSegundosRecebido || Number(conteudo.fileLength) > AUDIO_SUPORTE.maxBytesGuardado) return;
      const bytes = await Promise.race([baixarMidia({ msg, sock: s }), new Promise((_, no) => setTimeout(() => no(new Error('tempo esgotado')), 30_000).unref?.())]);
      if (!Buffer.isBuffer(bytes)) return;
      await guardarAudio(entrada.chat, entrada.msg, { mime, segundos, bytes });
    } catch (e) {
      log.warn('[whatsapp] não consegui baixar o áudio recebido:', e.message); // o cartão fica "[Áudio]" sem player, nada mais
    }
  }

  /** Bytes do áudio de uma mensagem desta conversa (memória recente ou banco). 404 se não existe/ficou ilegível. */
  async function obterAudio(chatId, msgId) {
    const msg = chats.get(chatId)?.mensagens.find((m) => m.id === msgId);
    if (!msg?.audio?.ok) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Áudio não disponível.');
    const chave = `${chatId}|${msgId}`;
    const quente = cacheAudios.get(chave);
    if (quente) return quente;
    const r = await repo.zapObterAudio(chatId, msgId);
    const bytes = r ? cofreAudio.decifrarBytes(r.dados, rotuloAudio(chatId, msgId)) : null;
    if (!bytes) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Áudio não disponível.');
    const item = { mime: r.mime, segundos: r.segundos, bytes };
    lembrarNoCache(chave, item);
    return item;
  }

  // ───────── atendimento automático (quem recebe as mensagens novas dos clientes) ─────────
  const ouvintesDeMensagem = [];
  /** `fn({ chatId, numero, texto, msgId, em, audio })` roda para cada mensagem NOVA de texto ou ÁUDIO recebida (`audio: true` com `texto: ''`; nunca para histórico, para as nossas, nem para outras mídias). */
  function aoReceber(fn) {
    ouvintesDeMensagem.push(fn);
  }
  function avisarOuvintes(entrada, msg) {
    if (!entrada || msg.key?.fromMe) return;
    const audio = !!textoDaMensagem(msg.message)?.audio;
    if (entrada.msg.midia && !audio) return;
    const dado = { chatId: entrada.chat.id, numero: entrada.chat.numero, texto: audio ? '' : entrada.msg.texto, msgId: entrada.msg.id, em: entrada.msg.em, audio };
    for (const fn of ouvintesDeMensagem) {
      try {
        // síncrono de propósito: a ordem em que as mensagens chegam é a ordem em que o atendimento as vê (nada de corrida entre duas mensagens)
        Promise.resolve(fn(dado)).catch((e) => log.error('[whatsapp] falha ao tratar a mensagem recebida:', e.message));
      } catch (e) {
        log.error('[whatsapp] falha ao tratar a mensagem recebida:', e.message);
      }
    }
  }

  // ───────── presença (o cliente está digitando ou gravando áudio?) ─────────
  const presencas = new Map(); // chatId → { tipo: 'digitando' | 'gravando', em }
  const assinaturas = new Map(); // chatId → quando pedimos a presença pela última vez
  function aoPresenca({ id, presences = {} } = {}) {
    for (const [jid, p] of Object.entries(presences ?? {})) {
      const chatId = resolverId(jid) ?? resolverId(id);
      if (!chatId) continue;
      const tipo = p?.lastKnownPresence === 'composing' ? 'digitando' : p?.lastKnownPresence === 'recording' ? 'gravando' : null;
      if (!tipo) presencas.delete(chatId);
      else {
        presencas.set(chatId, { tipo, em: agora() });
        if (presencas.size > MAX_PRESENCAS) presencas.delete(presencas.keys().next().value);
      }
    }
  }
  /** 'digitando' | 'gravando' | null: o que o cliente está fazendo agora (o aviso vence sozinho, para uma presença perdida não calar o atendimento). */
  function escrevendo(id) {
    const p = presencas.get(id);
    if (!p) return null;
    if (agora() - p.em > (p.tipo === 'gravando' ? GRAVANDO_VALE_MS : DIGITANDO_VALE_MS)) {
      presencas.delete(id);
      return null;
    }
    return p.tipo;
  }
  /** Pede ao WhatsApp para avisar quando este cliente digita/grava (a assinatura vence; renovamos de tempos em tempos). Só enfeite: falha nunca atrapalha. */
  function acompanhar(id) {
    const c = chats.get(id);
    if (estado !== 'conectado' || !sock?.presenceSubscribe || !c?.jid) return;
    if (agora() - (assinaturas.get(id) ?? 0) < ASSINATURA_PRESENCA_MS) return;
    assinaturas.set(id, agora());
    if (assinaturas.size > MAX_PRESENCAS) assinaturas.delete(assinaturas.keys().next().value);
    Promise.resolve(sock.presenceSubscribe(c.jid)).catch(() => {});
  }

  // ───────── "visto" (o cliente leu a nossa mensagem) ─────────
  const ouvintesDeLeitura = [];
  /** `fn({ chatId, msgId, em })` roda quando o WhatsApp avisa que uma mensagem NOSSA foi lida. Só chega se o cliente deixa o "visto" ligado. */
  function aoLer(fn) {
    ouvintesDeLeitura.push(fn);
  }
  function avisarLeitura(key, quando) {
    if (!key?.fromMe || !key.id) return;
    const chatId = resolverId(key.remoteJid, key.remoteJidAlt);
    if (!chatId) return;
    const dado = { chatId, msgId: sanear(key.id, 64), em: Number.isFinite(quando) && quando > 0 ? quando : agora() };
    for (const fn of ouvintesDeLeitura) {
      try {
        Promise.resolve(fn(dado)).catch((e) => log.error('[whatsapp] falha ao tratar o "visto":', e.message));
      } catch (e) {
        log.error('[whatsapp] falha ao tratar o "visto":', e.message);
      }
    }
  }

  // ───────── conexão ─────────
  function limparTimer() {
    if (espera !== null) cancelar(espera);
    espera = null;
  }

  async function fecharSocket() {
    const s = sock;
    sock = null;
    try {
      s?.end?.(undefined);
    } catch {
      /* já fechado */
    }
  }

  // Cada socket só vale enquanto for o ATUAL: evento atrasado de um socket já trocado/fechado é descartado.
  const vigente = (minha, s) => minha === geracao && sock === s;

  function aoAtualizarConexao(minha, s, { connection, lastDisconnect, qr: novoQr }) {
    if (!vigente(minha, s)) return;
    if (novoQr) {
      gerarQr(novoQr)
        .then((m) => {
          if (minha === geracao && estado !== 'conectado') {
            qr = m;
            estado = 'aguardando-qr';
          }
        })
        .catch((e) => log.error('[whatsapp] falha ao gerar o QR:', e.message));
    }
    if (connection === 'open') {
      estado = 'conectado';
      qr = null;
      motivo = null;
      tentativas = 0;
      const id = String(sock?.user?.id ?? '');
      perfil = { numero: /^(\d{5,20})/.exec(id)?.[1] ?? null, nome: sanear(sock?.user?.name, 80) || null };
      log.info('[whatsapp] conectado');
      adotarNumero();
      for (const id of [...chats.keys()]) descobrirTelefone(minha, s, id); // conversas restauradas com id oculto
    } else if (connection === 'connecting' && estado !== 'aguardando-qr') {
      estado = 'conectando';
    } else if (connection === 'close') {
      aoFechar(minha, s, lastDisconnect?.error?.output?.statusCode).catch((e) => log.error('[whatsapp] falha ao tratar a queda:', e.message));
    }
  }

  /** Conversas guardadas de OUTRO número não podem aparecer neste (trocou o chip/aparelho); as sem dono passam a ser deste. */
  function adotarNumero() {
    const numero = perfil.numero;
    if (!numero) return;
    for (const [id, c] of chats) {
      if (c.donoNumero && c.donoNumero !== numero) chats.delete(id);
      else c.donoNumero ??= numero;
    }
    persistir('outro-numero', () => repo.zapApagarDeOutroNumero(numero));
  }

  async function aoFechar(minha, s, codigo) {
    if (!vigente(minha, s)) return;
    const pareado = credsPareadas(auth?.state?.creds); // lido o QR, a biblioteca preenche `me` (não `registered`) e fecha a conexão com 515 para reiniciar
    await fecharSocket();
    qr = null;
    if (codigo === CODIGO_DESLOGADO) {
      // saiu pelo celular (Aparelhos conectados → Desconectar): a sessão não vale mais
      log.warn('[whatsapp] sessão encerrada pelo celular');
      await limparSessao('deslogado'); // sair pelo celular apaga a sessão e também as conversas guardadas (memória e banco)
      return;
    }
    if (codigo === CODIGO_SUBSTITUIDA) {
      estado = 'desconectado';
      motivo = 'substituida';
      return;
    }
    if (!pareado) {
      // o QR venceu sem ninguém ler: não fica tentando para sempre
      estado = 'desconectado';
      motivo = 'qr-expirado';
      return;
    }
    if (codigo === CODIGO_REINICIAR) return iniciar(minha, 0); // normal logo depois de ler o QR
    tentativas += 1;
    const atraso = ESPERAS_RECONEXAO[Math.min(tentativas - 1, ESPERAS_RECONEXAO.length - 1)];
    estado = 'conectando';
    espera = agendar(() => {
      espera = null;
      if (minha === geracao) iniciar(minha, 0);
    }, atraso);
  }

  async function iniciar(minha, atraso) {
    if (atraso) await new Promise((ok) => agendar(ok, atraso));
    if (minha !== geracao) return;
    estado = 'conectando';
    try {
      auth ??= await abrirAuth();
      await carregarUmaVez(); // as conversas guardadas voltam ANTES de chegar qualquer mensagem nova
      if (minha !== geracao) return;
      const s = await criarSocket({ state: auth.state });
      if (minha !== geracao) {
        s?.end?.(undefined);
        return;
      }
      sock = s;
      lidsTentados.clear();
      s.ev.on('creds.update', () => auth.salvarCreds().catch((e) => log.error('[whatsapp] não consegui salvar a sessão:', e.message)));
      s.ev.on('connection.update', (u) => aoAtualizarConexao(minha, s, u));
      s.ev.on('messages.upsert', ({ messages = [], type }) => {
        if (!vigente(minha, s)) return;
        for (const m of messages) {
          const entrada = registrar(m, { historico: type !== 'notify' });
          if (type === 'notify') avisarOuvintes(entrada, m);
          if (type === 'notify' && entrada?.msg.audio && !m.key?.fromMe) baixarAudioRecebido(entrada, m, s); // em segundo plano: nunca atrasa nem derruba o atendimento
        }
        for (const id of new Set(messages.map((m) => idDoJid(m?.key?.remoteJid)))) if (id?.endsWith('-l') && chats.has(id)) descobrirTelefone(minha, s, id);
      });
      s.ev.on('presence.update', (u) => {
        if (vigente(minha, s)) aoPresenca(u);
      });
      // "visto": status 4 (lida) e 5 (ouvida) em `messages.update`; ou o horário de leitura em `message-receipts.update`
      s.ev.on('messages.update', (lista = []) => {
        if (!vigente(minha, s)) return;
        for (const u of lista) if (Number(u?.update?.status) >= 4) avisarLeitura(u.key);
      });
      s.ev.on('message-receipts.update', (lista = []) => {
        if (!vigente(minha, s)) return;
        for (const u of lista) {
          const segundos = Number(u?.receipt?.readTimestamp ?? u?.receipt?.playedTimestamp);
          if (Number.isFinite(segundos) && segundos > 0) avisarLeitura(u.key, segundos * 1000);
        }
      });
      s.ev.on('messaging-history.set', ({ messages = [], lidPnMappings = [] }) => {
        if (!vigente(minha, s)) return;
        for (const par of lidPnMappings) aprenderLid(par?.lid, par?.pn); // antes das mensagens: já entram na conversa do telefone
        for (const m of messages) registrar(m, { historico: true });
      });
      s.ev.on('lid-mapping.update', (par) => {
        if (vigente(minha, s)) aprenderLid(par?.lid, par?.pn);
      });
      s.ev.on('contacts.upsert', (lista = []) => {
        if (!vigente(minha, s)) return;
        for (const contato of lista) {
          const id = resolverId(contato?.id, contato?.phoneNumber);
          const nome = contato?.name ?? contato?.notify;
          if (!id || !nome || !chats.has(id)) continue;
          const antes = chats.get(id).nome;
          const c = chatDe(id, nome);
          if (c.nome !== antes) persistir('nome', () => repo.zapAtualizarConversa(id, { nome: c.nome }));
        }
      });
    } catch (e) {
      if (minha !== geracao) return;
      auth = null;
      if (e instanceof ErroAuth && e.tipo === 'ilegivel') {
        estado = 'desconectado';
        motivo = 'sessao-ilegivel';
        return;
      }
      log.error('[whatsapp] falha ao conectar:', e.message);
      estado = 'desconectado';
      motivo = 'erro';
    }
  }

  async function limparSessao(porque, { apagarConversas = true } = {}) {
    geracao += 1;
    limparTimer();
    await fecharSocket();
    try {
      await apagarEmDisco();
    } catch (e) {
      log.error('[whatsapp] não consegui apagar a sessão do disco:', e.message);
    }
    auth = null;
    if (apagarConversas) {
      chats.clear();
      cacheAudios.clear();
      bytesCache = 0;
      bytesAudios = 0;
      lidParaTelefone.clear();
      persistir('apagar-tudo', () => repo.zapApagarTudo()); // reforço: o `desconectar` já apagou antes e conferiu
    }
    qr = null;
    lidsTentados.clear();
    presencas.clear();
    assinaturas.clear();
    perfil = { numero: null, nome: null };
    tentativas = 0;
    estado = 'desconectado';
    motivo = porque;
  }

  /** Começa a conexão (mostra o QR se ainda não há aparelho pareado). */
  async function conectar() {
    if (estado !== 'desconectado') return estadoAtual();
    if (motivo === 'sessao-ilegivel') await limparSessao(null, { apagarConversas: false }); // sessão guardada não abre mais: começa do zero (o histórico guardado fica)
    geracao += 1;
    tentativas = 0;
    motivo = null;
    iniciar(geracao, 0);
    return estadoAtual();
  }

  /** Sai do WhatsApp (some o aparelho da lista do celular) e apaga a sessão e as conversas do servidor. */
  async function desconectar() {
    await apagarConversasDoBanco(); // se não conseguir apagar, nada muda e a pessoa pode tentar de novo
    const s = sock;
    if (s && estado === 'conectado') {
      try {
        await Promise.race([s.logout?.(), new Promise((ok) => setTimeout(ok, 5_000).unref?.())]);
      } catch {
        /* sem rede: apagamos do nosso lado do mesmo jeito */
      }
    }
    await limparSessao(null);
    return estadoAtual();
  }

  /** Ao subir o servidor: se já existe sessão guardada, reconecta sozinho. */
  async function retomar() {
    await carregarUmaVez();
    expirar().catch((e) => log.error('[whatsapp] falha ao apagar conversas vencidas:', e.message));
    faxina ??= setInterval(() => expirar().catch((e) => log.error('[whatsapp] falha ao apagar conversas vencidas:', e.message)), FAXINA_MS);
    faxina.unref?.();
    if (estado === 'desconectado' && (await temSessaoGuardada())) await conectar();
  }

  async function encerrar() {
    geracao += 1;
    limparTimer();
    if (faxina) clearInterval(faxina);
    faxina = null;
    await fecharSocket();
    await Promise.race([fila, new Promise((ok) => setTimeout(ok, ESPERA_FINAL_MS).unref?.())]); // deixa as gravações pendentes terminarem
  }

  // ───────── consultas ─────────
  function estadoAtual() {
    return { estado, motivo, qr, numero: perfil.numero, nome: perfil.nome, conversas: chats.size, naoLidas: naoLidasTotal(), retencaoDias: lim.retencaoDias };
  }

  const vista = (c) => {
    const ultima = c.mensagens[c.mensagens.length - 1] ?? null;
    return { id: c.id, numero: c.numero, nome: c.nome, naoLidas: c.naoLidas, ultimoEm: c.ultimoEm, ultima: ultima ? { texto: ultima.texto.slice(0, 120), deMim: ultima.deMim } : null };
  };

  const conversas = () => [...chats.values()].sort((a, b) => b.ultimoEm - a.ultimoEm).map(vista);

  function conversa(id) {
    const c = chats.get(id);
    if (!c) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Conversa não encontrada.');
    return { ...vista(c), mensagens: c.mensagens.map((m) => ({ ...m })) };
  }

  function marcarLida(id) {
    const c = chats.get(id);
    if (!c) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Conversa não encontrada.');
    if (c.naoLidas) {
      c.naoLidas = 0;
      persistir('lida', () => repo.zapAtualizarConversa(id, { naoLidas: 0 }));
    }
    return { ok: true };
  }

  // ───────── envio ─────────
  function exigirConectado() {
    if (estado !== 'conectado' || !sock) throw new ErroHttp(409, 'WHATSAPP_DESCONECTADO', 'O WhatsApp não está conectado. Conecte na aba Suporte.');
  }

  /** Teto de envios por minuto para o número não parecer robô. */
  function reservarEnvio() {
    const t = agora();
    envios = envios.filter((x) => t - x < 60_000);
    if (envios.length >= lim.enviosPorMinuto) throw new ErroHttp(429, 'MUITAS_TENTATIVAS', 'Muitas mensagens em pouco tempo. Aguarde um minuto para proteger o número.');
    envios.push(t);
  }

  async function enviarPara(jid, texto, { auto = false } = {}) {
    reservarEnvio();
    const resp = await Promise.race([sock.sendMessage(jid, { text: texto }), new Promise((_, no) => setTimeout(() => no(new Error('tempo esgotado')), 20_000).unref?.())]).catch((e) => {
      log.error('[whatsapp] falha ao enviar:', e.message);
      throw new ErroHttp(502, 'ENVIO_FALHOU', 'Não foi possível enviar agora. Confira se o celular está com internet e tente de novo.');
    });
    const id = resolverId(jid);
    const msgId = resp?.key?.id ?? `local-${agora()}-${Math.random().toString(36).slice(2, 8)}`;
    registrar({ key: { remoteJid: jid, fromMe: true, id: msgId }, message: { conversation: texto }, messageTimestamp: Math.floor(agora() / 1000) }, { auto });
    if (auto && id) acompanhar(id); // o cliente vai responder: já pede o "digitando…" dele
    return { id, msgId };
  }

  /** Manda um recado de voz (OGG/Opus já conferido pela rota) para a conversa. Conta no teto de envios como qualquer mensagem. */
  async function enviarAudio(id, { ogg, segundos, ondas }) {
    exigirConectado();
    const c = chats.get(id);
    if (!c) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Conversa não encontrada.');
    reservarEnvio();
    const conteudo = { audio: ogg, mimetype: 'audio/ogg; codecs=opus', ptt: true, seconds: segundos, ...(ondas?.length ? { waveform: Uint8Array.from(ondas) } : {}) };
    const resp = await Promise.race([sock.sendMessage(c.jid, conteudo), new Promise((_, no) => setTimeout(() => no(new Error('tempo esgotado')), 45_000).unref?.())]).catch((e) => {
      log.error('[whatsapp] falha ao enviar áudio:', e.message);
      throw new ErroHttp(502, 'ENVIO_FALHOU', 'Não foi possível enviar o áudio agora. Confira se o celular está com internet e tente de novo.');
    });
    const msgId = resp?.key?.id ?? `local-${agora()}-${Math.random().toString(36).slice(2, 8)}`;
    const entrada = registrar({ key: { remoteJid: c.jid, fromMe: true, id: msgId }, message: { audioMessage: { seconds: segundos, ptt: true } }, messageTimestamp: Math.floor(agora() / 1000) });
    if (entrada) await guardarAudio(entrada.chat, entrada.msg, { mime: 'audio/ogg', segundos, bytes: ogg });
    return conversa(id);
  }

  /** Responde numa conversa que já existe. */
  async function enviar(id, texto) {
    exigirConectado();
    const c = chats.get(id);
    if (!c) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Conversa não encontrada.');
    await enviarPara(c.jid, texto);
    return conversa(id);
  }

  /**
   * Resposta do atendimento automático numa conversa que já existe. A mensagem fica marcada `auto` (o painel mostra "resposta automática"
   * e o atendimento sabe distinguir o que ele mesmo escreveu do que uma pessoa da equipe respondeu).
   */
  async function responder(id, texto) {
    exigirConectado();
    const c = chats.get(id);
    if (!c?.jid) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Conversa não encontrada.');
    const { msgId } = await enviarPara(c.jid, texto, { auto: true });
    return { msgId };
  }

  /** "digitando…" para o cliente (só enfeite: falha aqui nunca atrapalha). */
  async function digitando(id) {
    const c = chats.get(id);
    if (estado !== 'conectado' || !sock?.sendPresenceUpdate || !c?.jid) return;
    try {
      await sock.sendPresenceUpdate('composing', c.jid);
    } catch {
      /* só enfeite */
    }
  }

  /** Primeira mensagem para um número (a abordagem do SDR). Confere se o número tem WhatsApp antes de enviar. */
  async function iniciarConversa(numero, texto, { auto = false } = {}) {
    exigirConectado();
    if (!/^\d{10,15}$/.test(numero)) throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Número de WhatsApp inválido.');
    let achado;
    try {
      [achado] = await sock.onWhatsApp(numero);
    } catch (e) {
      log.error('[whatsapp] falha ao consultar o número:', e.message);
      throw new ErroHttp(502, 'ENVIO_FALHOU', 'Não foi possível consultar o WhatsApp agora. Tente de novo.');
    }
    if (!achado?.exists || !idDoJid(achado.jid)) throw new ErroHttp(422, 'SEM_WHATSAPP', 'Este número não tem WhatsApp.');
    const { id, msgId } = await enviarPara(achado.jid, texto, { auto });
    return { chatId: id, msgId };
  }

  /**
   * "+" do Suporte: abre a conversa com um número (ex.: o contato do dono que a empresa passou) e manda o primeiro "Opa".
   * Se já existe conversa com esse número (com ou sem o 9), só devolve ela: nada é enviado de novo. Conta no teto diário de aberturas.
   */
  const abrindo = new Set();
  async function abrirConversa(numero, texto) {
    exigirConectado();
    const chave = chaveZap(numero);
    if (!chave) throw new ErroHttp(422, 'NUMERO_INVALIDO', 'Digite o número com DDD.');
    const existente = [...chats.values()].find((c) => c.numero && chaveZap(c.numero) === chave);
    if (existente) return { id: existente.id, enviada: false, jaExistia: true };
    if (abrindo.has(chave)) throw new ErroHttp(409, 'EM_ANDAMENTO', 'Já estamos abrindo a conversa com este número.');
    abrindo.add(chave);
    try {
      const inicioDoDia = +localParaUtc(hojeSP(relogio()), '00:00');
      const abertasHoje = [...chats.values()].filter((c) => c.mensagens[0]?.deMim && c.mensagens[0].em >= inicioDoDia).length; // conversas que NÓS começamos hoje
      if (abertasHoje >= lim.aberturasPorDia) {
        throw new ErroHttp(429, 'LIMITE_DIARIO', `Limite de ${lim.aberturasPorDia} conversas novas por dia atingido. Isso protege o número contra bloqueio; continue amanhã.`);
      }
      const { chatId } = await iniciarConversa(chave, texto);
      return { id: chatId, enviada: true, jaExistia: false };
    } finally {
      abrindo.delete(chave);
    }
  }

  /** O cartão da conversa para o número, se já existe uma. */
  const idPorNumero = (numero) => (chats.has(`${numero}-s`) ? `${numero}-s` : null);

  return { estado: estadoAtual, conectar, desconectar, retomar, encerrar, expirar, aguardarGravacoes: () => fila, conversas, conversa, marcarLida, enviar, enviarAudio, abrirConversa, obterAudio, responder, digitando, escrevendo, acompanhar, aoReceber, aoLer, iniciarConversa, idPorNumero };
}
