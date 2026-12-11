// Lembretes de reunião: quando avisar o cliente (e-mail + WhatsApp). Fonte única: o servidor decide o que enviar e o painel só mostra.
// Cada lembrete vale numa janela curta ao redor do horário (a tolerância cobre uma queda rápida do servidor). Passou da janela,
// o lembrete NUNCA é enviado depois: "faltam 3 horas" dito a 40 minutos da reunião confundiria o cliente.

export const LEMBRETES = Object.freeze([
  { id: '3h', minutos: 180, tolerancia: 15, rotulo: '3 horas' },
  { id: '1h', minutos: 60, tolerancia: 15, rotulo: '1 hora' },
  { id: '20min', minutos: 20, tolerancia: 10, rotulo: '20 minutos' },
]);
export const IDS_LEMBRETES = Object.freeze(LEMBRETES.map((l) => l.id));
export const CANAIS_LEMBRETE = Object.freeze(['email', 'whatsapp']);
export const MAX_TENTATIVAS_LEMBRETE = 5;

/** Tempo que falta (em minutos) → qual lembrete está na hora de sair, ou null. As janelas não se sobrepõem. */
export function lembreteDevido(restanteMin) {
  if (!Number.isFinite(restanteMin)) return null;
  return LEMBRETES.find((l) => restanteMin <= l.minutos && restanteMin > l.minutos - l.tolerancia) ?? null;
}

/** "cerca de 3 horas", "cerca de 1 hora" ou "18 minutos" (o de 20 min usa o tempo real que falta). */
export function quandoFalta(tipo, restanteMin) {
  if (tipo === '3h') return 'cerca de 3 horas';
  if (tipo === '1h') return 'cerca de 1 hora';
  const n = Math.min(20, Math.max(1, Math.ceil(restanteMin)));
  return n === 1 ? '1 minuto' : `${n} minutos`;
}
