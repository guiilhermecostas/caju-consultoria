// KPI do SDR: transforma o que o sistema já guarda (clientes do CRM, ligações, ações da equipe e vendas) em números.
// Tudo aqui é função PURA (sem banco, sem relógio próprio): os testes montam os dados à mão e conferem a conta.
//
// Definições (a tela mostra as mesmas palavras):
//  · Ligação feita      = a operadora completou a tentativa: atendida, sem resposta, ocupado ou cancelada. "Falhou" (problema técnico) fica de fora.
//  · Ligação atendida   = status "atendida" e a pessoa NÃO marcou depois "caixa postal", "não atendeu" ou "número errado".
//  · Primeiro contato   = a 1ª ligação feita ou a abordagem pelo WhatsApp (o que veio antes). Sem isso, vale o dia em que o cliente foi salvo
//                         (só para quem já virou reunião sem contato registrado).
//  · Empresas contatadas (coorte) = clientes cujo primeiro contato caiu no período. É a base das taxas por empresa.
//  · Reunião agendada   = a reunião foi marcada pelo sistema ("Agendar reunião" do cartão) ou o cliente foi levado a "Reunião agendada".
//                         Vale o PRIMEIRO desses momentos.
//  · Taxa de atendimento  = ligações atendidas ÷ ligações feitas (no período).
//  · Taxa de agendamento  = empresas contatadas no período que viraram reunião ÷ empresas contatadas no período.
//  · Tempo até a reunião  = do primeiro contato até a reunião agendada (só reuniões agendadas dentro do período).
import { rotuloEtapa } from '../../shared/crm.js';
import {
  FAIXAS_AVALIACOES,
  FAIXAS_SEGUIDORES,
  FAIXAS_TEMPO,
  LIMITES_KPI,
  PRESENCAS,
  RESULTADOS_SEM_CONVERSA,
  SEM_NICHO,
  STATUS_TENTATIVA,
  TIPOS_ACAO,
  chaveNicho,
  faixaDeAvaliacoes,
  faixaDeSeguidores,
} from '../../shared/kpi.js';
import { STATUS_LIGACAO, rotuloResultado } from '../../shared/ligacao.js';
import { hojeSP, localParaUtc, somarDias } from './tempo.js';

const DIA_S = 86_400;
const SEM_SDR = '(sem SDR)';

/** Período pedido ('hoje', '7d'…) → datas no relógio de São Paulo. Nunca usa o relógio do aparelho. */
export function resolverPeriodo({ periodo = '30d', de, ate } = {}, agora = new Date()) {
  const hoje = hojeSP(agora);
  let ini = hoje;
  let fim = hoje;
  if (periodo === '7d') ini = somarDias(hoje, -6);
  else if (periodo === '30d') ini = somarDias(hoje, -29);
  else if (periodo === '90d') ini = somarDias(hoje, -89);
  else if (periodo === 'mes') ini = `${hoje.slice(0, 8)}01`;
  else if (periodo === 'custom' && de && ate) {
    ini = de;
    fim = ate > hoje ? hoje : ate; // o futuro não tem número
    if (ini > fim) ini = fim;
  }
  const dias = Math.round((Date.parse(`${fim}T00:00:00Z`) - Date.parse(`${ini}T00:00:00Z`)) / (DIA_S * 1000)) + 1;
  return { periodo, de: ini, ate: fim, dias };
}

const ms = (iso) => (iso ? Date.parse(iso) : null);
const razao = (a, b) => (b > 0 ? a / b : null);
const mediana = (v) => {
  if (!v.length) return null;
  const o = [...v].sort((a, b) => a - b);
  const m = Math.floor(o.length / 2);
  return o.length % 2 ? o[m] : Math.round((o[m - 1] + o[m]) / 2);
};
const media = (v) => (v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null);
const menor = (...n) => n.filter((x) => x != null).reduce((m, x) => (m == null || x < m ? x : m), null);

