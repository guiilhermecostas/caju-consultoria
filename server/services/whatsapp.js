// WhatsApp conectado ao sistema (aba Suporte): a equipe lê o QR code uma vez e o número fica ligado ao servidor.
// ⚠ Usa o protocolo NÃO oficial do WhatsApp Web (biblioteca Baileys). A Meta pode banir o número se houver spam.
//   Por isso: número dedicado, limite de envios por minuto e só conversas 1 a 1 (grupos e transmissões são ignorados).
// Segurança: a sessão fica cifrada em disco (lib/auth-cifrada.js); conversas ficam só na MEMÓRIA do servidor (somem ao
// reiniciar); texto vindo do WhatsApp é tratado como não confiável (saneado aqui e mostrado com textContent no painel).
import { ErroHttp } from '../lib/erros.js';
import { ErroAuth, apagarSessaoEmDisco, credsPareadas, existeSessao } from '../lib/auth-cifrada.js';
import { abrirAuthReal, criarSocketReal, qrParaMatriz } from './whatsapp-baileys.js';

export const ESTADOS = Object.freeze(['desconectado', 'aguardando-qr', 'conectando', 'conectado']);
const ESPERAS_RECONEXAO = [1_000, 3_000, 8_000, 20_000, 60_000];
const MAX_TEXTO = 4000;
const CODIGO_DESLOGADO = 401;
const CODIGO_SUBSTITUIDA = 440;
const CODIGO_REINICIAR = 515;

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

/** Texto para mostrar de uma mensagem. Reações, protocolo e afins viram null (não aparecem). */
export function textoDaMensagem(message) {
  let m = message;
  for (let i = 0; i < 4 && m; i++) {
    const dentro = m.ephemeralMessage?.message ?? m.viewOnceMessage?.message ?? m.viewOnceMessageV2?.message ?? m.documentWithCaptionMessage?.message ?? m.editedMessage?.message?.protocolMessage?.editedMessage;
    if (!dentro) break;
    m = dentro;
  }
  if (!m) return null;
  if (typeof m.conversation === 'string') return { texto: m.conversation, midia: false };
  if (typeof m.extendedTextMessage?.text === 'string') return { texto: m.extendedTextMessage.text, midia: false };
  const legenda = (rotulo, c) => ({ texto: c?.caption ? `${rotulo} ${c.caption}` : rotulo, midia: true });
  if (m.imageMessage) return legenda('[Imagem]', m.imageMessage);
  if (m.videoMessage) return legenda('[Vídeo]', m.videoMessage);
  if (m.audioMessage) return { texto: '[Áudio]', midia: true };
  if (m.stickerMessage) return { texto: '[Figurinha]', midia: true };
  if (m.documentMessage) return { texto: `[Documento] ${sanear(m.documentMessage.fileName, 80)}`.trim(), midia: true };
  if (m.locationMessage || m.liveLocationMessage) return { texto: '[Localização]', midia: true };
  if (m.contactMessage || m.contactsArrayMessage) return { texto: '[Contato]', midia: true };
  return null;
}

