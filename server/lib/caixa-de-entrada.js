// Caixa de entrada dos atendimentos automáticos do WhatsApp. É a parte "mecânica" que todo atendimento precisa e que não pode
// variar de um para outro (por isso fica num lugar só):
//  · mensagem repetida (mesmo id) nunca é tratada duas vezes;
//  · mensagem velha demais (chegou na reconexão) é ignorada;
//  · a resposta não sai na hora: espera de 3 a 5 s (e mostra "digitando…"); o que chegar durante a espera entra na MESMA resposta;
//  · se o cliente está DIGITANDO ou GRAVANDO ÁUDIO (presença do WhatsApp), espera ele terminar (até um teto) e só então responde, tudo numa mensagem só;
//  · se ele recomeça a escrever enquanto a IA pensa, o atendimento devolve a mensagem à caixa (`cederSeEscrevendo`) e responde tudo junto depois;
//  · áudio: a Caju não ouve áudio; quem manda SÓ áudio recebe, uma vez, a explicação honesta (e como pedir para parar);
//  · uma conversa nunca é processada em paralelo (fila por conversa) e uma falha numa conversa nunca derruba as outras.
// Quem decide O QUE responder é o `processar` de cada atendimento; `aceita` diz se a mensagem é com ele (síncrono, de propósito:
// a ordem em que as mensagens chegam é a ordem em que o atendimento as vê).

export const ESPERA_MIN_MS = 3_000; // a resposta nunca sai antes disto…
export const ESPERA_MAX_MS = 5_000; // …nem depois disto (contado a partir da primeira mensagem do lote)
const IDADE_MAX_MSG_MS = 120_000;
const MAX_VISTAS = 2000;
const MAX_TEXTO_LOTE = 600;
const REAVALIA_MS = 1_500; // de quanto em quanto tempo olha se o cliente ainda está escrevendo
const ESPERA_TOTAL_MAX_MS = 150_000; // nunca segura uma resposta por mais que isto (presença que "trava" não pode calar o atendimento)
const MAX_DEVOLUCOES = 3; // quantas vezes a mesma conversa pode ser adiada porque o cliente continuou escrevendo
const EQUIPE_RESPONDEU_MS = 15 * 60_000;
const AVISOS_AUDIO_POR_HORA = 2;
export const MENSAGEM_AUDIO = 'Recebi o seu áudio 🙂 Mas por aqui eu ainda não consigo ouvir áudios. Pode me escrever o que você quis dizer? Se preferir que eu não escreva mais, é só digitar "pare".';

/** Espera sorteada entre o mínimo e o máximo, inclusive os dois (sortear() ∈ [0, 1)). */
export const esperaSorteada = (sortear) => ESPERA_MIN_MS + Math.floor(sortear() * (ESPERA_MAX_MS - ESPERA_MIN_MS + 1));

