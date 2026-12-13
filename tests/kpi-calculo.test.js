// KPI do SDR: a conta, com dados montados à mão (função pura, sem banco nem relógio). Hoje = sábado 12/12/2026, 12:00 em São Paulo.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { calcularKpis, ehAtendida, resolverPeriodo } from '../server/lib/kpi.js';
import { FAIXAS_AVALIACOES, FAIXAS_SEGUIDORES, IDS_TIPOS_ACAO, chaveNicho, faixaDeAvaliacoes, faixaDeSeguidores, formatarPercentual, formatarReais, formatarTempo } from '../shared/kpi.js';

const AGORA = new Date('2026-12-12T15:00:00Z');
const ANA = 'ana@exemplo.com';
const BIA = 'bia@exemplo.com';
const PESSOAS = [{ email: ANA, nome: 'Ana Souza' }, { email: BIA, nome: 'Bia Lima' }];
const PERIODO = { de: '2026-12-01', ate: '2026-12-12' };
const H = 3600;

let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const lead = (extra) => ({ id: id(), nome: 'Empresa', nicho: null, categoria: null, regiao: null, seguidores: null, instagram: null, avaliacoes: null, nota: null, site: null, whatsapp: null, google_status: null, etapa: 'primeiro-contato', sdr_email: ANA, origem: 'sdr', criado_em: '2026-11-30T12:00:00Z', abordado_em: null, ...extra });
const lig = (l, quem, status, quando, extra = {}) => ({ id: id(), lead_id: l?.id ?? null, membro_email: quem, membro_nome: '', status, duracao_s: status === 'atendida' ? 60 : 0, resultado: null, criado_em: quando, ...extra });
const acao = (tipo, quem, quando, extra = {}) => ({ id: id(), tipo, membro_email: quem, membro_nome: '', lead_id: null, nicho: null, regiao: null, detalhes: {}, criado_em: quando, ...extra });

function cenario() {
  const A = lead({ nome: 'Barbearia A', nicho: 'Barbearia', instagram: 'a', seguidores: 12_500, google_status: 'on', avaliacoes: 132, whatsapp: '5511988887777', sdr_email: ANA });
  const B = lead({ nome: 'Barbearia B', nicho: ' barbearia ', instagram: 'b', seguidores: 800, google_status: 'off', sdr_email: ANA });
  const C = lead({ nome: 'Pet C', nicho: 'Pet shop', site: 'https://c.com.br', sdr_email: BIA });
  const D = lead({ nome: 'Padaria D', categoria: 'Padaria', sdr_email: BIA });
  const E = lead({ nome: 'Pet E', nicho: 'Pet shop', sdr_email: ANA, abordado_em: '2026-11-20T13:00:00Z' }); // 1º contato ANTES do período
  const F = lead({ nome: 'Ótica F', nicho: 'Ótica', sdr_email: BIA, criado_em: '2026-12-09T12:00:00Z' }); // reunião sem contato registrado
  const ligacoes = [
    lig(A, ANA, 'nao-atendida', '2026-12-01T13:00:00Z'),
    lig(A, ANA, 'atendida', '2026-12-02T13:00:00Z', { duracao_s: 100, resultado: 'conversou' }),
    lig(B, ANA, 'atendida', '2026-12-03T13:00:00Z', { duracao_s: 20, resultado: 'caixa-postal' }), // atendeu a caixa postal: NÃO conta
    lig(B, ANA, 'falhou', '2026-12-03T14:00:00Z'), // falha técnica: fora da conta
    lig(C, BIA, 'ocupado', '2026-12-04T14:00:00Z'),
    lig(C, BIA, 'atendida', '2026-12-05T14:00:00Z', { duracao_s: 60 }),
    lig(E, ANA, 'atendida', '2026-12-06T14:00:00Z', { duracao_s: 30 }),
    lig(null, BIA, 'cancelada', '2026-12-07T14:00:00Z'), // ligação sem cliente do CRM
    lig(D, BIA, 'preparada', '2026-12-07T15:00:00Z'), // nunca discou
    lig(E, ANA, 'nao-atendida', '2026-11-25T14:00:00Z'), // antes do período
  ];
  const acoes = [
    acao('busca', ANA, '2026-12-01T12:00:00Z', { nicho: 'Barbearia', regiao: 'Pinheiros' }),
    acao('busca', BIA, '2026-12-02T12:00:00Z', { nicho: 'Pet shop' }),
    acao('busca', BIA, '2026-11-10T12:00:00Z', { nicho: 'Pet shop' }), // antes do período
    acao('lead-salvo', ANA, '2026-12-01T12:05:00Z', { lead_id: A.id }),
    acao('lead-salvo', ANA, '2026-12-01T12:06:00Z', { lead_id: B.id }),
    acao('lead-salvo', BIA, '2026-12-02T12:05:00Z', { lead_id: C.id }),
    acao('abordagem-whatsapp', BIA, '2026-12-08T13:00:00Z', { lead_id: D.id }),
    acao('reuniao-marcada', ANA, '2026-12-04T13:00:00Z', { lead_id: A.id }),
    acao('reuniao-marcada', ANA, '2026-12-10T13:00:00Z', { lead_id: A.id }), // a 2ª não muda nada: vale a PRIMEIRA
    acao('etapa-alterada', BIA, '2026-12-06T13:00:00Z', { lead_id: C.id, detalhes: { de: 'primeiro-contato', para: 'reuniao-agendada' } }),
    acao('etapa-alterada', BIA, '2026-12-06T13:30:00Z', { lead_id: D.id, detalhes: { de: 'primeiro-contato', para: 'lead-quente' } }), // não é reunião
    acao('reuniao-marcada', BIA, '2026-12-09T18:00:00Z', { lead_id: F.id }),
  ];
  const vendas = [{ lead_id: A.id, valor_centavos: 500_000, criado_em: '2026-12-10T12:00:00Z' }];
  return { base: { leads: [A, B, C, D, E, F], ligacoes, acoes, vendas, pessoas: PESSOAS }, A, B, C, D, E, F };
}