export function criarServicoWhatsapp({
  config,
  relogio = () => new Date(),
  log = console,
  abrirAuth = () => abrirAuthReal({ pasta: config.whatsapp.pasta, segredo: config.segredoSessao }),
  criarSocket = criarSocketReal,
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

  const agora = () => relogio().getTime();
  const naoLidasTotal = () => [...chats.values()].reduce((s, c) => s + c.naoLidas, 0);

  // ───────── conversas ─────────
  function podarChats() {
    if (chats.size <= lim.maxConversas) return;
    const velhos = [...chats.values()].sort((a, b) => a.ultimoEm - b.ultimoEm).slice(0, chats.size - lim.maxConversas);
    for (const c of velhos) chats.delete(c.id);
  }

  function resolverId(jid, jidAlternativo) {
    const id = idDoJid(jid);
    if (!id) return null;
    const alt = idDoJid(jidAlternativo);
    if (id.endsWith('-l') && alt?.endsWith('-s')) lidParaTelefone.set(id, alt); // aprende a ligação LID ↔ telefone
    return lidParaTelefone.get(id) ?? id;
  }

  function chatDe(id, nome = null) {
    let c = chats.get(id);
    if (!c) {
      c = { id, jid: jidDoId(id), numero: id.endsWith('-s') ? id.slice(0, -2) : null, nome: null, mensagens: [], naoLidas: 0, ultimoEm: 0 };
      chats.set(id, c);
    }
    if (nome) c.nome = sanear(nome, 80).trim() || c.nome;
    return c;
  }

  function registrar(msg, { historico = false } = {}) {
    const id = resolverId(msg?.key?.remoteJid, msg?.key?.remoteJidAlt);
    const conteudo = textoDaMensagem(msg?.message);
    if (!id || !conteudo || !msg.key?.id) return;
    const c = chatDe(id, msg.key.fromMe ? null : msg.pushName);
    if (c.mensagens.some((m) => m.id === msg.key.id)) return; // eco/duplicada
    const segundos = Number(msg.messageTimestamp);
    const em = Number.isFinite(segundos) && segundos > 0 ? segundos * 1000 : agora();
    c.mensagens.push({ id: sanear(msg.key.id, 64), deMim: !!msg.key.fromMe, texto: sanear(conteudo.texto, MAX_TEXTO), em, midia: conteudo.midia });
    c.mensagens.sort((a, b) => a.em - b.em);
    if (c.mensagens.length > lim.maxMensagens) c.mensagens.splice(0, c.mensagens.length - lim.maxMensagens);
    c.ultimoEm = Math.max(c.ultimoEm, em);
    if (!msg.key.fromMe && !historico) c.naoLidas += 1;
    podarChats();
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
    } else if (connection === 'connecting' && estado !== 'aguardando-qr') {
      estado = 'conectando';
    } else if (connection === 'close') {
      aoFechar(minha, s, lastDisconnect?.error?.output?.statusCode).catch((e) => log.error('[whatsapp] falha ao tratar a queda:', e.message));
    }
  }

  async function aoFechar(minha, s, codigo) {
    if (!vigente(minha, s)) return;
    const pareado = credsPareadas(auth?.state?.creds); // lido o QR, a biblioteca preenche `me` (não `registered`) e fecha a conexão com 515 para reiniciar
    await fecharSocket();
    qr = null;
    if (codigo === CODIGO_DESLOGADO) {
      // saiu pelo celular (Aparelhos conectados → Desconectar): a sessão não vale mais
      log.warn('[whatsapp] sessão encerrada pelo celular');
      await limparSessao('deslogado');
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
      if (minha !== geracao) return;
      const s = await criarSocket({ state: auth.state });
      if (minha !== geracao) {
        s?.end?.(undefined);
        return;
      }
      sock = s;
      s.ev.on('creds.update', () => auth.salvarCreds().catch((e) => log.error('[whatsapp] não consegui salvar a sessão:', e.message)));
      s.ev.on('connection.update', (u) => aoAtualizarConexao(minha, s, u));
      s.ev.on('messages.upsert', ({ messages = [], type }) => {
        if (!vigente(minha, s)) return;
        for (const m of messages) registrar(m, { historico: type !== 'notify' });
      });
      s.ev.on('messaging-history.set', ({ messages = [] }) => {
        if (!vigente(minha, s)) return;
        for (const m of messages) registrar(m, { historico: true });
      });
      s.ev.on('contacts.upsert', (lista = []) => {
        if (!vigente(minha, s)) return;
        for (const c of lista) {
          const id = resolverId(c?.id, c?.phoneNumber);
          const nome = c?.name ?? c?.notify;
          if (id && nome && chats.has(id)) chatDe(id, nome);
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

  async function limparSessao(porque) {
    geracao += 1;
    limparTimer();
    await fecharSocket();
    try {
      await apagarEmDisco();
    } catch (e) {
      log.error('[whatsapp] não consegui apagar a sessão do disco:', e.message);
    }
    auth = null;
    chats.clear();
    lidParaTelefone.clear();
    qr = null;
    perfil = { numero: null, nome: null };
    tentativas = 0;
    estado = 'desconectado';
    motivo = porque;
  }

  /** Começa a conexão (mostra o QR se ainda não há aparelho pareado). */
  async function conectar() {
    if (estado !== 'desconectado') return estadoAtual();
    if (motivo === 'sessao-ilegivel') await limparSessao(null); // sessão guardada não abre mais: começa do zero
    geracao += 1;
    tentativas = 0;
    motivo = null;
    iniciar(geracao, 0);
    return estadoAtual();
  }

  /** Sai do WhatsApp (some o aparelho da lista do celular) e apaga a sessão e as conversas do servidor. */
  async function desconectar() {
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
    if (estado === 'desconectado' && (await temSessaoGuardada())) await conectar();
  }

  async function encerrar() {
    geracao += 1;
    limparTimer();
    await fecharSocket();
  }

  // ───────── consultas ─────────
  function estadoAtual() {
    return { estado, motivo, qr, numero: perfil.numero, nome: perfil.nome, conversas: chats.size, naoLidas: naoLidasTotal() };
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
    c.naoLidas = 0;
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

  async function enviarPara(jid, texto) {
    reservarEnvio();
    const resp = await Promise.race([sock.sendMessage(jid, { text: texto }), new Promise((_, no) => setTimeout(() => no(new Error('tempo esgotado')), 20_000).unref?.())]).catch((e) => {
      log.error('[whatsapp] falha ao enviar:', e.message);
      throw new ErroHttp(502, 'ENVIO_FALHOU', 'Não foi possível enviar agora. Confira se o celular está com internet e tente de novo.');
    });
    const id = resolverId(jid);
    registrar({ key: { remoteJid: jid, fromMe: true, id: resp?.key?.id ?? `local-${agora()}-${Math.random().toString(36).slice(2, 8)}` }, message: { conversation: texto }, messageTimestamp: Math.floor(agora() / 1000) });
    return id;
  }

  /** Responde numa conversa que já existe. */
  async function enviar(id, texto) {
    exigirConectado();
    const c = chats.get(id);
    if (!c) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Conversa não encontrada.');
    await enviarPara(c.jid, texto);
    return conversa(id);
  }

  /** Primeira mensagem para um número (a abordagem do SDR). Confere se o número tem WhatsApp antes de enviar. */
  async function iniciarConversa(numero, texto) {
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
    const id = await enviarPara(achado.jid, texto);
    return { chatId: id };
  }

  /** O cartão da conversa para o número, se já existe uma. */
  const idPorNumero = (numero) => (chats.has(`${numero}-s`) ? `${numero}-s` : null);

  return { estado: estadoAtual, conectar, desconectar, retomar, encerrar, conversas, conversa, marcarLida, enviar, iniciarConversa, idPorNumero };
}
