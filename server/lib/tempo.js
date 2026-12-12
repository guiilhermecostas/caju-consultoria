// Tudo de data/hora da agenda. Regra de ouro: o servidor decide o que é "hoje" e quais horários existem,
// sempre no fuso de São Paulo, não importa o fuso do servidor nem do aparelho do cliente.
import { AGENDA, ENCAIXE } from '../../shared/opcoes.js';

const fmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: AGENDA.fuso,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function partes(data) {
  const p = Object.fromEntries(fmt.formatToParts(data).map((x) => [x.type, x.value]));
  return { a: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
}

const dois = (n) => String(n).padStart(2, '0');
const ymd = (a, m, d) => `${a}-${dois(m)}-${dois(d)}`;

/** Data de hoje em São Paulo, 'AAAA-MM-DD'. */
export function hojeSP(agora = new Date()) {
  const p = partes(agora);
  return ymd(p.a, p.m, p.d);
}

/** Soma dias a uma data 'AAAA-MM-DD' (calendário puro, sem fuso). */
export function somarDias(data, n) {
  const [a, m, d] = data.split('-').map(Number);
  const t = new Date(Date.UTC(a, m - 1, d + n));
  return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** Data 'AAAA-MM-DD' existe de verdade? (rejeita 2026-02-31) */
export function dataValida(data) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) return false;
  return somarDias(data, 0) === data;
}

// Diferença (minutos) entre o relógio de SP e o UTC naquele instante. Hoje é -180, mas calculamos
// para continuar certo se o Brasil voltar ao horário de verão.
function deslocamentoMin(instanteUtcMs) {
  const p = partes(new Date(instanteUtcMs));
  return (Date.UTC(p.a, p.m - 1, p.d, p.h, p.mi, p.s) - instanteUtcMs) / 60000;
}

/** 'AAAA-MM-DD' + 'HH:MM' no relógio de SP → Date (instante UTC real). */
export function localParaUtc(data, hora) {
  const [a, m, d] = data.split('-').map(Number);
  const [h, mi] = hora.split(':').map(Number);
  const ingenuo = Date.UTC(a, m - 1, d, h, mi);
  let utc = ingenuo - deslocamentoMin(ingenuo) * 60000;
  utc = ingenuo - deslocamentoMin(utc) * 60000; // segunda passada cobre a virada de horário
  return new Date(utc);
}

/** ['09:00', '09:30', ... '17:30'] */
export function horariosDoDia() {
  const lista = [];
  for (let min = AGENDA.horaInicio * 60; min + AGENDA.duracaoMin <= AGENDA.horaFim * 60; min += AGENDA.duracaoMin) {
    lista.push(`${dois(Math.floor(min / 60))}:${dois(min % 60)}`);
  }
  return lista;
}

/** Grade do ENCAIXE (painel): de 30 em 30 min, das 00:00 às 23:30 (qualquer minuto também vale: ver `horaExataValida`). */
export function horariosDoEncaixe() {
  const lista = [];
  for (let min = ENCAIXE.horaInicio * 60; min + AGENDA.duracaoMin <= ENCAIXE.horaFim * 60; min += AGENDA.duracaoMin) {
    lista.push(`${dois(Math.floor(min / 60))}:${dois(min % 60)}`);
  }
  return lista;
}

/** Hora digitada pelo painel: 'HH:MM' real (00:00 a 23:59), com 2 dígitos em cada parte. */
export const horaExataValida = (hora) => typeof hora === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(hora);

/** 'HH:MM' de um instante, no relógio de São Paulo. */
export const horaDoInstante = (instante) => formatarSP(instante, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Dias do encaixe: hoje (o mesmo dia vale) até hoje + 365 dias. */
export function diasDoEncaixe(agora = new Date()) {
  const hoje = hojeSP(agora);
  return Array.from({ length: ENCAIXE.diasAFrente + 1 }, (_, i) => somarDias(hoje, i));
}

/** Os 7 dias agendáveis: amanhã (D+1) até D+7. Hoje nunca entra. */
export function diasAgendaveis(agora = new Date()) {
  const hoje = hojeSP(agora);
  return Array.from({ length: AGENDA.diasAFrente }, (_, i) => somarDias(hoje, i + 1));
}

/** Formata um instante em SP, para e-mails e telas do admin. */
export function formatarSP(instante, opcoes) {
  return new Intl.DateTimeFormat('pt-BR', { timeZone: AGENDA.fuso, ...opcoes }).format(new Date(instante));
}

/** Hora cheia (0–23) agora em São Paulo. */
export function horaSP(agora = new Date()) {
  return partes(agora).h;
}

/** "bom dia" (5h–11h59) · "boa tarde" (12h–17h59) · "boa noite" (resto), no relógio de São Paulo. */
export function saudacaoSP(agora = new Date()) {
  const h = horaSP(agora);
  if (h >= 5 && h < 12) return 'bom dia';
  if (h >= 12 && h < 18) return 'boa tarde';
  return 'boa noite';
}