const linha = (lista, chave) => lista.find((l) => l.chave === chave);

describe('KPI · período', () => {
  test('resolve no relógio de São Paulo (hoje, 7 dias, 30 dias, este mês) e recorta o futuro', () => {
    assert.deepEqual(resolverPeriodo({ periodo: 'hoje' }, AGORA), { periodo: 'hoje', de: '2026-12-12', ate: '2026-12-12', dias: 1 });
    assert.deepEqual(resolverPeriodo({ periodo: '7d' }, AGORA), { periodo: '7d', de: '2026-12-06', ate: '2026-12-12', dias: 7 });
    assert.equal(resolverPeriodo({}, AGORA).de, '2026-11-13', 'o padrão é 30 dias');
    assert.equal(resolverPeriodo({ periodo: '90d' }, AGORA).dias, 90);
    assert.deepEqual(resolverPeriodo({ periodo: 'mes' }, AGORA), { periodo: 'mes', de: '2026-12-01', ate: '2026-12-12', dias: 12 });
    assert.equal(resolverPeriodo({ periodo: 'custom', de: '2026-12-01', ate: '2027-03-01' }, AGORA).ate, '2026-12-12', 'o futuro não tem número');
    assert.equal(resolverPeriodo({ periodo: 'custom', de: '2030-01-01', ate: '2030-01-05' }, AGORA).de, '2026-12-12');
  });

  test('perto da meia-noite: 02:30 UTC ainda é "ontem" em São Paulo', () => {
    assert.equal(resolverPeriodo({ periodo: 'hoje' }, new Date('2026-12-13T02:30:00Z')).de, '2026-12-12');
  });
});

describe('KPI · ligações e atendimento', () => {
  const { base } = cenario();
  const r = calcularKpis(base, PERIODO, AGORA);

  test('conta só as ligações completadas no período; falha técnica e "preparada" ficam de fora', () => {
    assert.equal(r.resumo.ligacoes, 7);
    assert.equal(r.resumo.falhas, 1);
  });

  test('"atendida" exclui caixa postal; taxa = atendidas ÷ feitas; duração média só das atendidas', () => {
    assert.equal(r.resumo.atendidas, 3, 'l2, l6 e l7 (a de caixa postal não)');
    assert.equal(r.resumo.taxaAtendimento, 3 / 7);
    assert.equal(r.resumo.conversas, 1);
    assert.equal(r.resumo.duracaoMediaSeg, Math.round((100 + 60 + 30) / 3));
    assert.equal(ehAtendida({ status: 'atendida', resultado: 'conversou' }), true);
    assert.equal(ehAtendida({ status: 'atendida', resultado: 'numero-errado' }), false);
    assert.equal(ehAtendida({ status: 'ocupado' }), false);
  });

  test('sem nenhuma ligação, a taxa é "sem base" (null), nunca 0% nem NaN', () => {
    const vazio = calcularKpis({ leads: [], ligacoes: [], acoes: [], vendas: [], pessoas: [] }, PERIODO, AGORA);
    assert.equal(vazio.resumo.taxaAtendimento, null);
    assert.equal(vazio.resumo.taxaAgendamento, null);
    assert.equal(vazio.tempoAteReuniao.medianaSeg, null);
    assert.equal(formatarPercentual(null), '—');
  });
});

