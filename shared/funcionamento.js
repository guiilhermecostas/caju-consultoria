// Horário de funcionamento das empresas do SDR ("está aberta?"). Fonte única do front e do servidor.
// O horário vem de uma IA lendo a web (ficha do Google, Instagram, site), então ele é tratado como dado não confiável:
// `normalizarHorarios` só deixa passar o formato estrito abaixo; o resto vira "não sei" (null).
//   horarios = { seg: '09:00-12:00,14:00-18:00', ter: '24h', dom: 'fechado', sab: null, ... }  (null = o dia não foi encontrado)
// Tudo é medido no relógio de São Paulo (como a agenda), nunca no fuso do aparelho. Não considera feriados.
import { AGENDA } from './opcoes.js';

export const DIAS = Object.freeze(['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab']);
export const ROTULO_DIA = Object.freeze({ dom: 'domingo', seg: 'segunda', ter: 'terça', qua: 'quarta', qui: 'quinta', sex: 'sexta', sab: 'sábado' });
const ABREV_DIA = Object.freeze({ dom: 'dom', seg: 'seg', ter: 'ter', qua: 'qua', qui: 'qui', sex: 'sex', sab: 'sáb' });

/** Opções do filtro "Funcionamento". `qualquer` = sem restrição. */
export const FILTROS_FUNCIONAMENTO = Object.freeze([
  { id: 'qualquer', rotulo: 'Tanto faz' },
  { id: 'agora', rotulo: 'Aberta agora' },
  { id: 'hoje', rotulo: 'Aberta hoje' },
  { id: 'sabado', rotulo: 'Aberta no sábado' },
  { id: 'domingo', rotulo: 'Aberta no domingo' },
]);
export const IDS_FUNCIONAMENTO = Object.freeze(FILTROS_FUNCIONAMENTO.map((f) => f.id));
const DIA_DO_FILTRO = { sabado: 'sab', domingo: 'dom' };

const MAX_FAIXAS = 4;
const doisDigitos = (n) => String(n).padStart(2, '0');
const hhmm = (min) => `${doisDigitos(Math.floor(min / 60))}:${doisDigitos(min % 60)}`;

/** Um dia escrito "do jeito da web" → 'fechado' | '24h' | 'HH:MM-HH:MM[,HH:MM-HH:MM…]' | null (não deu para entender). */
export function normalizarDia(bruto) {
  if (bruto == null) return null;
  const t = String(bruto)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .slice(0, 120);
  if (!t.trim()) return null;
  if (/fechad|nao abre|sem expediente/.test(t)) return 'fechado';
  if (/24\s*h|24\s*horas|\b0?0:00\s*-\s*24:00/.test(t)) return '24h';
  const faixas = [];
  const re = /(\d{1,2})(?:\s*[:h]\s*(\d{2}))?\s*h?\s*(?:-|–|—|as|a|ate|ao)\s*(\d{1,2})(?:\s*[:h]\s*(\d{2}))?/g;
  for (const m of t.matchAll(re)) {
    const [h1, m1, h2, m2] = [Number(m[1]), Number(m[2] ?? 0), Number(m[3]), Number(m[4] ?? 0)];
    if (h1 > 23 || h2 > 24 || m1 > 59 || m2 > 59 || (h2 === 24 && m2 > 0)) continue;
    const ini = h1 * 60 + m1;
    const fim = h2 * 60 + m2;
    if (ini === fim) continue;
    faixas.push(`${hhmm(ini)}-${h2 === 24 ? '24:00' : hhmm(fim)}`);
    if (faixas.length >= MAX_FAIXAS) break;
  }
  return faixas.length ? faixas.join(',') : null;
}

const FORMATO_DIA = /^(?:fechado|24h|\d{2}:\d{2}-\d{2}:\d{2}(?:,\d{2}:\d{2}-\d{2}:\d{2}){0,3})$/;

/** Objeto qualquer (vindo da IA) → horários no formato estrito, ou null se nenhum dia foi entendido. Chaves e valores desconhecidos somem. */
export function normalizarHorarios(bruto) {
  if (!bruto || typeof bruto !== 'object' || Array.isArray(bruto)) return null;
  const saida = {};
  let algum = false;
  for (const dia of DIAS) {
    const v = Object.hasOwn(bruto, dia) && typeof bruto[dia] === 'string' ? normalizarDia(bruto[dia]) : null;
    saida[dia] = v && FORMATO_DIA.test(v) ? v : null;
    if (saida[dia]) algum = true;
  }
  return algum ? saida : null;
}

const faixasDe = (valor) =>
  valor
    .split(',')
    .map((f) => f.split('-').map((h) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3, 5))))
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b));

