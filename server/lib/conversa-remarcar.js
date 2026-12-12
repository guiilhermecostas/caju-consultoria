// Leitura do que o cliente escreve ao pedir para remarcar (português do Brasil). Funções PURAS: texto entra, dados saem.
// Nada aqui executa o texto, consulta banco ou chama IA: o que o cliente digita só é comparado com padrões fixos e vira
// no máximo uma data 'AAAA-MM-DD', uma hora 'HH:MM' ou um "sim/não". Texto estranho vira `null` e o atendimento passa para uma pessoa.
import { somarDias } from './tempo.js';

const MAX_TEXTO = 600; // mensagem maior que isso não é um "oi, pode ser às 15h?": nem é lida

/** Minúsculas, sem acento, sem emoji/pontuação solta, espaços simples. Mantém letras, números, ':' e '/'. */
export function normalizar(texto) {
  return String(texto ?? '')
    .slice(0, MAX_TEXTO)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9:/\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const SAUDACOES = /\b(bom dia|boa tarde|boa noite|ola|oi|opa|e ai)\b/g;
const semSaudacao = (t) => t.replace(SAUDACOES, ' ').replace(/\s+/g, ' ').trim();

// ───────── quer remarcar? ─────────
const PEDIDO_DE_REMARCAR = [
  /\b(re ?marc\w*|reagend\w*|desmarc\w*|adiar|adiamento|adiad\w*)\b/,
  /\b(mudar|trocar|alterar|passar|mover|transferir)\b.{0,25}\b(horario|hora|dia|data|reuniao|conversa|call|ligacao|chamada|encontro)\b/,
  /\b(outro|outra|novo|nova|diferente)\b.{0,12}\b(dia|horario|hora|data)\b/,
  /\b(marcar|agendar|fazer|ligar)\b.{0,20}\b(outro|outra|outro dia|outro horario|mais tarde|mais cedo|depois|amanha|semana que vem)\b/,
  /\bnao\b.{0,12}\b(vou|vai|consigo|conseguirei|posso|poderei|poderemos|da|dara|rola|vamos conseguir)\b.{0,12}\b(conseguir|poder|participar|comparecer|atender|estar|ir|ficar|falar|dar|nessa hora|nesse horario|nesse dia|hoje|amanha)\b/,
  /\bnao\b.{0,6}\b(consigo|posso|poderei)\b/,
  /\b(imprevisto|surgiu|apareceu)\b.{0,30}\b(compromisso|imprevisto|reuniao|coisa|problema|urgencia)\b/,
  /\b(compromisso|imprevisto|urgencia)\b/,
  /\bpode ser (outro|outra|mais tarde|mais cedo|depois|amanha|outro dia)\b/,
];
// Problemas de acesso ("não consigo entrar no link") NÃO são pedido de remarcação: quem responde é uma pessoa.
const PROBLEMA_DE_ACESSO = /\b(link|entrar|acessar|abrir|camera|audio|microfone|erro|travou|travando|carregar|senha|site|pagina)\b/;
// Querer cancelar / desistir também fica com uma pessoa (a equipe pode tentar reverter).
const PEDIDO_DE_CANCELAR = /\b(cancel\w*|desist\w*|nao tenho (mais )?interesse|nao quero (mais )?(a |o )?(reuniao|conversa|call|ligacao)|nao preciso mais)\b/;
// Quem quer falar com gente de verdade, ou pergunta se é robô: nunca insistimos no automático nem negamos.
const PEDIDO_DE_HUMANO = /\b(atendente|humano|pessoa de verdade|pessoa real|robo|bot|maquina|inteligencia artificial|falar com (alguem|uma pessoa|voces|o responsavel|a responsavel))\b/;

/** O cliente está pedindo para remarcar? (usado só para ABRIR o atendimento; depois dele, o estado da conversa manda). Quem chama checa antes humano/cancelar. */
export function querRemarcar(texto) {
  const t = normalizar(texto);
  if (!t || t.length < 4) return false;
  if (PROBLEMA_DE_ACESSO.test(t) && !/\b(remarc\w*|reagend\w*|desmarc\w*|adiar)\b/.test(t)) return false;
  return PEDIDO_DE_REMARCAR.some((r) => r.test(t));
}
export const querCancelar = (texto) => PEDIDO_DE_CANCELAR.test(normalizar(texto));
export const querHumano = (texto) => PEDIDO_DE_HUMANO.test(normalizar(texto));

// ───────── sim / não ─────────
const SIM = /^(sim|s|simm+|isso|isso mesmo|exato|pode|pode ser|pode sim|pode confirmar|pode marcar|confirmo|confirmado|confirma|confirmar|combinado|fechado|fechou|ok|okay|beleza|blz|perfeito|certo|certinho|claro|com certeza|positivo|bora|uhum|aham|ta bom|ta certo|ta otimo|tudo bem|de acordo|show|top|otimo|maravilha)\b/;
const NAO = /^(nao|n|nao quero|nao pode|negativo|melhor nao|nope|nunca|errado|nao e isso|nao era isso)\b/;

/** 'sim' | 'nao' | null. Só vale para respostas curtas: um parágrafo com "sim, mas..." não é um "sim". */
export function simOuNao(texto) {
  const t = semSaudacao(normalizar(texto));
  if (!t || t.split(' ').length > 6) return null;
  if (NAO.test(t)) return 'nao';
  if (/\b(mas|porem|so que|outro|outra|outros|outras|depois|antes|que horas|quando)\b/.test(t)) return null; // "pode ser outro horário" não é um "sim"
  if (SIM.test(t)) return 'sim';
  return null;
}

// ───────── dia e hora ─────────
const SEMANA = [
  ['domingo', 0],
  ['segunda', 1],
  ['terca', 2],
  ['quarta', 3],
  ['quinta', 4],
  ['sexta', 5],
  ['sabado', 6],
];
const dois = (n) => String(n).padStart(2, '0');
const diaDaSemana = (data) => new Date(`${data}T12:00:00Z`).getUTCDay();
const dataReal = (a, m, d) => {
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const t = new Date(Date.UTC(a, m - 1, d));
  return t.getUTCFullYear() === a && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${a}-${dois(m)}-${dois(d)}` : null;
};

/**
 * Procura um DIA no texto e o remove (para o que sobrar poder ser lido como hora). Devolve { data, resto } (data null se não achou).
 * `hoje` é 'AAAA-MM-DD' no relógio de São Paulo (quem chama decide; o texto nunca decide a data de hoje).
 */
function acharDia(t, hoje) {
  let m;
  if ((m = /\bdepois de amanha\b/.exec(t))) return { data: somarDias(hoje, 2), resto: t.replace(m[0], ' ') };
  if ((m = /\bamanha\b/.exec(t))) return { data: somarDias(hoje, 1), resto: t.replace(m[0], ' ') };
  if ((m = /\bhoje\b/.exec(t))) return { data: hoje, resto: t.replace(m[0], ' ') };

  // 15/12, 15/12/2026, 15-12 (hífen já virou espaço na normalização: só aceitamos a barra)
  if ((m = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?\b/.exec(t))) {
    const [ano] = hoje.split('-').map(Number);
    let a = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : ano;
    let data = dataReal(a, Number(m[2]), Number(m[1]));
    if (data && !m[3] && data < hoje) data = dataReal(a + 1, Number(m[2]), Number(m[1])); // "10/01" em dezembro = janeiro que vem
    return { data, resto: t.replace(m[0], ' '), invalida: !data };
  }
  // dia 15 / no dia 5
  if ((m = /\bdia (\d{1,2})\b(?!\s*(?::|h\b|horas?))/.exec(t))) {
    const [ano, mes] = hoje.split('-').map(Number);
    const d = Number(m[1]);
    let data = dataReal(ano, mes, d);
    if (!data || data < hoje) {
      const prox = mes === 12 ? [ano + 1, 1] : [ano, mes + 1];
      data = dataReal(prox[0], prox[1], d);
    }
    return { data, resto: t.replace(m[0], ' '), invalida: !data };
  }
  // dia da semana
  for (const [nome, alvo] of SEMANA) {
    const re = new RegExp(`\\b${nome}(?: feira)?\\b(?: que vem| da semana que vem| da proxima semana| proxima)?`);
    if ((m = re.exec(t))) {
      let falta = (alvo - diaDaSemana(hoje) + 7) % 7 || 7;
      let data = somarDias(hoje, falta);
      // "semana que vem": nunca antes da próxima segunda
      if (/\b(semana que vem|proxima semana|semana seguinte)\b/.test(t)) {
        const ateSegunda = (8 - diaDaSemana(hoje)) % 7 || 7;
        const segunda = somarDias(hoje, ateSegunda);
        if (data < segunda) data = somarDias(data, 7);
      }
      return { data, resto: t.replace(m[0], ' ').replace(/\b(semana que vem|proxima semana|semana seguinte)\b/, ' ') };
    }
  }
  return { data: null, resto: t };
}

/** Período do dia dito de forma solta ("de manhã", "à tarde", "à noite"). Depois de tirar "bom dia/boa tarde". */
const acharPeriodo = (t) => (/\b(manha|cedo)\b/.test(t) ? 'manha' : /\b(tarde)\b/.test(t) ? 'tarde' : /\b(noite)\b/.test(t) ? 'noite' : null);

/**
 * Procura uma HORA no texto. `soNumero` = a pessoa está respondendo só "que horas?": aceita "15", "3", "9 e meia".
 * Devolve 'HH:MM' ou null. Horas "soltas" de 1 a 8 viram tarde (horário comercial); 9 a 11, manhã; "da noite" soma 12.
 */
function acharHora(t, { soNumero = false } = {}) {
  const periodo = acharPeriodo(t);
  const ajustar = (h, min, explicito) => {
    if (h > 23 || min > 59) return null;
    if (explicito) return `${dois(h)}:${dois(min)}`; // "14h", "14:30": é exatamente isso
    if (periodo === 'tarde' || periodo === 'noite') {
      if (h >= 1 && h <= 11) h += 12;
    } else if (periodo === 'manha') {
      // "9 da manhã", "11 da manhã": já estão certas
    } else if (h >= 1 && h <= 7) {
      h += 12; // sem período: "às 3" é 15h (horário comercial)
    }
    return h > 23 ? null : `${dois(h)}:${dois(min)}`;
  };
  let m;
  if (/\bmeio ?dia\b/.test(t)) return '12:00';
  if ((m = /\b(\d{1,2})\s*(?::|h|hs|horas?)\s*(\d{2})?\b/.exec(t))) {
    const h = Number(m[1]);
    const min = m[2] ? Number(m[2]) : 0;
    // "14h" / "14:30" têm hora explícita; "3h da tarde" precisa do período para virar 15h
    const comPeriodo = (periodo === 'tarde' || periodo === 'noite') && h >= 1 && h <= 11;
    return ajustar(h, min, !comPeriodo && h >= 9);
  }
  if ((m = /\b(\d{1,2}) e (meia|(?:\d{2}))\b/.exec(t))) return ajustar(Number(m[1]), m[2] === 'meia' ? 30 : Number(m[2]), false);
  if ((m = /\b(?:as|a|para as|pras|umas|por volta das|por volta da) (\d{1,2})\b(?!\s*\/)/.exec(t))) return ajustar(Number(m[1]), 0, false);
  if ((m = /\b(\d{1,2}) da (manha|tarde|noite)\b/.exec(t))) return ajustar(Number(m[1]), 0, false);
  if (soNumero && (m = /^(\d{1,2})$/.exec(t))) return ajustar(Number(m[1]), 0, false);
  return null;
}

/**
 * O que o cliente disse sobre QUANDO. `hoje` = 'AAAA-MM-DD' (São Paulo). `esperaHora` = a conversa já fixou o dia e agora só falta a hora.
 * Devolve { data, hora, periodo, invalida }: cada campo é null se não foi dito. `invalida` = falou uma data que não existe ("31/02").
 */
export function lerQuando(texto, hoje, { esperaHora = false } = {}) {
  const t0 = semSaudacao(normalizar(texto));
  if (!t0) return { data: null, hora: null, periodo: null, invalida: false };
  const { data, resto, invalida = false } = acharDia(t0, hoje);
  const hora = acharHora(resto, { soNumero: esperaHora || data !== null });
  // "tarde" em "boa tarde" já saiu em semSaudacao; o que sobrar é período de verdade
  return { data, hora, periodo: hora ? null : acharPeriodo(resto), invalida };
}

// ───────── "não posso hoje, pode ser quinta?" ─────────
const NEGACAO = /\b(nao|nunca|impossivel|jamais)\b/;
const CONECTIVO = /\b(mas|porem|so que|pode ser|que tal|prefiro|prefere|melhor|seria|ficaria|vamos de|vamos para|vamos pra|marca para|marca pra|marcar para|marcar pra|remarca para|remarca pra|remarcar para|remarcar pra|troca para|troca pra)\b/g;

/**
 * Parte do texto que diz o que a pessoa QUER (e não o que ela não pode). Sem negação, é o texto todo.
 * Com negação ("não posso hoje"), só vale o que vem depois de "mas / pode ser / que tal / melhor…"; se não houver, nada
 * ("não posso hoje" não significa "quero hoje": o atendimento pergunta qual dia fica bom).
 */
export function parteAfirmativa(texto) {
  const t = normalizar(texto);
  if (!NEGACAO.test(t)) return t;
  let ultimo = null;
  for (const m of t.matchAll(CONECTIVO)) ultimo = m;
  return ultimo ? t.slice(ultimo.index + ultimo[0].length).trim() : '';
}

// ───────── escolher entre as opções oferecidas ─────────
/**
 * Entre as opções `[{ data, hora }, ...]` que oferecemos, qual a pessoa escolheu? Devolve o ÍNDICE ou -1.
 * Entende "1", "2", "a primeira", "a segunda opção", "o das 15h", "15:30", "o de antes", "mais tarde".
 * Outra hora (que não é nenhuma das oferecidas) ou outro dia: -1 (quem chama trata como um pedido novo).
 */
export function escolherOpcao(texto, opcoes, hoje) {
  const t = semSaudacao(normalizar(texto));
  if (!t || !opcoes?.length) return -1;
  const ultimo = opcoes.length - 1;

  // número sozinho ("1", "2", "opção 2", "a 1") é a ORDEM da opção, não a hora das 1 ou das 2
  const num = /^(?:a |o |opcao |numero |n )?([12])(?: opcao)?$/.exec(t);
  if (num) return Number(num[1]) - 1 <= ultimo ? Number(num[1]) - 1 : -1;
  if (/\b(primeiro|primeira)\b/.test(t) && !/\b(segundo|segunda opcao)\b/.test(t)) return 0;
  if (/\b(segundo|segunda opcao)\b/.test(t) && opcoes.length > 1) return 1;
  if (/\b(ultimo|ultima|a outra|o outro)\b/.test(t)) return ultimo;

  const q = lerQuando(t, hoje, { esperaHora: true });
  if (q.hora) return opcoes.findIndex((o) => o.hora === q.hora && (!q.data || o.data === q.data));
  if (q.data) return -1; // falou um dia: é outro pedido

  if (/\b(antes|mais cedo|anterior|cedo)\b/.test(t)) return 0;
  if (/\b(depois|mais tarde|tarde|posterior|seguinte)\b/.test(t)) return ultimo;
  if (opcoes.length === 1 && simOuNao(t) === 'sim') return 0;
  return -1;
}