/** Detalhe curto de uma ação para a lista "atividade recente" (nunca texto de mensagem). */
function detalheDaAcao(a) {
  const d = a.detalhes ?? {};
  switch (a.tipo) {
    case 'busca':
      return [a.nicho, a.regiao].filter(Boolean).join(' · ') + (Number.isInteger(d.encontradas) ? ` · ${d.encontradas} achadas` : '');
    case 'ligacao':
      return STATUS_LIGACAO[d.status]?.toLowerCase() ?? '';
    case 'resultado-ligacao':
      return rotuloResultado(d.resultado).toLowerCase();
    case 'etapa-alterada':
      return d.de && d.para ? `${rotuloEtapa(d.de)} → ${rotuloEtapa(d.para)}` : d.para ? `para ${rotuloEtapa(d.para)}` : '';
    case 'lista-ligacoes':
      return Number.isInteger(d.total) ? `${d.total} ${d.total === 1 ? 'empresa' : 'empresas'}` : '';
    default:
      return '';
  }
}

const DIM_VAZIA = () => ({ leads: 0, atenderam: 0, agendados: 0, compraram: 0, ligacoes: 0, atendidas: 0, conversas: 0, segAtendidas: 0, reunioes: 0, tempos: [], vendas: 0, valor: 0, buscas: 0, abordagens: 0, salvos: 0, retornos: 0 });

/**
 * @param base    { leads, ligacoes, acoes, vendas, pessoas } (como saem do repositório)
 * @param filtros { de, ate, sdr?, nicho? }   datas 'AAAA-MM-DD' (São Paulo); `sdr` = e-mail; `nicho` = chave (chaveNicho)
 */
