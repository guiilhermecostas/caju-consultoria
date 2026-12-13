// KPI do SDR: lê o que o sistema já guarda e devolve os números prontos para a aba KPI (só dono e quem tem acesso total).
// As contas ficam em server/lib/kpi.js (funções puras); aqui só se junta tudo: período no relógio de São Paulo, leitura do banco, nomes da equipe.
import { LIMITES_KPI } from '../../shared/kpi.js';
import { calcularKpis, resolverPeriodo } from '../lib/kpi.js';
import { localParaUtc, somarDias } from '../lib/tempo.js';

export function criarServicoKpi({ repo, equipe, relogio = () => new Date() }) {
  async function painel(pedido) {
    const agora = relogio();
    const periodo = resolverPeriodo(pedido, agora);
    const ate = localParaUtc(somarDias(periodo.ate, 1), '00:00').toISOString(); // o histórico de cada cliente vale até o fim do período
    const [leads, ligacoes, acoes, vendas, pessoas] = await Promise.all([
      repo.kpiLeads(),
      repo.kpiLigacoes({ ate, limite: LIMITES_KPI.linhasLidas }),
      repo.listarAcoesSdr({ ate, limite: LIMITES_KPI.linhasLidas }),
      repo.kpiVendas({ ate }),
      equipe.pessoas(),
    ]);
    const numeros = calcularKpis(
      { leads, ligacoes, acoes: acoes.linhas, vendas, pessoas: pessoas.filter((p) => p.ativo !== false).map((p) => ({ email: p.email, nome: p.nome })) },
      { de: periodo.de, ate: periodo.ate, sdr: pedido.sdr ?? null, nicho: pedido.nicho ?? null },
      agora,
    );
    return {
      geradoEm: agora.toISOString(),
      periodo,
      filtros: { sdr: pedido.sdr ?? null, nicho: pedido.nicho ?? null },
      truncado: acoes.cortado || ligacoes.length >= LIMITES_KPI.linhasLidas,
      ...numeros,
    };
  }

  return { painel };
}
