// Caixa de entrada dos atendimentos automáticos do WhatsApp. É a parte "mecânica" que todo atendimento precisa e que não pode
// variar de um para outro (por isso fica num lugar só):
//  · mensagem repetida (mesmo id) nunca é tratada duas vezes;
//  · mensagem velha demais (chegou na reconexão) é ignorada;
//  · a resposta não sai na hora: espera de 3 a 5 s (e mostra "digitando…"); o que chegar durante a espera entra na MESMA resposta;
//  · uma conversa nunca é processada em paralelo (fila por conversa) e uma falha numa conversa nunca derruba as outras.
// Quem decide O QUE responder é o `processar` de cada atendimento; `aceita` diz se a mensagem é com ele (síncrono, de propósito:
// a ordem em que as mensagens chegam é a ordem em que o atendimento as vê).

export const ESPERA_MIN_MS = 3_000; // a resposta nunca sai antes disto…
export const ESPERA_MAX_MS = 5_000; // …nem depois disto (contado a partir da primeira mensagem do lote)
const IDADE_MAX_MSG_MS = 120_000;
const MAX_VISTAS = 2000;
const MAX_TEXTO_LOTE = 600;

/** Espera sorteada entre o mínimo e o máximo, inclusive os dois (sortear() ∈ [0, 1)). */
export const esperaSorteada = (sortear) => ESPERA_MIN_MS + Math.floor(sortear() * (ESPERA_MAX_MS - ESPERA_MIN_MS + 1));

export function criarCaixaDeEntrada({ nome, whatsapp, processar, aceita = () => true, agora, agendar, sortear, log = console }) {
  const lotes = new Map(); // chatId → { textos[], numero }
  const filas = new Map(); // chatId → promessa
  const vistas = new Set(); // ids de mensagens já tratadas

  function processarLote(chatId) {
    const lote = lotes.get(chatId);
    lotes.delete(chatId);
    if (!lote) return undefined;
    const texto = lote.textos.join(' ').slice(0, MAX_TEXTO_LOTE);
    const anterior = filas.get(chatId) ?? Promise.resolve();
    const fila = anterior
      .then(() => processar(chatId, lote.numero, texto))
      .catch((erro) => log.error(`[${nome}] falha ao atender ${chatId}:`, erro.message))
      .finally(() => {
        if (filas.get(chatId) === fila) filas.delete(chatId);
      });
    filas.set(chatId, fila);
    return fila;
  }

  /** Chamado a cada mensagem NOVA de texto recebida. Não responde na hora: agenda a resposta. */
  function receber({ chatId, numero, texto, msgId, em }) {
    if (!numero || typeof texto !== 'string') return;
    if (vistas.has(msgId)) return; // o WhatsApp reenviou a mesma mensagem
    vistas.add(msgId);
    if (vistas.size > MAX_VISTAS) vistas.delete(vistas.values().next().value);
    if (agora() - em > IDADE_MAX_MSG_MS) return;
    if (!aceita({ chatId, numero, texto })) return;

    const lote = lotes.get(chatId);
    if (lote) {
      lote.textos.push(texto); // chegou durante a espera: entra na MESMA resposta
      return;
    }
    lotes.set(chatId, { textos: [texto], numero });
    whatsapp.digitando(chatId).catch(() => {});
    agendar(() => processarLote(chatId), esperaSorteada(sortear));
  }

  return { receber, aguardar: () => Promise.all([...filas.values()]), pendente: (chatId) => lotes.has(chatId) || filas.has(chatId) };
}