export function calcularKpis(base, filtros, agora = new Date()) {
  const ini = localParaUtc(filtros.de, '00:00').getTime();
  const fim = localParaUtc(somarDias(filtros.ate, 1), '00:00').getTime();
  const agoraMs = +agora;
  const noPeriodo = (t) => t != null && t >= ini && t < fim;

  const dias = Math.round((Date.parse(`${filtros.ate}T00:00:00Z`) - Date.parse(`${filtros.de}T00:00:00Z`)) / (DIA_S * 1000)) + 1;
  const nomes = new Map((base.pessoas ?? []).map((p) => [p.email, p.nome]));
  for (const x of [...base.acoes, ...base.ligacoes]) if (x.membro_email && x.membro_nome && !nomes.has(x.membro_email)) nomes.set(x.membro_email, x.membro_nome);
  const nomeDe = (email) => nomes.get(email) || email;

  /* ── 1) uma ficha por cliente: quem é, de qual nicho, quando foi o 1º contato, quando virou reunião ── */
  const fichas = new Map();
  const rotulosNicho = new Map(); // chave → { texto → quantas vezes } (mostra o jeito mais usado de escrever)
  const lembrarRotulo = (chave, texto) => {
    const m = rotulosNicho.get(chave) ?? new Map();
    m.set(texto, (m.get(texto) ?? 0) + 1);
    rotulosNicho.set(chave, m);
  };
  for (const l of base.leads) {
    const texto = (l.nicho || l.categoria || '').trim() || SEM_NICHO;
    const chave = chaveNicho(texto) || chaveNicho(SEM_NICHO);
    lembrarRotulo(chave, texto);
    fichas.set(l.id, { lead: l, nichoChave: chave, contatos: l.abordado_em ? [{ t: ms(l.abordado_em), por: l.sdr_email }] : [], t1: null, tVenda: null, atendeu: false });
  }
  const fichaDe = (id) => (id ? fichas.get(id) : null);

  for (const c of base.ligacoes) {
    const f = fichaDe(c.lead_id);
    if (!f || !STATUS_TENTATIVA.includes(c.status)) continue;
    f.contatos.push({ t: ms(c.criado_em), por: c.membro_email });
    if (ehAtendida(c)) f.atendeu = true;
  }
  for (const a of base.acoes) {
    const f = fichaDe(a.lead_id);
    if (!f) continue;
    const t = ms(a.criado_em);
    if (a.tipo === 'abordagem-whatsapp') f.contatos.push({ t, por: a.membro_email });
    else if (a.tipo === 'reuniao-marcada' || (a.tipo === 'etapa-alterada' && a.detalhes?.para === 'reuniao-agendada')) f.t1 = menor(f.t1, t);
  }
  for (const v of base.vendas) {
    const f = fichaDe(v.lead_id);
    if (f) f.tVenda = menor(f.tVenda, ms(v.criado_em));
  }
  for (const f of fichas.values()) {
    const primeiro = f.contatos.filter((c) => c.t != null).sort((a, b) => a.t - b.t)[0];
    f.t0 = primeiro?.t ?? (f.t1 != null ? ms(f.lead.criado_em) : null); // reunião sem contato registrado: conta desde que o cliente foi salvo
    f.dono = f.lead.sdr_email || primeiro?.por || null;
    f.duracao = f.t0 != null && f.t1 != null ? Math.max(0, Math.round((f.t1 - f.t0) / 1000)) : null;
  }

  /* ── 2) filtros da tela (SDR e nicho) ── */
  const passaLead = (f) => (!filtros.sdr || f.dono === filtros.sdr) && (!filtros.nicho || f.nichoChave === filtros.nicho);
  const nichoDaAcao = (a) => (a.nicho ? chaveNicho(a.nicho) : fichaDe(a.lead_id)?.nichoChave ?? chaveNicho(SEM_NICHO));
  for (const a of base.acoes) if (a.nicho) lembrarRotulo(chaveNicho(a.nicho), a.nicho.trim());
  const rotuloDoNicho = (chave) => {
    const m = rotulosNicho.get(chave);
    return m ? [...m.entries()].sort((a, b) => b[1] - a[1])[0][0] : chave;
  };

  const ligacoes = base.ligacoes.filter((c) => {
    if (!noPeriodo(ms(c.criado_em)) || !STATUS_TENTATIVA.includes(c.status)) return false;
    if (filtros.sdr && c.membro_email !== filtros.sdr) return false;
    if (filtros.nicho && (fichaDe(c.lead_id)?.nichoChave ?? chaveNicho(SEM_NICHO)) !== filtros.nicho) return false;
    return true;
  });
  const falhas = base.ligacoes.filter((c) => c.status === 'falhou' && noPeriodo(ms(c.criado_em)) && (!filtros.sdr || c.membro_email === filtros.sdr) && (!filtros.nicho || (fichaDe(c.lead_id)?.nichoChave ?? chaveNicho(SEM_NICHO)) === filtros.nicho)).length;
  const acoes = base.acoes.filter((a) => noPeriodo(ms(a.criado_em)) && (!filtros.sdr || a.membro_email === filtros.sdr) && (!filtros.nicho || nichoDaAcao(a) === filtros.nicho));
  const coorte = [...fichas.values()].filter((f) => f.t0 != null && noPeriodo(f.t0) && passaLead(f));
  const reunioes = [...fichas.values()].filter((f) => f.t1 != null && noPeriodo(f.t1) && passaLead(f));
  const vendas = base.vendas.filter((v) => noPeriodo(ms(v.criado_em)) && fichaDe(v.lead_id) && passaLead(fichaDe(v.lead_id)));

  /* ── 3) soma por dimensão (SDR, nicho, porte…) ── */
  function agrupar({ lead = () => [], ligacao = () => [], acao = () => [] }) {
    const mapa = new Map();
    const linha = ({ chave, rotulo }) => {
      if (!mapa.has(chave)) mapa.set(chave, { chave, rotulo, ...DIM_VAZIA() });
      return mapa.get(chave);
    };
    for (const f of coorte) for (const k of lead(f)) {
      const x = linha(k);
      x.leads += 1;
      if (f.atendeu) x.atenderam += 1;
      if (f.t1 != null) x.agendados += 1;
      if (f.tVenda != null) x.compraram += 1;
    }
    for (const c of ligacoes) for (const k of ligacao(c, fichaDe(c.lead_id))) {
      const x = linha(k);
      x.ligacoes += 1;
      if (ehAtendida(c)) {
        x.atendidas += 1;
        x.segAtendidas += c.duracao_s || 0;
        if (c.resultado === 'conversou') x.conversas += 1;
      }
    }
    for (const f of reunioes) for (const k of lead(f)) {
      const x = linha(k);
      x.reunioes += 1;
      if (f.duracao != null) x.tempos.push(f.duracao);
    }
    for (const v of vendas) for (const k of lead(fichaDe(v.lead_id))) {
      const x = linha(k);
      x.vendas += 1;
      x.valor += v.valor_centavos;
    }
    for (const a of acoes) for (const k of acao(a, fichaDe(a.lead_id))) {
      const x = linha(k);
      if (a.tipo === 'busca') x.buscas += 1;
      else if (a.tipo === 'abordagem-whatsapp') x.abordagens += 1;
      else if (a.tipo === 'lead-salvo') x.salvos += 1;
      else if (a.tipo === 'retorno-marcado') x.retornos += 1;
    }
    return mapa;
  }

  const acabar = (x) => ({
    chave: x.chave,
    rotulo: x.rotulo,
    leads: x.leads,
    atenderam: x.atenderam,
    agendados: x.agendados,
    compraram: x.compraram,
    taxaAgendamento: razao(x.agendados, x.leads),
    ligacoes: x.ligacoes,
    atendidas: x.atendidas,
    conversas: x.conversas,
    taxaAtendimento: razao(x.atendidas, x.ligacoes),
    duracaoMediaSeg: x.atendidas ? Math.round(x.segAtendidas / x.atendidas) : null,
    reunioes: x.reunioes,
    tempoMedianoSeg: mediana(x.tempos),
    vendas: x.vendas,
    valorCentavos: x.valor,
    buscas: x.buscas,
    abordagens: x.abordagens,
    salvos: x.salvos,
    retornos: x.retornos,
  });
  const ordenar = (lista) => lista.sort((a, b) => b.leads - a.leads || b.ligacoes - a.ligacoes || b.reunioes - a.reunioes || a.rotulo.localeCompare(b.rotulo, 'pt-BR'));
  const tabela = (dim) => ordenar([...agrupar(dim).values()].map(acabar));

  const sdrDe = (email) => ({ chave: email || SEM_SDR, rotulo: email ? nomeDe(email) : SEM_SDR });
  const nichoDe = (chave) => ({ chave, rotulo: rotuloDoNicho(chave) });
  const porSdr = tabela({
    lead: (f) => [sdrDe(f.dono)],
    ligacao: (c) => [sdrDe(c.membro_email)],
    acao: (a) => [sdrDe(a.membro_email)],
  });
  const porNicho = tabela({
    lead: (f) => [nichoDe(f.nichoChave)],
    ligacao: (_c, f) => [nichoDe(f?.nichoChave ?? chaveNicho(SEM_NICHO))],
    acao: (a) => [nichoDe(nichoDaAcao(a))],
  });
  const faixas = (lista, qual) => {
    const rotulo = new Map(lista.map((x) => [x.id, x.rotulo]));
    const k = (f) => (f ? [{ chave: qual(f.lead), rotulo: rotulo.get(qual(f.lead)) }] : []);
    const ordem = new Map(lista.map((x, i) => [x.id, i]));
    return tabela({ lead: k, ligacao: (_c, f) => k(f) }).sort((a, b) => ordem.get(a.chave) - ordem.get(b.chave));
  };
  const presencas = (f) => (f ? PRESENCAS.filter((p) => p.tem(f.lead)).map((p) => ({ chave: p.id, rotulo: p.rotulo })) : []);
  const ordemPresenca = new Map(PRESENCAS.map((p, i) => [p.id, i]));
  const porPresenca = tabela({ lead: presencas, ligacao: (_c, f) => presencas(f) }).sort((a, b) => ordemPresenca.get(a.chave) - ordemPresenca.get(b.chave));
  const total = acabar([...agrupar({ lead: () => [{ chave: 'total', rotulo: 'Total' }], ligacao: () => [{ chave: 'total', rotulo: 'Total' }], acao: () => [{ chave: 'total', rotulo: 'Total' }] }).values()][0] ?? { chave: 'total', rotulo: 'Total', ...DIM_VAZIA() });

  /* ── 4) tempo até a reunião ── */
  const duracoes = reunioes.map((f) => f.duracao).filter((d) => d != null);
  const tempoAteReuniao = {
    n: duracoes.length,
    medianaSeg: mediana(duracoes),
    mediaSeg: media(duracoes),
    minimoSeg: duracoes.length ? Math.min(...duracoes) : null,
    maximoSeg: duracoes.length ? Math.max(...duracoes) : null,
    faixas: FAIXAS_TEMPO.map((faixa, i) => ({ id: faixa.id, rotulo: faixa.rotulo, n: duracoes.filter((d) => d <= faixa.ate && d > (FAIXAS_TEMPO[i - 1]?.ate ?? -1)).length })),
  };

  /* ── 5) funil (por empresa) ── */
  const funil = [
    { id: 'contatadas', rotulo: 'Empresas contatadas', n: coorte.length },
    { id: 'atenderam', rotulo: 'Atenderam uma ligação', n: coorte.filter((f) => f.atendeu).length },
    { id: 'agendaram', rotulo: 'Reunião agendada', n: coorte.filter((f) => f.t1 != null).length },
    { id: 'compraram', rotulo: 'Venda fechada', n: coorte.filter((f) => f.tVenda != null).length },
  ];

  /* ── 6) evolução: por dia (até 62 dias) ou por semana ── */
  const porSemana = dias > 62;
  const chaveDia = (t) => hojeSP(new Date(t));
  const chaveDoPonto = (dia) => {
    if (!porSemana) return dia;
    const dow = new Date(`${dia}T12:00:00Z`).getUTCDay(); // 0 = domingo
    return somarDias(dia, -((dow + 6) % 7)); // segunda-feira da semana
  };
  const pontos = new Map();
  for (let d = filtros.de; d <= filtros.ate; d = somarDias(d, 1)) {
    const k = chaveDoPonto(d);
    if (!pontos.has(k)) pontos.set(k, { chave: k, ligacoes: 0, atendidas: 0, abordagens: 0, reunioes: 0, buscas: 0 });
  }
  const ponto = (t) => pontos.get(chaveDoPonto(chaveDia(t)));
  for (const c of ligacoes) {
    const p = ponto(ms(c.criado_em));
    if (!p) continue;
    p.ligacoes += 1;
    if (ehAtendida(c)) p.atendidas += 1;
  }
  for (const a of acoes) {
    const p = ponto(ms(a.criado_em));
    if (!p) continue;
    if (a.tipo === 'abordagem-whatsapp') p.abordagens += 1;
    else if (a.tipo === 'busca') p.buscas += 1;
  }
  for (const f of reunioes) {
    const p = ponto(f.t1);
    if (p) p.reunioes += 1;
  }

  /* ── 7) opções dos filtros e atividade recente ── */
  const contagemNicho = new Map();
  for (const f of fichas.values()) contagemNicho.set(f.nichoChave, (contagemNicho.get(f.nichoChave) ?? 0) + 1);
  for (const a of base.acoes) if (a.nicho && !contagemNicho.has(chaveNicho(a.nicho))) contagemNicho.set(chaveNicho(a.nicho), 0); // nicho só buscado (ainda sem cliente salvo)
  const recentes = [...acoes]
    .sort((a, b) => b.criado_em.localeCompare(a.criado_em))
    .slice(0, LIMITES_KPI.acoesNaTela)
    .map((a) => ({ em: a.criado_em, por: a.membro_nome || nomeDe(a.membro_email), tipo: a.tipo, rotulo: TIPOS_ACAO[a.tipo] ?? a.tipo, empresa: fichaDe(a.lead_id)?.lead.nome ?? null, detalhe: detalheDaAcao(a) }));

  return {
    resumo: { ...total, falhas, buscas: total.buscas, empresasSalvas: total.salvos },
    funil,
    tempoAteReuniao,
    porSdr,
    porNicho,
    porPorte: { seguidores: faixas(FAIXAS_SEGUIDORES, faixaDeSeguidores), avaliacoes: faixas(FAIXAS_AVALIACOES, faixaDeAvaliacoes), presenca: porPresenca },
    serie: { granularidade: porSemana ? 'semana' : 'dia', pontos: [...pontos.values()] },
    recentes,
    opcoes: {
      sdrs: [...nomes.entries()].map(([email, nome]) => ({ email, nome })).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
      nichos: [...contagemNicho.entries()].map(([chave, n]) => ({ chave, rotulo: rotuloDoNicho(chave), n })).sort((a, b) => b.n - a.n || a.rotulo.localeCompare(b.rotulo, 'pt-BR')),
    },
  };
}

/** "Atendida" de verdade: a operadora completou E a pessoa não marcou caixa postal/não atendeu/número errado. */
export const ehAtendida = (c) => c.status === 'atendida' && !RESULTADOS_SEM_CONVERSA.includes(c.resultado);
