// Janelas de retorno (quando a equipe liga de volta para o cliente). Funções PURAS: quem chama busca no banco o que está
// ocupado e passa para cá; aqui só se decide o que está livre. As janelas são as da agenda (de 30 em 30 min, 09:00 a 17:30,
// no relógio de São Paulo). Uma janela está ocupada quando
//  · a mesma pessoa já tem outro retorno naquele bloco de 30 min; ou
//  · há uma reunião marcada que encosta nela (duas de 30 min se sobrepõem quando os começos distam menos de 30 min).
import { AGENDA, PROSPECCAO } from '../../shared/opcoes.js';
import { hojeSP, horariosDoDia, localParaUtc, somarDias } from './tempo.js';

const BLOCO_MS = AGENDA.duracaoMin * 60_000;
const MIN_MS = 60_000;

/**
 * Todas as janelas LIVRES, da mais próxima para a mais distante.
 * `retornosMs`: começos (ms) dos retornos pendentes da pessoa; `reunioesMs`: começos (ms) das reuniões confirmadas.
 */
export function janelasLivres({ agora, retornosMs = [], reunioesMs = [], antecedenciaMin = PROSPECCAO.antecedenciaMin, diasAFrente = PROSPECCAO.diasAFrente }) {
  const agoraMs = +agora;
  const minimo = agoraMs + antecedenciaMin * MIN_MS;
  const blocosDeRetorno = new Set(retornosMs.map((r) => Math.floor(r / BLOCO_MS) * BLOCO_MS));
  const hoje = hojeSP(agora);
  const horas = horariosDoDia();
  const livres = [];
  for (let i = 0; i <= diasAFrente; i++) {
    const data = somarDias(hoje, i);
    for (const hora of horas) {
      const ms = +localParaUtc(data, hora);
      if (ms < minimo) continue;
      if (blocosDeRetorno.has(ms)) continue;
      if (reunioesMs.some((r) => Math.abs(r - ms) < BLOCO_MS)) continue;
      livres.push({ data, hora, ms });
    }
  }
  return livres;
}

/** Esta janela (dia + hora) está na lista de livres? */
export const estaLivre = (livres, data, hora) => livres.some((j) => j.data === data && j.hora === hora);

/** As `n` primeiras janelas livres que começam depois de `depoisDeMs` (por padrão, as próximas de agora). */
export const proximasJanelas = (livres, n = 2, depoisDeMs = -Infinity) => livres.filter((j) => j.ms > depoisDeMs).slice(0, n);

/**
 * Para um horário que não dá: a janela livre mais perto ANTES e a mais perto DEPOIS dele (qualquer dia). Se só existe de um lado
 * (ex.: pediu para daqui a 5 minutos), devolve as duas mais próximas desse lado. Pode devolver 0, 1 ou 2.
 */
export function vizinhasDe(livres, data, hora) {
  const alvo = +localParaUtc(data, hora);
  const antes = livres.filter((j) => j.ms < alvo);
  const depois = livres.filter((j) => j.ms > alvo);
  let escolhidas;
  if (antes.length && depois.length) escolhidas = [antes.at(-1), depois[0]];
  else escolhidas = (antes.length ? antes.slice(-2) : depois.slice(0, 2));
  return escolhidas.sort((a, b) => a.ms - b.ms);
}

/** Janelas livres de um dia, na ordem. */
export const livresDoDia = (livres, data) => livres.filter((j) => j.data === data);

/** Até 2 janelas livres do dia no período (manhã até 11:59 · tarde 12:00–17:59), espalhadas (a primeira e uma mais adiante). */
export function janelasDoPeriodo(livres, data, periodo) {
  const doPeriodo = livresDoDia(livres, data).filter((j) => (periodo === 'manha' ? j.hora < '12:00' : periodo === 'tarde' ? j.hora >= '12:00' : false));
  if (doPeriodo.length <= 2) return doPeriodo;
  return [doPeriodo[0], doPeriodo[Math.min(doPeriodo.length - 1, Math.ceil(doPeriodo.length / 2))]];
}
