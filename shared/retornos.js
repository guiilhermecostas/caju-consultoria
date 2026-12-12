// Retornos do CRM ("ligar de novo ao cliente neste dia e horário"): limites e regras de tempo usados por front e servidor.
// Tudo é medido no relógio de São Paulo (a mesma regra da agenda), nunca no fuso do aparelho.
import { AGENDA } from './opcoes.js';

export const LIMITES_RETORNO = Object.freeze({ nota: 300, pendentesPorLead: 20, pendentes: 2000, diasAFrente: 366, feitosMostrados: 50 });
/** Aviso automático: sai 5 min ANTES do horário (dá tempo de abrir o cliente) e nunca depois de 30 min de atraso (aviso velho só atrapalha). */
export const AVISO_RETORNO = Object.freeze({ antesMin: 5, atrasoMaxMin: 30 });
export const SITUACOES_RETORNO = Object.freeze(['atrasado', 'hoje', 'proximo', 'feito']);

const formato = new Intl.DateTimeFormat('en-CA', { timeZone: AGENDA.fuso, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const DIAS = ['dom.', 'seg.', 'ter.', 'qua.', 'qui.', 'sex.', 'sáb.'];

/** Instante (ISO) → { data: 'AAAA-MM-DD', hora: 'HH:MM' } no relógio de São Paulo. */
export function partesSP(iso) {
  const p = Object.fromEntries(formato.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { data: `${p.year}-${p.month}-${p.day}`, hora: `${p.hour}:${p.minute}` };
}

const diaNumero = (data) => {
  const [a, m, d] = data.split('-').map(Number);
  return Date.UTC(a, m - 1, d) / 86_400_000;
};

/**
 * 'feito' · 'atrasado' (o horário já passou e ninguém ligou) · 'hoje' (ainda vai chegar hoje) · 'proximo'.
 * `agoraIso` vem do relógio do servidor; o navegador usa o `agora` que o servidor devolveu junto com a lista.
 */
export function situacaoRetorno(quandoIso, agoraIso, feitoEm = null) {
  if (feitoEm) return 'feito';
  if (new Date(quandoIso).getTime() <= new Date(agoraIso).getTime()) return 'atrasado';
  return partesSP(quandoIso).data === partesSP(agoraIso).data ? 'hoje' : 'proximo';
}

/** "hoje às 15:00", "amanhã às 09:30", "ontem às 16:00", "ter., 15/12 às 09:30" (com o ano se for outro ano). */
export function rotuloQuando(quandoIso, agoraIso) {
  const q = partesSP(quandoIso);
  const hoje = partesSP(agoraIso).data;
  const diff = diaNumero(q.data) - diaNumero(hoje);
  if (diff === 0) return `hoje às ${q.hora}`;
  if (diff === 1) return `amanhã às ${q.hora}`;
  if (diff === -1) return `ontem às ${q.hora}`;
  const [a, m, d] = q.data.split('-');
  const dia = DIAS[new Date(Date.UTC(+a, +m - 1, +d)).getUTCDay()];
  return `${dia}, ${d}/${m}${a === hoje.slice(0, 4) ? '' : `/${a}`} às ${q.hora}`;
}

const somarDiasData = (data, n) => {
  const [a, m, d] = data.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10);
};

/**
 * Horários prontos para marcar com um toque, sempre no futuro e no relógio de São Paulo:
 * daqui a 1 hora (arredondado para 5 min), amanhã 09:00 e 14:00, daqui a 3 dias e a próxima segunda.
 */
export function atalhosRetorno(agoraIso) {
  const agoraMs = new Date(agoraIso).getTime();
  const hoje = partesSP(agoraIso).data;
  const emUmaHora = partesSP(new Date(Math.ceil((agoraMs + 3_600_000) / 300_000) * 300_000).toISOString());
  const diaSemana = new Date(`${hoje}T12:00:00Z`).getUTCDay(); // 0 = domingo
  const ateSegunda = ((8 - diaSemana) % 7) || 7;
  return [
    { rotulo: 'Em 1 hora', ...emUmaHora },
    { rotulo: 'Amanhã 09:00', data: somarDiasData(hoje, 1), hora: '09:00' },
    { rotulo: 'Amanhã 14:00', data: somarDiasData(hoje, 1), hora: '14:00' },
    { rotulo: 'Em 3 dias', data: somarDiasData(hoje, 3), hora: '09:00' },
    { rotulo: 'Próxima segunda', data: somarDiasData(hoje, ateSegunda), hora: '09:00' },
  ];
}
