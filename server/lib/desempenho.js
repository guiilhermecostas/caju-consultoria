// Overview do dia e desempenho por pessoa/nicho: transforma o que o sistema já guarda (clientes, ligações, ações da equipe, retornos,
// reuniões e vendas) em EVENTOS simples ({ metrica, t, por, leadId, nicho, valor }) e conta. Funções PURAS: os testes montam tudo à mão.
//
// Definições (as mesmas da aba KPI e as que a tela mostra):
//  · Primeiro contato   = a 1ª ligação completada ou a abordagem pelo WhatsApp de cada cliente (quem fez é a pessoa daquele contato).
//  · Ligação            = atendida, sem resposta, ocupado ou cancelada (falha técnica fica de fora). É de quem discou.
//  · Retorno feito      = retorno do CRM concluído (de quem concluiu). Retorno agendado = marcado (de quem vai ligar).
//  · Reunião agendada   = reunião criada (site, cartão do CRM ou encaixe). Só tem pessoa quando saiu do cartão do CRM; o resto é "sem responsável".
//  · Reunião feita      = reunião confirmada cujo horário já começou (a pessoa é a de quem marcou, quando se sabe).
//  · Contrato fechado   = venda registrada no CRM (valor em centavos; é de quem registrou).
import { SEM_NICHO, STATUS_TENTATIVA, chaveNicho } from '../../shared/kpi.js';
import { IDS_METRICAS, LIMITES_DESEMPENHO, SEM_RESPONSAVEL, variacao } from '../../shared/desempenho.js';
import { horaSP, hojeSP, localParaUtc, somarDias } from './tempo.js';

const ms = (iso) => (iso ? Date.parse(iso) : null);
const DIA_MS = 86_400_000;

/** base: { leads, ligacoes, acoes, retornosFeitos, agendamentos, vendas } (formatos do repo) → eventos. */
export function extrairEventos(base, agora = new Date()) {
  const agoraMs = +agora;
  const nichos = new Map(); // chave → texto mais usado
  const fichas = new Map();
  for (const l of base.leads ?? []) {
    const texto = (l.nicho || l.categoria || '').trim() || SEM_NICHO;
    const chave = chaveNicho(texto) || chaveNicho(SEM_NICHO);
    if (!nichos.has(chave)) nichos.set(chave, texto);
    fichas.set(l.id, { nicho: chave, contatos: l.abordado_em ? [{ t: ms(l.abordado_em), por: l.sdr_email ?? null }] : [] });
  }
  const nichoDe = (leadId) => fichas.get(leadId)?.nicho ?? null;
  const eventos = [];
  const add = (metrica, t, por, leadId = null, valor = 0) => {
    if (t == null || Number.isNaN(t)) return;
    eventos.push({ metrica, t, por: por || null, leadId: leadId && fichas.has(leadId) ? leadId : null, nicho: nichoDe(leadId), valor });
  };

  for (const c of base.ligacoes ?? []) {
    if (!STATUS_TENTATIVA.includes(c.status)) continue;
    add('ligacoes', ms(c.criado_em), c.membro_email, c.lead_id);
    fichas.get(c.lead_id)?.contatos.push({ t: ms(c.criado_em), por: c.membro_email });
  }
  const acaoDaReuniao = new Map();
  const acoesDeVenda = [];
  for (const a of base.acoes ?? []) {
    const t = ms(a.criado_em);
    if (a.tipo === 'abordagem-whatsapp') fichas.get(a.lead_id)?.contatos.push({ t, por: a.membro_email });
    else if (a.tipo === 'retorno-marcado') add('retornos-agendados', t, a.membro_email, a.lead_id);
    else if (a.tipo === 'reuniao-marcada' && a.detalhes?.agendamento) acaoDaReuniao.set(a.detalhes.agendamento, a);
    else if (a.tipo === 'venda-registrada') acoesDeVenda.push({ ...a, t });
  }
  for (const f of fichas.values()) {
    const primeiro = f.contatos.filter((c) => c.t != null).sort((x, y) => x.t - y.t)[0];
    if (primeiro) f.primeiro = primeiro;
  }
  for (const [id, f] of fichas) if (f.primeiro) add('primeiros-contatos', f.primeiro.t, f.primeiro.por, id);
  for (const r of base.retornosFeitos ?? []) add('retornos-feitos', ms(r.feito_em), r.feito_por || r.responsavel_email, r.lead_id);
  for (const g of base.agendamentos ?? []) {
    const a = acaoDaReuniao.get(g.id);
    add('reunioes-agendadas', ms(g.criado_em), a?.membro_email, a?.lead_id);
    if (g.status === 'confirmado' && ms(g.inicio) <= agoraMs) add('reunioes-feitas', ms(g.inicio), a?.membro_email, a?.lead_id);
  }
  // A venda guarda só o NOME de quem registrou; o e-mail vem da ação "venda-registrada" do mesmo cliente (a mais próxima no tempo)
  // e, se não houver, do nome na equipe. Sem nenhum dos dois, fica "sem responsável".
  const porNome = new Map((base.pessoas ?? []).map((p) => [String(p.nome).toLowerCase(), p.email]));
  const usadas = new Set();
  for (const v of base.vendas ?? []) {
    const t = ms(v.criado_em);
    let melhor = null;
    for (const a of acoesDeVenda) {
      if (a.lead_id !== v.lead_id || usadas.has(a.id)) continue;
      const d = Math.abs(a.t - t);
      if (d <= 10 * 60_000 && (!melhor || d < melhor.d)) melhor = { a, d };
    }
    if (melhor) usadas.add(melhor.a.id);
    add('contratos', t, melhor?.a.membro_email ?? porNome.get(String(v.criado_por ?? '').toLowerCase()) ?? null, v.lead_id, Number(v.valor_centavos) || 0);
  }
  return { eventos, nichos };
}

