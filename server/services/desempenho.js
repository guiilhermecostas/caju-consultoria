// Overview do dia e desempenho por pessoa/nicho. Lê o que o sistema já guarda (as mesmas fontes da aba KPI), junta num só lugar
// (`lib/desempenho.js` faz as contas) e guarda o resultado por 15 s: várias pessoas abrindo o painel ao mesmo tempo, ou a tela
// se atualizando sozinha, não repetem a leitura pesada.
import { podeGerirEquipe } from '../../shared/acesso.js';
import { LIMITES_DESEMPENHO } from '../../shared/desempenho.js';
import { LIMITES_KPI } from '../../shared/kpi.js';
import { calcularDesempenho, calcularOverview, extrairEventos } from '../lib/desempenho.js';
import { resolverPeriodo } from '../lib/kpi.js';

const CACHE_MS = 15_000;

export function criarServicoDesempenho({ repo, equipe, relogio = () => new Date() }) {
  let cache = null; // { ate, promessa }

  async function carregar() {
    const agora = relogio();
    const desde = new Date(+agora - LIMITES_DESEMPENHO.janelaAgendamentosDias * 86_400_000);
    const [leads, ligacoes, acoes, retornosFeitos, agendamentos, vendas, pessoas] = await Promise.all([
      repo.kpiLeads(),
      repo.kpiLigacoes({ limite: LIMITES_KPI.linhasLidas }),
      repo.listarAcoesSdr({ limite: LIMITES_KPI.linhasLidas }),
      repo.listarRetornos({ feito: true, limite: LIMITES_DESEMPENHO.retornosLidos }),
      repo.desempenhoAgendamentos({ desde }),
      repo.desempenhoVendas(),
      equipe.pessoas(),
    ]);
    const { eventos, nichos } = extrairEventos({ leads, ligacoes, acoes: acoes.linhas, retornosFeitos, agendamentos, vendas, pessoas }, agora);
    return { eventos, nichos, agora, pessoas: pessoas.filter((p) => p.ativo !== false).map((p) => ({ email: p.email, nome: p.nome, funcao: p.funcao ?? null })), truncado: acoes.cortado || ligacoes.length >= LIMITES_KPI.linhasLidas };
  }

  function dados() {
    if (!cache || cache.ate <= Date.now()) {
      const promessa = carregar();
      cache = { ate: Date.now() + CACHE_MS, promessa };
      promessa.catch(() => {
        if (cache?.promessa === promessa) cache = null; // falha não fica guardada
      });
    }
    return cache.promessa;
  }

  /** O dia de hoje (qualquer pessoa logada). Quem não tem acesso total não vê dinheiro: o valor dos contratos é do gestor. */
  async function overview(ator) {
    const d = await dados();
    const r = calcularOverview(d.eventos, relogio());
    const gestor = podeGerirEquipe(ator);
    const metricas = gestor
      ? r.metricas
      : r.metricas.map((m) => (m.id === 'contratos' ? { id: m.id, restrito: true, hoje: m.qtd.hoje, ontemAteAgora: m.qtd.ontemAteAgora, ontemTotal: m.qtd.ontemTotal, horasHoje: m.horasHoje.map(() => 0), horasOntem: m.horasOntem.map(() => 0), qtd: m.qtd, variacao: m.variacao, semValor: true } : m));
    return { ...r, metricas, podeVerValores: gestor, truncado: d.truncado };
  }

  /** Por pessoa e por nicho (só dono e acesso total; a rota confere). */
  async function porEquipe(pedido) {
    const d = await dados();
    const agora = relogio();
    const periodo = resolverPeriodo({ periodo: pedido.periodo }, agora);
    return { geradoEm: agora.toISOString(), periodo: periodo.periodo, ...calcularDesempenho(d.eventos, { de: periodo.de, ate: periodo.ate, pessoas: d.pessoas, nichos: d.nichos }, agora), truncado: d.truncado };
  }

  return { overview, porEquipe, limparCache: () => (cache = null) };
}
