// Ligações pelo painel (Twilio): regras de número, estados e resultados usados por front e servidor.
// O servidor decide tudo (número, limites, status); o navegador só usa isto para mostrar e para esconder o que não vale.
import { chaveZap } from './zap.js';

export const LIMITES_LIGACAO = Object.freeze({ nota: 300, maxSegundos: 3600, tempoChamandoSeg: 40, validadeTokenSeg: 3600, preparoSeg: 120 });

// DDDs que existem no Brasil. Qualquer outro código (e qualquer país que não seja o Brasil) é recusado: protege a conta contra fraude de tarifa.
const DDDS = new Set([
  ...'11 12 13 14 15 16 17 18 19 21 22 24 27 28 31 32 33 34 35 37 38 41 42 43 44 45 46 47 48 49 51 53 54 55 61 62 63 64 65 66 67 68 69 71 73 74 75 77 79 81 82 83 84 85 86 87 88 89 91 92 93 94 95 96 97 98 99'.split(' '),
]);

/**
 * Número brasileiro que dá para ligar: celular (DDD + 9 + 8 dígitos) ou fixo (DDD + 2 a 5 + 7 dígitos).
 * Devolve `{ e164: '+5511999998888', digitos: '5511999998888' }` ou null (internacional, curto demais, DDD inexistente, 0800, LID do WhatsApp…).
 */
export function numeroParaLigar(entrada) {
  const d = chaveZap(entrada);
  const m = /^55(\d{2})(9\d{8}|[2-5]\d{7})$/.exec(d);
  if (!m || !DDDS.has(m[1])) return null;
  return { e164: `+${d}`, digitos: d };
}

/** O primeiro telefone da lista (WhatsApp antes do fixo, na ordem recebida) que dá para ligar. Mesma regra no servidor e na tela. */
export const telefoneParaLigar = (...telefones) => telefones.find((t) => t && numeroParaLigar(t)) ?? null;

/** O que a pessoa registra depois da ligação. */
export const RESULTADOS_LIGACAO = Object.freeze([
  { id: 'conversou', rotulo: 'Conversou' },
  { id: 'ligar-depois', rotulo: 'Pediu para ligar depois' },
  { id: 'caixa-postal', rotulo: 'Caixa postal' },
  { id: 'nao-atendeu', rotulo: 'Não atendeu' },
  { id: 'numero-errado', rotulo: 'Número errado' },
]);
export const IDS_RESULTADOS = Object.freeze(RESULTADOS_LIGACAO.map((r) => r.id));
export const rotuloResultado = (id) => RESULTADOS_LIGACAO.find((r) => r.id === id)?.rotulo ?? '';

/**
 * Estado de uma ligação no servidor:
 *  preparada → o painel pediu e ainda não conectou · chamando → a Twilio está discando · depois, o resultado da operadora.
 */
export const STATUS_LIGACAO = Object.freeze({
  preparada: 'Não conectou',
  chamando: 'Chamando',
  atendida: 'Atendida',
  'nao-atendida': 'Sem resposta',
  ocupado: 'Ocupado',
  cancelada: 'Cancelada',
  falhou: 'Falhou',
});
export const IDS_STATUS_LIGACAO = Object.freeze(Object.keys(STATUS_LIGACAO));

/**
 * O que dizer à pessoa quando a ligação NÃO completou (o servidor sabe o desfecho pelo aviso da Twilio; o painel só mostra).
 * "Falhou" é o caso da conta de teste (trial) ligando para um número não verificado: a Twilio fala em inglês e derruba a chamada.
 */
export const DICA_STATUS_LIGACAO = Object.freeze({
  falhou: 'A operadora não completou a ligação. Causas mais comuns: o número de origem (caller ID) não está cadastrado na conta da Twilio; conta de teste (trial) ligando para um número que não está nos números verificados; ou o Brasil não está liberado em Voice → Settings → Geo permissions.',
  ocupado: 'O número está ocupado. Tente de novo em alguns minutos.',
  'nao-atendida': 'Ninguém atendeu (sem resposta). Tente de novo mais tarde ou registre como "Não atendeu".',
  cancelada: 'A chamada foi cancelada antes de ser atendida.',
});

/** O que a Twilio chama de DialCallStatus → nosso status. Qualquer valor desconhecido vira "falhou". */
export const STATUS_DA_TWILIO = Object.freeze({ completed: 'atendida', 'no-answer': 'nao-atendida', busy: 'ocupado', canceled: 'cancelada', failed: 'falhou' });

/** 75 → "1:15"; 3725 → "1:02:05". */
export function formatarDuracao(segundos) {
  const s = Math.max(0, Math.floor(Number(segundos) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** "(11) 99999-8888" — para mostrar na tela e nas anotações do cliente. */
export function formatarTelefone(digitos) {
  const m = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(String(digitos ?? '').replace(/\D/g, ''));
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : String(digitos ?? '');
}