export function criarCaixaDeEntrada({ nome, whatsapp, processar, aceita = () => true, agora, agendar, sortear, log = console }) {
  const lotes = new Map(); // chatId → { textos[], audios, numero, desde }
  const devolucoes = new Map(); // chatId → vezes seguidas em que a resposta foi adiada
  const avisosAudio = new Map(); // chatId → instantes dos avisos de áudio da última hora
  const filas = new Map(); // chatId → promessa
  const vistas = new Set(); // ids de mensagens já tratadas

  const escrevendo = (chatId) => {
    try {
      return whatsapp.escrevendo?.(chatId) ?? null;
    } catch {
      return null;
    }
  };

  /** Quem manda só áudio: a pessoa da equipe que já respondeu por aqui tem prioridade; no máximo 2 avisos por hora. */
  async function avisarAudio(chatId) {
    try {
      const conv = whatsapp.conversa(chatId);
      if (conv.mensagens.some((m) => m.deMim && !m.auto && m.em > agora() - EQUIPE_RESPONDEU_MS)) return;
    } catch {
      return;
    }
    const t = agora();
    const recentes = (avisosAudio.get(chatId) ?? []).filter((x) => x > t - 3_600_000);
    if (recentes.length >= AVISOS_AUDIO_POR_HORA) return;
    avisosAudio.set(chatId, [...recentes, t]);
    await whatsapp.responder(chatId, MENSAGEM_AUDIO);
  }

  function processarLote(chatId) {
    const lote = lotes.get(chatId);
    if (!lote) return undefined;
    // o cliente ainda está digitando ou gravando áudio: espera ele terminar (até o teto) para responder tudo de uma vez
    if (escrevendo(chatId) && agora() - lote.desde < ESPERA_TOTAL_MAX_MS) {
      agendar(() => processarLote(chatId), REAVALIA_MS);
      return undefined;
    }
    lotes.delete(chatId);
    const texto = lote.textos.join(' ').slice(0, MAX_TEXTO_LOTE);
    const anterior = filas.get(chatId) ?? Promise.resolve();
    const fila = anterior
      .then(() => (texto ? processar(chatId, lote.numero, texto) : lote.audios ? avisarAudio(chatId) : undefined))
      .catch((erro) => log.error(`[${nome}] falha ao atender ${chatId}:`, erro.message))
      .finally(() => {
        if (filas.get(chatId) === fila) filas.delete(chatId);
      });
    filas.set(chatId, fila);
    return fila;
  }

  /** Chamado a cada mensagem NOVA (texto ou áudio) recebida. Não responde na hora: agenda a resposta. */
  function receber({ chatId, numero, texto, msgId, em, audio = false }) {
    if (!numero || typeof texto !== 'string') return;
    if (vistas.has(msgId)) return; // o WhatsApp reenviou a mesma mensagem
    vistas.add(msgId);
    if (vistas.size > MAX_VISTAS) vistas.delete(vistas.values().next().value);
    if (agora() - em > IDADE_MAX_MSG_MS) return;
    if (!aceita({ chatId, numero, texto, audio })) return;
    whatsapp.acompanhar?.(chatId); // pede ao WhatsApp o "digitando…/gravando áudio…" desta conversa

    const lote = lotes.get(chatId);
    if (lote) {
      if (audio) lote.audios += 1;
      else lote.textos.push(texto); // chegou durante a espera: entra na MESMA resposta
      return;
    }
    lotes.set(chatId, { textos: audio ? [] : [texto], audios: audio ? 1 : 0, numero, desde: agora() });
    whatsapp.digitando(chatId).catch(() => {});
    agendar(() => processarLote(chatId), esperaSorteada(sortear));
  }

  /**
   * O atendimento chama isto DEPOIS de pensar e ANTES de agir: se o cliente mandou mais alguma coisa (ou está escrevendo/gravando) enquanto isso,
   * a mensagem que estava sendo atendida volta para a frente da caixa e tudo sai junto, numa resposta só. Devolve true quando adiou
   * (o atendimento deve parar sem enviar nada). Depois de algumas devoluções seguidas responde mesmo assim (ninguém fica sem resposta).
   */
  function cederSeEscrevendo(chatId, numero, texto) {
    if (!lotes.has(chatId) && !escrevendo(chatId)) {
      devolucoes.delete(chatId);
      return false;
    }
    const n = (devolucoes.get(chatId) ?? 0) + 1;
    if (n > MAX_DEVOLUCOES) {
      devolucoes.delete(chatId);
      return false;
    }
    devolucoes.set(chatId, n);
    const lote = lotes.get(chatId);
    if (lote) lote.textos.unshift(texto);
    else {
      lotes.set(chatId, { textos: [texto], audios: 0, numero, desde: agora() });
      agendar(() => processarLote(chatId), REAVALIA_MS);
    }
    return true;
  }

  return { receber, cederSeEscrevendo, aguardar: () => Promise.all([...filas.values()]), pendente: (chatId) => lotes.has(chatId) || filas.has(chatId) };
}
