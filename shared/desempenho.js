// Overview (o dia de hoje) e desempenho por pessoa/nicho (aba Atividade): as MESMAS sete medidas nas duas telas.
// Fonte única para o navegador e o servidor. Nada aqui depende de relógio nem de rede.

/** As medidas, na ordem em que aparecem. `unidade`: 'n' (quantidade) ou 'centavos' (dinheiro). */
export const METRICAS = Object.freeze([
  { id: 'primeiros-contatos', rotulo: 'Primeiros contatos', curto: '1º contato', unidade: 'n', ajuda: 'Empresas que receberam o primeiro contato (ligação ou WhatsApp).' },
  { id: 'ligacoes', rotulo: 'Ligações', curto: 'Ligações', unidade: 'n', ajuda: 'Ligações completadas: atendidas, sem resposta, ocupado ou canceladas.' },
  { id: 'retornos-feitos', rotulo: 'Retornos feitos', curto: 'Retornos feitos', unidade: 'n', ajuda: 'Retornos do CRM marcados como feitos.' },
  { id: 'retornos-agendados', rotulo: 'Retornos agendados', curto: 'Retornos marcados', unidade: 'n', ajuda: 'Retornos combinados com clientes.' },
  { id: 'reunioes-agendadas', rotulo: 'Reuniões agendadas', curto: 'Reuniões marcadas', unidade: 'n', ajuda: 'Reuniões marcadas (site, CRM ou encaixe).' },
  { id: 'reunioes-feitas', rotulo: 'Reuniões feitas', curto: 'Reuniões feitas', unidade: 'n', ajuda: 'Reuniões confirmadas que já começaram.' },
  { id: 'contratos', rotulo: 'Contratos fechados', curto: 'Contratos', unidade: 'centavos', ajuda: 'Vendas registradas no CRM: valor e quantidade.' },
]);
export const IDS_METRICAS = Object.freeze(METRICAS.map((m) => m.id));
export const rotuloMetrica = (id) => METRICAS.find((m) => m.id === id)?.rotulo ?? id;

/** Períodos da tela de desempenho por pessoa (a Atividade usa estes; o Overview é sempre o dia de hoje). */
export const PERIODOS_DESEMPENHO = Object.freeze([
  { id: 'hoje', rotulo: 'Hoje' },
  { id: '7d', rotulo: 'Últimos 7 dias' },
  { id: '30d', rotulo: 'Últimos 30 dias' },
  { id: 'mes', rotulo: 'Este mês' },
]);
export const IDS_PERIODOS_DESEMPENHO = Object.freeze(PERIODOS_DESEMPENHO.map((p) => p.id));

export const LIMITES_DESEMPENHO = Object.freeze({
  janelaAgendamentosDias: 75, // quanto do passado das reuniões é lido (cobre 30 dias + os 30 anteriores)
  nichosNaTela: 30,
  retornosLidos: 2000 // o banco entrega no máximo 2000 por consulta,
});

export const SEM_RESPONSAVEL = '(sem responsável)';

/**
 * Compara `atual` com `base`. Devolve { pct, tipo }:
 *  sobe/desce (pct inteiro, sempre positivo em `pct`), igual, ou novo (base 0 e atual > 0: não existe %).
 */
export function variacao(atual, base) {
  const a = Number(atual) || 0;
  const b = Number(base) || 0;
  if (b > 0) {
    const pct = Math.round(((a - b) / b) * 100);
    return { pct: Math.abs(pct), tipo: pct > 0 ? 'sobe' : pct < 0 ? 'desce' : 'igual' };
  }
  return a > 0 ? { pct: null, tipo: 'novo' } : { pct: 0, tipo: 'igual' };
}

/** "▲ 25%", "▼ 10%", "= igual", "novo": o texto curto que a tela mostra. */
export function textoVariacao(v) {
  if (!v) return '';
  if (v.tipo === 'sobe') return `▲ ${v.pct}%`;
  if (v.tipo === 'desce') return `▼ ${v.pct}%`;
  if (v.tipo === 'novo') return 'novo';
  return '= igual';
}