describe('KPI · agendamento e tempo até a reunião', () => {
  const { base } = cenario();
  const r = calcularKpis(base, PERIODO, AGORA);

  test('empresas contatadas = primeiro contato dentro do período (quem já foi contatado antes não entra de novo)', () => {
    assert.equal(r.resumo.leads, 5, 'A, B, C, D e F (E foi contatada em novembro)');
    assert.deepEqual(r.funil.map((f) => [f.id, f.n]), [['contatadas', 5], ['atenderam', 2], ['agendaram', 3], ['compraram', 1]]);
  });

  test('reunião = a PRIMEIRA entre "reunião marcada" e "etapa → Reunião agendada"; mover para outra etapa não conta', () => {
    assert.equal(r.resumo.agendados, 3, 'A (reunião marcada), C (etapa) e F (reunião sem contato)');
    assert.equal(r.resumo.reunioes, 3);
    assert.equal(r.resumo.taxaAgendamento, 3 / 5);
  });

  test('tempo do 1º contato até a reunião: mediana, média, faixas; sem contato registrado vale desde que o cliente foi salvo', () => {
    const t = r.tempoAteReuniao;
    assert.equal(t.n, 3);
    assert.deepEqual([t.minimoSeg, t.medianaSeg, t.maximoSeg], [6 * H, 47 * H, 72 * H], 'F = 6 h, C = 47 h, A = 72 h');
    // 72 h exatas ainda são "1 a 3 dias" (o limite de cada faixa vale para ela)
    assert.equal(t.mediaSeg, Math.round((6 * H + 47 * H + 72 * H) / 3));
    assert.deepEqual(t.faixas.map((f) => [f.id, f.n]), [['hora', 0], ['dia', 1], ['tres-dias', 2], ['semana', 0], ['mais', 0]]);
    assert.equal(r.resumo.tempoMedianoSeg, 47 * H);
  });

  test('uma reunião agendada depois do período não entra nas reuniões do período nem na taxa de quem foi contatado antes', () => {
    const ate = calcularKpis(base, { de: '2026-12-01', ate: '2026-12-03' }, AGORA);
    assert.equal(ate.resumo.reunioes, 0, 'nenhuma reunião marcada até 03/12');
    assert.equal(ate.resumo.leads, 2, 'A (01/12) e B (03/12)');
    assert.equal(ate.resumo.agendados, 1, 'A virou reunião depois, e a coorte olha até hoje');
  });
});