const formatoRelogio = new Intl.DateTimeFormat('en-US', { timeZone: AGENDA.fuso, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const INDICE = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Dia da semana (0 = domingo) e minutos desde a meia-noite, no relógio de São Paulo. */
export function relogioSP(agora = new Date()) {
  const p = Object.fromEntries(formatoRelogio.formatToParts(agora).map((x) => [x.type, x.value]));
  return { dia: INDICE[p.weekday] ?? 0, minutos: Number(p.hour) * 60 + Number(p.minute) };
}

/**
 * Situação no momento `agora`. `agoraAberta` e `hoje` são true / false / null (null = o horário não diz).
 *  · agoraAberta: está aberta neste minuto (considera quem fecha depois da meia-noite, como bares)
 *  · hoje: abre em algum momento hoje
 *  · abre / fecha: próximo horário de hoje (para o texto)
 */
export function statusFuncionamento(horarios, agora = new Date()) {
  const vazio = { sabe: false, agoraAberta: null, hoje: null, abre: null, fecha: null };
  if (!horarios) return vazio;
  const { dia, minutos } = relogioSP(agora);
  const hoje = horarios[DIAS[dia]];
  const ontem = horarios[DIAS[(dia + 6) % 7]];
  const sabe = DIAS.some((d) => horarios[d]);
  if (!sabe) return vazio;

  // Ainda aberta por causa do expediente de ontem que passou da meia-noite (ex.: 18:00-02:00).
  let aberta = null;
  let fecha = null;
  if (ontem && ontem !== 'fechado' && ontem !== '24h') {
    for (const [a, b] of faixasDe(ontem)) if (b <= a && minutos < b) {
      aberta = true;
      fecha = hhmm(b);
    }
  }
  let abre = null;
  if (hoje === 'fechado') {
    aberta ??= false;
  } else if (hoje === '24h') {
    aberta = true;
  } else if (hoje) {
    for (const [a, b] of faixasDe(hoje)) {
      const cruza = b <= a;
      if (minutos >= a && (cruza || minutos < b)) {
        aberta = true;
        fecha = hhmm(b);
      } else if (minutos < a && (abre == null || a < abre)) abre = a;
    }
    aberta ??= false;
  }
  return {
    sabe: true,
    agoraAberta: aberta,
    hoje: hoje ? hoje !== 'fechado' : aberta === true ? true : null,
    abre: abre == null ? null : hhmm(abre),
    fecha,
  };
}

/** Abre em algum momento neste dia da semana (`dia` = 'sab', 'dom'…)? true / false / null (dia não informado). */
export function abreNoDia(horarios, dia) {
  const v = horarios?.[dia];
  if (!v) return null;
  return v !== 'fechado';
}

/**
 * A empresa passa no filtro de funcionamento? `filtro` = id de FILTROS_FUNCIONAMENTO. Sem informação o suficiente (null):
 * passa só se `incluirSemHorario` estiver ligado.
 */
export function passaFuncionamento(horarios, filtro, incluirSemHorario, agora = new Date()) {
  if (!filtro || filtro === 'qualquer' || !IDS_FUNCIONAMENTO.includes(filtro)) return true;
  let r;
  if (filtro === 'agora') r = statusFuncionamento(horarios, agora).agoraAberta;
  else if (filtro === 'hoje') r = statusFuncionamento(horarios, agora).hoje;
  else r = abreNoDia(horarios, DIA_DO_FILTRO[filtro]);
  return r == null ? !!incluirSemHorario : r;
}

/** Texto curto do cartão: "Aberta agora · fecha às 18:00", "Fechada agora · abre às 09:00", "Fechada hoje", "Horário não encontrado". */
export function descreverFuncionamento(horarios, agora = new Date()) {
  const s = statusFuncionamento(horarios, agora);
  if (!s.sabe) return { tipo: 'desconhecido', texto: 'Horário não encontrado' };
  if (s.agoraAberta === true) return { tipo: 'aberta', texto: s.fecha ? `Aberta agora · fecha às ${s.fecha}` : 'Aberta agora' };
  if (s.hoje === false) return { tipo: 'fechada', texto: 'Fechada hoje' };
  if (s.abre) return { tipo: 'fechada', texto: `Fechada agora · abre às ${s.abre}` };
  if (s.agoraAberta === false) return { tipo: 'fechada', texto: 'Já fechou por hoje' };
  return { tipo: 'desconhecido', texto: 'Horário de hoje não encontrado' };
}

/** "seg 09:00-18:00 · ter 09:00-18:00 · … · dom fechado" (só os dias conhecidos), para o balão de detalhes. */
export function resumoDaSemana(horarios) {
  if (!horarios) return '';
  const ordem = ['seg', 'ter', 'qua', 'qui', 'sex', 'sab', 'dom'];
  return ordem
    .filter((d) => horarios[d])
    .map((d) => `${ABREV_DIA[d]} ${horarios[d] === '24h' ? '24 horas' : horarios[d].replace(/,/g, ' e ')}`)
    .join(' · ');
}
