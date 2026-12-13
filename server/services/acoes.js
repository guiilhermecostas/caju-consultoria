// Registro das ações da equipe (base dos KPIs do SDR). Chamado depois que a ação JÁ aconteceu: se gravar falhar, a ação não é desfeita
// (vai só para o log). Guarda quem fez, quando, em qual empresa e um resumo curto. Nunca guarda texto de mensagem nem o que foi digitado.
import { IDS_TIPOS_ACAO, LIMITES_KPI } from '../../shared/kpi.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const corta = (v, max) => {
  const t = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  return t || null;
};

/** Só chaves simples com número, texto curto ou booleano: nada aninhado, e o conjunto todo cabe no limite. */
export function detalhesSeguros(detalhes) {
  const saida = {};
  for (const [k, v] of Object.entries(detalhes ?? {})) {
    if (!/^[a-zA-Z]{1,24}$/.test(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v)) saida[k] = v;
    else if (typeof v === 'boolean') saida[k] = v;
    else if (typeof v === 'string') saida[k] = v.slice(0, 60);
  }
  return JSON.stringify(saida).length <= LIMITES_KPI.detalhes ? saida : {};
}

export function criarServicoAcoes({ repo, relogio = () => new Date(), log = console }) {
  /**
   * @param pessoa  { email, nome } de quem agiu (a sessão; nunca vem do navegador)
   * @param tipo    um dos TIPOS_ACAO
   * @param extra   { leadId, nicho, regiao, detalhes }
   * Nunca lança: o KPI é medição, não pode derrubar o trabalho de ninguém.
   */
  async function registrar(pessoa, tipo, { leadId = null, nicho = null, regiao = null, detalhes = {} } = {}) {
    try {
      if (!IDS_TIPOS_ACAO.includes(tipo)) throw new Error(`tipo de ação desconhecido: ${tipo}`);
      const email = String(pessoa?.email ?? '').toLowerCase();
      if (email.length < 3) throw new Error('ação sem pessoa');
      await repo.registrarAcaoSdr({
        membroEmail: email.slice(0, 254),
        membroNome: String(pessoa.nome ?? '').slice(0, 200),
        tipo,
        leadId: UUID.test(String(leadId)) ? leadId : null,
        nicho: corta(nicho, LIMITES_KPI.nicho),
        regiao: corta(regiao, LIMITES_KPI.regiao),
        detalhes: detalhesSeguros(detalhes),
        em: relogio().toISOString(),
      });
    } catch (erro) {
      log.error('[kpi] ação não registrada:', erro.message);
    }
  }

  return { registrar };
}

/** Para quem monta serviços sem KPI (ex.: testes antigos): aceita tudo e não faz nada. */
export const acoesVazio = Object.freeze({ registrar: async () => {} });
