// Menu do painel: as áreas e como se agrupam na barra lateral. Fonte única para a tela e para os testes
// (que conferem se o HTML do menu, as permissões e estes grupos continuam combinando).
// O `id` de cada área NÃO muda quando o nome na tela muda: ele vale para permissões, endereço (#sdr) e registros de uso.

/** Nome de cada área na tela. "sdr" é a busca de empresas: na tela chama "Novos clientes" (SDR continua sendo a função da pessoa). */
export const ROTULO_SECAO = Object.freeze({
  overview: 'Overview',
  reunioes: 'Reuniões',
  meet: 'Meet',
  apresentacao: 'Apresentação',
  sdr: 'Novos clientes',
  crm: 'CRM',
  suporte: 'Suporte',
  equipe: 'Equipe',
  metas: 'Metas',
  atividade: 'Atividade',
  kpi: 'KPI',
  sdria: 'SDR IA',
});

/** Grupos da barra lateral, na ordem em que aparecem. Cada área está em exatamente UM grupo. */
export const GRUPOS_NAV = Object.freeze([
  { id: 'agendamento', rotulo: 'Agendamento', secoes: Object.freeze(['reunioes', 'meet', 'apresentacao']) },
  { id: 'clientes', rotulo: 'Clientes', secoes: Object.freeze(['sdr', 'crm', 'suporte', 'sdria']) },
  { id: 'time', rotulo: 'Time', secoes: Object.freeze(['equipe', 'metas', 'atividade', 'kpi']) },
]);

/** Áreas que ficam soltas no topo do menu, fora dos grupos. O Overview (o dia de hoje) é a primeira coisa que se vê ao entrar. */
export const AREAS_AVULSAS = Object.freeze(['overview']);

/** Todas as áreas, na ordem do menu (a primeira liberada para a pessoa é a que abre ao entrar). */
export const IDS_AREAS = Object.freeze([...AREAS_AVULSAS, ...GRUPOS_NAV.flatMap((g) => g.secoes)]);

export const grupoDaSecao = (secao) => GRUPOS_NAV.find((g) => g.secoes.includes(secao))?.id ?? null;
