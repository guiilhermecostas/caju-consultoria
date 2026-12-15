// Áudios do Suporte (WhatsApp): limites que o navegador e o servidor respeitam (fonte única).
export const AUDIO_SUPORTE = Object.freeze({
  maxSegundos: 300, // gravar até 5 minutos
  maxBytesEnvio: 3_000_000, // o que o navegador pode mandar (WebM/Opus de 5 min tem ~1,2 MB)
  maxBytesGuardado: 4_000_000, // áudio recebido do cliente: acima disso não é guardado
  maxSegundosRecebido: 900, // áudio recebido do cliente: acima de 15 min não é guardado
  cacheItens: 24, // áudios recentes mantidos na memória do servidor (o resto vem do banco)
  cacheBytes: 48_000_000,
  ondas: 64, // barras da "onda" que o WhatsApp mostra (valores de 0 a 100)
});

/** `1:07` a partir de segundos. */
export function formatarSegundos(s) {
  const n = Math.max(0, Math.round(Number(s) || 0));
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
}
