// Metas rastreáveis da equipe (ex.: "SDR: primeiro contato com 10 novas empresas hoje"). Fonte única de front e servidor.

export const TIPOS_META = Object.freeze([
  { id: 'manual', rotulo: 'Manual', ajuda: 'A própria pessoa marca o andamento.', unidade: 'feitos' },
  { id: 'abordagens', rotulo: 'Primeiros contatos', ajuda: 'Conta sozinho: clientes abordados pelo SDR (o “Olá” enviado pelo sistema).', unidade: 'contatos' },
  { id: 'leads_novos', rotulo: 'Novos clientes no CRM', ajuda: 'Conta sozinho: clientes novos no CRM em que a pessoa é o SDR.', unidade: 'clientes' },
  { id: 'vendas', rotulo: 'Vendas fechadas', ajuda: 'Conta sozinho: vendas registradas em clientes em que a pessoa é o Closer.', unidade: 'vendas' },
]);
export const IDS_TIPOS_META = Object.freeze(TIPOS_META.map((t) => t.id));
export const rotuloTipoMeta = (id) => TIPOS_META.find((t) => t.id === id)?.rotulo ?? id;
export const unidadeDaMeta = (id) => TIPOS_META.find((t) => t.id === id)?.unidade ?? 'feitos';

export const LIMITES_META = Object.freeze({ tituloMin: 3, titulo: 120, descricao: 1000, nicho: 80, regiao: 100, alvoMax: 100_000, diasMax: 366, ativasPorPessoa: 20, total: 500 });

/** cancelada · agendada (ainda não começou) · concluida (bateu o alvo) · vencida (passou o prazo sem bater) · ativa. `hoje` e as datas são AAAA-MM-DD. */
export function statusDaMeta({ progresso, alvo, inicio, prazo, canceladaEm = null, hoje }) {
  if (canceladaEm) return 'cancelada';
  if (progresso >= alvo) return 'concluida';
  if (hoje > prazo) return 'vencida';
  if (hoje < inicio) return 'agendada';
  return 'ativa';
}
export const ROTULO_STATUS_META = Object.freeze({ ativa: 'Em andamento', agendada: 'Começa em breve', concluida: 'Concluída', vencida: 'Prazo encerrado', cancelada: 'Cancelada' });

export const percentualDaMeta = (progresso, alvo) => (alvo > 0 ? Math.min(100, Math.round((progresso / alvo) * 100)) : 0);