describe('KPI · por SDR, nicho e porte', () => {
  const { base } = cenario();
  const r = calcularKpis(base, PERIODO, AGORA);

  test('por SDR: ligações de quem ligou; taxas por empresa da SDR dona do cliente; nomes da equipe', () => {
    const ana = linha(r.porSdr, ANA);
    const bia = linha(r.porSdr, BIA);
    assert.equal(ana.rotulo, 'Ana Souza');
    assert.deepEqual([ana.ligacoes, ana.atendidas, ana.leads, ana.agendados, ana.buscas, ana.salvos], [4, 2, 2, 1, 1, 2]);
    assert.deepEqual([bia.ligacoes, bia.atendidas, bia.leads, bia.agendados, bia.abordagens, bia.buscas], [3, 1, 3, 2, 1, 1]);
    assert.equal(bia.taxaAgendamento, 2 / 3);
    assert.equal(ana.vendas, 1);
    assert.equal(ana.valorCentavos, 500_000);
  });

  test('por nicho: "Barbearia" e " barbearia " são o mesmo; sem nicho usa a categoria; ligação sem cliente vai para "Sem nicho"', () => {
    const barbearia = linha(r.porNicho, 'barbearia');
    assert.equal(barbearia.rotulo, 'Barbearia');
    assert.deepEqual([barbearia.leads, barbearia.ligacoes, barbearia.atendidas, barbearia.agendados, barbearia.vendas], [2, 3, 1, 1, 1]);
    assert.equal(barbearia.taxaAtendimento, 1 / 3);
    const pet = linha(r.porNicho, 'pet shop');
    assert.deepEqual([pet.leads, pet.ligacoes, pet.atendidas], [1, 3, 2], 'a ligação de E conta nas ligações mesmo ela estando fora da coorte');
    assert.equal(linha(r.porNicho, 'padaria').abordagens, 1, 'categoria do Google quando não há nicho');
    assert.equal(linha(r.porNicho, 'padaria').taxaAtendimento, null);
    assert.equal(linha(r.porNicho, 'sem nicho informado').ligacoes, 1);
    assert.equal(linha(r.porNicho, 'otica').agendados, 1, 'o nicho aparece sem acento nem maiúscula na chave');
  });

  test('por tamanho na mídia: seguidores, avaliações do Google e presença digital', () => {
    const seg = Object.fromEntries(r.porPorte.seguidores.map((l) => [l.chave, l.leads]));
    assert.deepEqual(seg, { 'sem-instagram': 3, 'ate-1k': 1, '10k-50k': 1 });
    assert.deepEqual(r.porPorte.seguidores.map((l) => l.chave), ['sem-instagram', 'ate-1k', '10k-50k'], 'na ordem das faixas, não na do volume');
    const av = Object.fromEntries(r.porPorte.avaliacoes.map((l) => [l.chave, l.leads]));
    assert.deepEqual(av, { 'sem-ficha': 1, 'nao-verificado': 3, '50-199': 1 });
    const pres = Object.fromEntries(r.porPorte.presenca.map((l) => [l.chave, l.leads]));
    assert.equal(pres.instagram, 2);
    assert.equal(pres['sem-instagram'], 3);
    assert.equal(pres.site, 1, 'só a C tem site próprio');
    assert.equal(pres.whatsapp, 1);
  });

  test('faixas: limites exatos (999/1000, 9/10, 49/50, 199/200)', () => {
    const ig = (seguidores) => ({ instagram: 'x', seguidores });
    assert.deepEqual([999, 1000, 9999, 10_000, 49_999, 50_000].map((s) => faixaDeSeguidores(ig(s))), ['ate-1k', '1k-10k', '1k-10k', '10k-50k', '10k-50k', '50k-mais']);
    assert.equal(faixaDeSeguidores({ instagram: 'x', seguidores: null }), 'sem-numero');
    assert.equal(faixaDeSeguidores({ instagram: null }), 'sem-instagram');
    const g = (avaliacoes) => ({ google_status: 'on', avaliacoes });
    assert.deepEqual([0, 9, 10, 49, 50, 199, 200].map((a) => faixaDeAvaliacoes(g(a))), ['ate-9', 'ate-9', '10-49', '10-49', '50-199', '50-199', '200-mais']);
    assert.equal(faixaDeAvaliacoes({ google_status: 'on', avaliacoes: null }), 'sem-numero');
    assert.equal(faixaDeAvaliacoes({ google_status: 'desconhecido' }), 'nao-verificado');
    assert.equal(FAIXAS_SEGUIDORES.length, 6);
    assert.equal(FAIXAS_AVALIACOES.length, 7);
  });

  test('filtros de SDR e de nicho valem para ligações, empresas e ações ao mesmo tempo', () => {
    const soAna = calcularKpis(base, { ...PERIODO, sdr: ANA }, AGORA);
    assert.deepEqual([soAna.resumo.ligacoes, soAna.resumo.leads, soAna.resumo.reunioes, soAna.resumo.buscas], [4, 2, 1, 1]);
    assert.deepEqual(soAna.porSdr.map((l) => l.chave), [ANA]);
    const soBarbearia = calcularKpis(base, { ...PERIODO, nicho: chaveNicho('Barbearia') }, AGORA);
    assert.deepEqual([soBarbearia.resumo.ligacoes, soBarbearia.resumo.leads, soBarbearia.resumo.reunioes, soBarbearia.resumo.vendas], [3, 2, 1, 1]);
    const nenhum = calcularKpis(base, { ...PERIODO, nicho: 'nicho-que-nao-existe' }, AGORA);
    assert.equal(nenhum.resumo.ligacoes + nenhum.resumo.leads + nenhum.resumo.reunioes, 0);
  });

  test('vendas e "compraram" saem das vendas do CRM, no período', () => {
    assert.equal(r.resumo.vendas, 1);
    assert.equal(r.resumo.valorCentavos, 500_000);
    const antes = calcularKpis(base, { de: '2026-12-01', ate: '2026-12-09' }, AGORA);
    assert.equal(antes.resumo.vendas, 0, 'a venda foi em 10/12');
  });
});