const vazio = () => Object.fromEntries(IDS_METRICAS.map((id) => [id, { n: 0, valor: 0 }]));
const somar = (alvo, e) => {
  alvo[e.metrica].n += 1;
  alvo[e.metrica].valor += e.valor;
};
const numeroDe = (id, c) => (id === 'contratos' ? c.valor : c.n);

/** O dia de hoje, hora a hora, comparado com ontem (até o mesmo momento do dia, que é a comparação justa). */
export function calcularOverview(eventos, agora = new Date()) {
  const hoje = hojeSP(agora);
  const ini = localParaUtc(hoje, '00:00').getTime();
  const ontemIni = localParaUtc(somarDias(hoje, -1), '00:00').getTime();
  const decorrido = Math.max(0, +agora - ini);
  const metricas = IDS_METRICAS.map((id) => {
    const m = { id, hoje: 0, ontemAteAgora: 0, ontemTotal: 0, horasHoje: Array(24).fill(0), horasOntem: Array(24).fill(0), qtd: { hoje: 0, ontemAteAgora: 0, ontemTotal: 0 } };
    for (const e of eventos) {
      if (e.metrica !== id) continue;
      const v = id === 'contratos' ? e.valor : 1;
      if (e.t >= ini && e.t <= +agora) {
        m.hoje += v;
        m.qtd.hoje += 1;
        m.horasHoje[horaSP(new Date(e.t))] += v;
      } else if (e.t >= ontemIni && e.t < ini) {
        m.ontemTotal += v;
        m.qtd.ontemTotal += 1;
        m.horasOntem[horaSP(new Date(e.t))] += v;
        if (e.t - ontemIni <= decorrido) {
          m.ontemAteAgora += v;
          m.qtd.ontemAteAgora += 1;
        }
      }
    }
    return { ...m, variacao: variacao(m.hoje, m.ontemAteAgora) };
  });
  return { dia: hoje, geradoEm: new Date(agora).toISOString(), horaAtual: horaSP(agora), metricas };
}

