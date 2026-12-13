// KPI do SDR: o que é registrado, como as empresas são agrupadas e como os números são mostrados.
// Fonte única para o navegador (aba KPI) e o servidor (que registra, soma e valida). Nada aqui depende de relógio nem de rede.

/**
 * Ações da equipe que o servidor guarda (uma linha por ação, só de inclusão). Guarda QUEM fez, QUANDO, em QUAL empresa e o nicho —
 * nunca o texto de mensagens nem o que foi digitado.
 */
export const TIPOS_ACAO = Object.freeze({
  busca: 'Buscou empresas',
  'lead-salvo': 'Salvou no CRM',
  'abordagem-whatsapp': 'Abordou pelo WhatsApp',
  ligacao: 'Ligou',
  'resultado-ligacao': 'Registrou o resultado da ligação',
  'lista-ligacoes': 'Criou uma lista de ligações',
  'retorno-marcado': 'Marcou um retorno',
  'reuniao-marcada': 'Marcou uma reunião',
  'etapa-alterada': 'Mudou a etapa do cliente',
  'venda-registrada': 'Registrou uma venda',
  'resultado-reuniao': 'Registrou o resultado de uma reunião',
});
export const IDS_TIPOS_ACAO = Object.freeze(Object.keys(TIPOS_ACAO));

export const LIMITES_KPI = Object.freeze({
  nicho: 80,
  regiao: 100,
  detalhes: 600, // bytes do JSON de detalhes de uma ação
  diasPorConsulta: 366,
  acoesNaTela: 40, // "atividade recente"
  linhasLidas: 100_000, // teto de linhas lidas do banco numa consulta (o painel avisa se foi atingido)
});

/** Períodos prontos. O servidor resolve em datas (relógio de São Paulo); `custom` usa as datas escolhidas. */
export const PERIODOS_KPI = Object.freeze([
  { id: 'hoje', rotulo: 'Hoje' },
  { id: '7d', rotulo: '7 dias' },
  { id: '30d', rotulo: '30 dias' },
  { id: '90d', rotulo: '90 dias' },
  { id: 'mes', rotulo: 'Este mês' },
  { id: 'custom', rotulo: 'Escolher datas' },
]);
export const IDS_PERIODOS_KPI = Object.freeze(PERIODOS_KPI.map((p) => p.id));

/** Resultado que a pessoa marca depois de uma ligação "atendida" e que, na verdade, NÃO foi uma conversa (caixa postal etc.). */
export const RESULTADOS_SEM_CONVERSA = Object.freeze(['caixa-postal', 'nao-atendeu', 'numero-errado']);
/** Estados de ligação que contam como tentativa feita (preparada/chamando/falhou não: falha técnica não é culpa do cliente). */
export const STATUS_TENTATIVA = Object.freeze(['atendida', 'nao-atendida', 'ocupado', 'cancelada']);

/** Texto → chave para agrupar ("  Barbearia " e "barbearia" são o mesmo nicho). Sem acento, minúsculo, espaços únicos. */
export const chaveNicho = (texto) =>
  String(texto ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

export const SEM_NICHO = 'Sem nicho informado';

/* ───────── "tamanho da empresa na mídia": faixas ───────── */

export const FAIXAS_SEGUIDORES = Object.freeze([
  { id: 'sem-instagram', rotulo: 'Sem Instagram' },
  { id: 'sem-numero', rotulo: 'Instagram sem nº de seguidores' },
  { id: 'ate-1k', rotulo: 'Até 1k' },
  { id: '1k-10k', rotulo: '1k a 10k' },
  { id: '10k-50k', rotulo: '10k a 50k' },
  { id: '50k-mais', rotulo: '50k ou mais' },
]);

export function faixaDeSeguidores(lead) {
  if (!lead?.instagram) return 'sem-instagram';
  const n = lead.seguidores;
  if (!Number.isInteger(n)) return 'sem-numero';
  if (n < 1000) return 'ate-1k';
  if (n < 10_000) return '1k-10k';
  if (n < 50_000) return '10k-50k';
  return '50k-mais';
}

export const FAIXAS_AVALIACOES = Object.freeze([
  { id: 'sem-ficha', rotulo: 'Sem ficha no Google' },
  { id: 'nao-verificado', rotulo: 'Google não verificado' },
  { id: 'sem-numero', rotulo: 'Ficha sem nº de avaliações' },
  { id: 'ate-9', rotulo: 'Até 9 avaliações' },
  { id: '10-49', rotulo: '10 a 49' },
  { id: '50-199', rotulo: '50 a 199' },
  { id: '200-mais', rotulo: '200 ou mais' },
]);

export function faixaDeAvaliacoes(lead) {
  if (lead?.google_status === 'off') return 'sem-ficha';
  if (lead?.google_status !== 'on') return 'nao-verificado';
  const n = lead.avaliacoes;
  if (!Number.isInteger(n)) return 'sem-numero';
  if (n < 10) return 'ate-9';
  if (n < 50) return '10-49';
  if (n < 200) return '50-199';
  return '200-mais';
}

/** Presença digital: uma empresa entra em várias linhas (tem site E tem Instagram). */
export const PRESENCAS = Object.freeze([
  { id: 'site', rotulo: 'Tem site próprio', tem: (l) => !!l.site },
  { id: 'sem-site', rotulo: 'Sem site próprio', tem: (l) => !l.site },
  { id: 'instagram', rotulo: 'Tem Instagram', tem: (l) => !!l.instagram },
  { id: 'sem-instagram', rotulo: 'Sem Instagram', tem: (l) => !l.instagram },
  { id: 'google', rotulo: 'Tem ficha no Google', tem: (l) => l.google_status === 'on' },
  { id: 'sem-google', rotulo: 'Sem ficha no Google', tem: (l) => l.google_status === 'off' },
  { id: 'whatsapp', rotulo: 'Divulga WhatsApp', tem: (l) => !!l.whatsapp },
  { id: 'sem-whatsapp', rotulo: 'Sem WhatsApp', tem: (l) => !l.whatsapp },
]);

/** Quanto tempo levou do primeiro contato até a reunião (em segundos). */
export const FAIXAS_TEMPO = Object.freeze([
  { id: 'hora', rotulo: 'Até 1 hora', ate: 3600 },
  { id: 'dia', rotulo: 'Até 24 horas', ate: 86_400 },
  { id: 'tres-dias', rotulo: '1 a 3 dias', ate: 3 * 86_400 },
  { id: 'semana', rotulo: '3 a 7 dias', ate: 7 * 86_400 },
  { id: 'mais', rotulo: 'Mais de 7 dias', ate: Infinity },
]);

/* ───────── formatação (a tela e o CSV usam as mesmas) ───────── */

/** 0.4321 → "43,2%"; null (sem base de cálculo) → "—". */
export function formatarPercentual(razao) {
  if (razao == null || !Number.isFinite(razao)) return '—';
  const v = Math.round(razao * 1000) / 10;
  return `${String(v).replace('.', ',')}%`;
}

/** 5430 → "1 h 30 min"; 200000 → "2 d 7 h"; 45 → "45 s"; null → "—". */
export function formatarTempo(segundos) {
  if (segundos == null || !Number.isFinite(segundos)) return '—';
  const s = Math.max(0, Math.round(segundos));
  if (s < 60) return `${s} s`;
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return h ? `${d} d ${h} h` : `${d} d`;
  if (h) return m ? `${h} h ${m} min` : `${h} h`;
  return `${m} min`;
}

/** 123456 (centavos) → "R$ 1.234,56". */
export const formatarReais = (centavos) => `R$ ${(Number(centavos || 0) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