describe('KPI · evolução, opções e atividade recente', () => {
  const { base } = cenario();
  const r = calcularKpis(base, PERIODO, AGORA);

  test('uma barra por dia (dia de São Paulo); ligações, atendidas, abordagens, reuniões e buscas no dia certo', () => {
    assert.equal(r.serie.granularidade, 'dia');
    assert.equal(r.serie.pontos.length, 12);
    const dia = (d) => r.serie.pontos.find((p) => p.chave === d);
    assert.deepEqual([dia('2026-12-02').ligacoes, dia('2026-12-02').atendidas, dia('2026-12-02').buscas], [1, 1, 1]);
    assert.equal(dia('2026-12-04').reunioes, 1);
    assert.equal(dia('2026-12-08').abordagens, 1);
    const soma = (campo) => r.serie.pontos.reduce((t, p) => t + p[campo], 0);
    assert.equal(soma('ligacoes'), r.resumo.ligacoes);
    assert.equal(soma('reunioes'), r.resumo.reunioes);
  });

  test('períodos longos viram semanas (segunda-feira) e nenhum dia fica de fora', () => {
    const longo = calcularKpis(base, { de: '2026-09-01', ate: '2026-12-12' }, AGORA);
    assert.equal(longo.serie.granularidade, 'semana');
    assert.equal(longo.serie.pontos[0].chave, '2026-08-31', '01/09/2026 é terça: a semana começa na segunda');
    assert.equal(longo.serie.pontos.reduce((t, p) => t + p.ligacoes, 0), longo.resumo.ligacoes);
  });

  test('opções dos filtros: toda a equipe e os nichos (também os só buscados), do maior para o menor', () => {
    assert.deepEqual(r.opcoes.sdrs.map((s) => s.nome), ['Ana Souza', 'Bia Lima']);
    const chaves = r.opcoes.nichos.map((x) => x.chave);
    assert.ok(chaves.includes('barbearia') && chaves.includes('pet shop') && chaves.includes('padaria'));
    assert.equal(r.opcoes.nichos[0].chave, 'barbearia', 'o mais frequente primeiro (2 clientes)');
  });

  test('atividade recente: mais nova primeiro, com nome de quem fez, empresa e resumo curto — sem e-mail', () => {
    const topo = r.recentes[0];
    assert.equal(topo.rotulo, 'Marcou uma reunião');
    assert.equal(topo.empresa, 'Barbearia A');
    assert.ok(r.recentes.every((a, i, v) => !i || v[i - 1].em >= a.em));
    assert.ok(!JSON.stringify(r.recentes).includes('@'), 'nada de e-mail na lista');
    const etapa = r.recentes.find((a) => a.tipo === 'etapa-alterada' && a.empresa === 'Padaria D');
    assert.equal(etapa.detalhe, 'Primeiro contato → Lead quente');
  });

  test('todo tipo de ação conhecido tem rótulo; formatadores', () => {
    for (const tipo of IDS_TIPOS_ACAO) assert.ok(typeof tipo === 'string' && tipo.length > 2);
    assert.equal(formatarPercentual(0.4321), '43,2%');
    assert.equal(formatarPercentual(1), '100%');
    assert.equal(formatarTempo(45), '45 s');
    assert.equal(formatarTempo(5430), '1 h 30 min');
    assert.equal(formatarTempo(200_000), '2 d 7 h');
    assert.equal(formatarTempo(null), '—');
    assert.match(formatarReais(123_456), /1\.234,56/);
    assert.equal(chaveNicho('  Ótica   Visão '), 'otica visao');
  });
});