/**
 * Desempenho por pessoa e por nicho num período (datas 'AAAA-MM-DD' de São Paulo), comparado com o período anterior de mesmo tamanho
 * (cortado no mesmo ponto: se o período ainda está correndo, o anterior vai só até o mesmo momento).
 */
export function calcularDesempenho(eventos, { de, ate, pessoas = [], nichos = new Map() }, agora = new Date()) {
  const ini = localParaUtc(de, '00:00').getTime();
  const fimTotal = localParaUtc(somarDias(ate, 1), '00:00').getTime();
  const fimAtual = Math.min(fimTotal, +agora + 1);
  const tamanho = fimTotal - ini;
  const antIni = ini - tamanho;
  const antFim = antIni + (fimAtual - ini);
  const dias = Math.round(tamanho / DIA_MS);

  const total = { atual: vazio(), anterior: vazio() };
  const porPessoa = new Map();
  const porNicho = new Map();
  const bolso = (mapa, chave) => {
    if (!mapa.has(chave)) mapa.set(chave, { atual: vazio(), anterior: vazio() });
    return mapa.get(chave);
  };
  for (const e of eventos) {
    const lado = e.t >= ini && e.t < fimAtual ? 'atual' : e.t >= antIni && e.t < antFim ? 'anterior' : null;
    if (!lado) continue;
    somar(total[lado], e);
    somar(bolso(porPessoa, e.por ?? null)[lado], e);
    if (e.nicho) somar(bolso(porNicho, e.nicho)[lado], e);
  }

  const linha = (b) => Object.fromEntries(IDS_METRICAS.map((id) => {
    const a = numeroDe(id, b.atual[id]);
    const p = numeroDe(id, b.anterior[id]);
    const base = { atual: a, anterior: p, variacao: variacao(a, p) };
    return [id, id === 'contratos' ? { ...base, quantidade: b.atual[id].n, quantidadeAnterior: b.anterior[id].n } : base];
  }));

  const nomes = new Map(pessoas.map((p) => [p.email, p]));
  const emails = new Set([...pessoas.map((p) => p.email), ...[...porPessoa.keys()].filter(Boolean)]);
  const linhasPessoas = [...emails].map((email) => ({ email, nome: nomes.get(email)?.nome || email, funcao: nomes.get(email)?.funcao ?? null, metricas: linha(porPessoa.get(email) ?? { atual: vazio(), anterior: vazio() }) }));
  const peso = (l) => [l.metricas.contratos.atual, l.metricas['reunioes-agendadas'].atual, l.metricas.ligacoes.atual];
  linhasPessoas.sort((a, b) => {
    const pa = peso(a);
    const pb = peso(b);
    for (let i = 0; i < pa.length; i++) if (pa[i] !== pb[i]) return pb[i] - pa[i];
    return a.nome.localeCompare(b.nome, 'pt-BR');
  });
  const semResp = porPessoa.get(null);
  const linhasNichos = [...porNicho.entries()]
    .map(([chave, b]) => ({ chave, rotulo: nichos.get(chave) ?? chave, metricas: linha(b) }))
    .sort((a, b) => b.metricas.contratos.atual - a.metricas.contratos.atual || b.metricas['reunioes-agendadas'].atual - a.metricas['reunioes-agendadas'].atual || b.metricas['primeiros-contatos'].atual - a.metricas['primeiros-contatos'].atual || a.rotulo.localeCompare(b.rotulo, 'pt-BR'))
    .slice(0, LIMITES_DESEMPENHO.nichosNaTela);

  return {
    periodo: { de, ate, dias },
    comparadoCom: { de: hojeSP(new Date(antIni)), ate: hojeSP(new Date(Math.max(antIni, antFim - 1))) },
    total: linha(total),
    pessoas: linhasPessoas,
    semResponsavel: semResp ? { nome: SEM_RESPONSAVEL, metricas: linha(semResp) } : null,
    nichos: linhasNichos,
  };
}
