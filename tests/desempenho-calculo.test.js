// Overview do dia e desempenho por pessoa/nicho: a CONTA, com dados montados à mão (funções puras, sem banco nem relógio próprio).
// "Agora" = quinta 10/12/2026, 12:00 em São Paulo (15:00 UTC). Ontem = quarta 09/12.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { IDS_METRICAS, textoVariacao, variacao } from '../shared/desempenho.js';
import { calcularDesempenho, calcularOverview, extrairEventos } from '../server/lib/desempenho.js';

const AGORA = new Date('2026-12-10T15:00:00Z');
const sp = (dia, hora) => new Date(`${dia}T${hora}:00-03:00`).toISOString(); // horário de Brasília no ano todo (sem horário de verão desde 2019)
const ANA = 'ana@exemplo.com';
const BIA = 'bia@exemplo.com';
const pessoas = [{ email: ANA, nome: 'Ana', funcao: 'sdr' }, { email: BIA, nome: 'Bia', funcao: 'sdr' }];

const leads = [
  { id: 'l1', nome: 'Barbearia Um', nicho: 'Barbearia', categoria: null, sdr_email: ANA, criado_em: sp('2026-12-01', '09:00'), abordado_em: null },
  { id: 'l2', nome: 'Barbearia Dois', nicho: 'barbearia', categoria: null, sdr_email: BIA, criado_em: sp('2026-12-01', '09:00'), abordado_em: sp('2026-12-10', '08:30') },
  { id: 'l3', nome: 'Oficina', nicho: null, categoria: 'Oficina mecânica', sdr_email: ANA, criado_em: sp('2026-12-01', '09:00'), abordado_em: null },
  { id: 'l4', nome: 'Sem nicho', nicho: null, categoria: null, sdr_email: null, criado_em: sp('2026-12-01', '09:00'), abordado_em: null },
];
const lig = (id, lead, membro, status, quando) => ({ id, lead_id: lead, membro_email: membro, membro_nome: membro, status, duracao_s: 0, resultado: null, criado_em: sp(...quando) });
const base = {
  leads,
  pessoas,
  ligacoes: [
    lig('c1', 'l1', ANA, 'atendida', ['2026-12-10', '09:05']), // hoje · 1º contato do l1
    lig('c2', 'l1', ANA, 'nao-atendida', ['2026-12-10', '10:10']),
    lig('c3', 'l3', ANA, 'ocupado', ['2026-12-10', '11:50']),
    lig('c4', 'l3', ANA, 'falhou', ['2026-12-10', '11:55']), // falha técnica: fora
    lig('c5', 'l3', ANA, 'atendida', ['2026-12-10', '12:30']), // depois de "agora": nem existe ainda
    lig('o1', 'l1', ANA, 'atendida', ['2026-12-09', '09:20']), // ontem, até as 12h
    lig('o2', 'l1', BIA, 'atendida', ['2026-12-09', '15:00']), // ontem à tarde: depois das 12h
  ],
  acoes: [
    { id: 'a1', tipo: 'abordagem-whatsapp', lead_id: 'l2', membro_email: BIA, criado_em: sp('2026-12-10', '08:30'), detalhes: {} },
    { id: 'a2', tipo: 'retorno-marcado', lead_id: 'l1', membro_email: ANA, criado_em: sp('2026-12-10', '09:40'), detalhes: {} },
    { id: 'a3', tipo: 'retorno-marcado', lead_id: 'l3', membro_email: ANA, criado_em: sp('2026-12-09', '10:00'), detalhes: {} },
    { id: 'a4', tipo: 'reuniao-marcada', lead_id: 'l1', membro_email: ANA, criado_em: sp('2026-12-10', '10:20'), detalhes: { agendamento: 'g1' } },
    { id: 'a5', tipo: 'venda-registrada', lead_id: 'l1', membro_email: ANA, criado_em: sp('2026-12-10', '11:00'), detalhes: {} },
  ],
  retornosFeitos: [
    { id: 'r1', lead_id: 'l1', feito_em: sp('2026-12-10', '10:00'), feito_por: ANA, responsavel_email: ANA },
    { id: 'r2', lead_id: 'l3', feito_em: sp('2026-12-09', '16:00'), feito_por: BIA, responsavel_email: BIA },
  ],
  agendamentos: [
    { id: 'g1', status: 'confirmado', origem: 'site', inicio: sp('2026-12-10', '11:00'), criado_em: sp('2026-12-10', '10:20') }, // marcada pela Ana, já começou
    { id: 'g2', status: 'confirmado', origem: 'site', inicio: sp('2026-12-11', '10:00'), criado_em: sp('2026-12-10', '07:00') }, // do site, ainda não aconteceu
    { id: 'g3', status: 'cancelado', origem: 'site', inicio: sp('2026-12-10', '09:00'), criado_em: sp('2026-12-09', '09:00') },
  ],
  vendas: [{ lead_id: 'l1', valor_centavos: 250_000, criado_por: 'Ana', criado_em: sp('2026-12-10', '11:00') }],
};

const { eventos, nichos } = extrairEventos(base, AGORA);
const ov = calcularOverview(eventos, AGORA);
const m = (id) => ov.metricas.find((x) => x.id === id);

describe('variação em %', () => {
  test('sobe, desce, igual e "novo" (base zero)', () => {
    assert.deepEqual(variacao(150, 100), { pct: 50, tipo: 'sobe' });
    assert.deepEqual(variacao(75, 100), { pct: 25, tipo: 'desce' });
    assert.deepEqual(variacao(10, 10), { pct: 0, tipo: 'igual' });
    assert.deepEqual(variacao(3, 0), { pct: null, tipo: 'novo' });
    assert.deepEqual(variacao(0, 0), { pct: 0, tipo: 'igual' });
    assert.deepEqual(variacao(1, 3), { pct: 67, tipo: 'desce' });
    assert.equal(textoVariacao(variacao(150, 100)), '▲ 50%');
    assert.equal(textoVariacao(variacao(75, 100)), '▼ 25%');
    assert.equal(textoVariacao(variacao(3, 0)), 'novo');
    assert.equal(textoVariacao(variacao(2, 2)), '= igual');
  });
});

describe('Overview · o dia de hoje comparado com ontem', () => {
  test('tem as sete medidas, na ordem, e o dia certo (relógio de São Paulo)', () => {
    assert.deepEqual(ov.metricas.map((x) => x.id), IDS_METRICAS);
    assert.equal(ov.dia, '2026-12-10');
    assert.equal(ov.horaAtual, 12);
  });

  test('ligações: só as completadas, só até agora; ontem é comparado até a mesma hora', () => {
    assert.equal(m('ligacoes').hoje, 3, 'atendida, sem resposta e ocupado; falha técnica e a de depois de agora ficam de fora');
    assert.equal(m('ligacoes').ontemAteAgora, 1, 'ontem até as 12h');
    assert.equal(m('ligacoes').ontemTotal, 2);
    assert.deepEqual(m('ligacoes').variacao, { pct: 200, tipo: 'sobe' });
  });

  test('desempenho por horário: 09h, 10h e 11h hoje; 09h e 15h ontem', () => {
    assert.equal(m('ligacoes').horasHoje.length, 24);
    assert.deepEqual([9, 10, 11].map((h) => m('ligacoes').horasHoje[h]), [1, 1, 1]);
    assert.equal(m('ligacoes').horasHoje.reduce((a, b) => a + b, 0), 3);
    assert.equal(m('ligacoes').horasOntem[9], 1);
    assert.equal(m('ligacoes').horasOntem[15], 1);
  });

  test('primeiro contato: o 1º de cada empresa, e só conta no dia em que aconteceu', () => {
    // l1: primeira ligação foi ONTEM (o1, 09:20) → não é de hoje. l2: WhatsApp hoje 08:30. l3: ocupado hoje 11:50.
    assert.equal(m('primeiros-contatos').hoje, 2);
    assert.equal(m('primeiros-contatos').ontemTotal, 1);
  });

  test('retornos feitos e agendados', () => {
    assert.equal(m('retornos-feitos').hoje, 1);
    assert.equal(m('retornos-feitos').ontemAteAgora, 0, 'a de ontem foi às 16h: ainda não "aconteceu" até as 12h de ontem');
    assert.equal(m('retornos-feitos').ontemTotal, 1);
    assert.deepEqual(m('retornos-feitos').variacao, { pct: null, tipo: 'novo' });
    assert.equal(m('retornos-agendados').hoje, 1);
    assert.equal(m('retornos-agendados').ontemTotal, 1);
  });

  test('reuniões agendadas (qualquer origem, inclusive cancelada depois) e feitas (confirmadas que já começaram)', () => {
    assert.equal(m('reunioes-agendadas').hoje, 2, 'g1 e g2 foram criadas hoje');
    assert.equal(m('reunioes-agendadas').ontemTotal, 1, 'g3 foi criada ontem');
    assert.equal(m('reunioes-feitas').hoje, 1, 'só g1: g2 é amanhã e g3 foi cancelada');
  });

  test('contratos: valor em centavos e quantidade', () => {
    assert.equal(m('contratos').hoje, 250_000);
    assert.equal(m('contratos').qtd.hoje, 1);
    assert.equal(m('contratos').horasHoje[11], 250_000);
    assert.equal(m('contratos').ontemTotal, 0);
    assert.deepEqual(m('contratos').variacao, { pct: null, tipo: 'novo' });
  });

  test('sem nada: tudo zero e "igual"', () => {
    const vazio = calcularOverview(extrairEventos({}, AGORA).eventos, AGORA);
    for (const x of vazio.metricas) {
      assert.equal(x.hoje, 0);
      assert.deepEqual(x.variacao, { pct: 0, tipo: 'igual' });
    }
  });
});

describe('Desempenho por pessoa e por nicho', () => {
  const d = calcularDesempenho(eventos, { de: '2026-12-10', ate: '2026-12-10', pessoas, nichos }, AGORA);
  const pessoa = (email) => d.pessoas.find((p) => p.email === email);

  test('cada pessoa recebe o que fez; quem não fez nada aparece zerada', () => {
    assert.equal(pessoa(ANA).metricas.ligacoes.atual, 3);
    assert.equal(pessoa(BIA).metricas.ligacoes.atual, 0);
    assert.equal(pessoa(BIA).metricas['primeiros-contatos'].atual, 1, 'a abordagem do l2');
    assert.equal(pessoa(ANA).metricas['primeiros-contatos'].atual, 1, 'o l3 (ocupado às 11:50)');
    assert.equal(pessoa(ANA).metricas['retornos-feitos'].atual, 1);
    assert.equal(pessoa(ANA).metricas['reunioes-agendadas'].atual, 1, 'g1 saiu do cartão do CRM da Ana');
  });

  test('a venda vai para quem a registrou (pela ação do mesmo cliente) e traz valor e quantidade', () => {
    assert.equal(pessoa(ANA).metricas.contratos.atual, 250_000);
    assert.equal(pessoa(ANA).metricas.contratos.quantidade, 1);
    assert.equal(pessoa(BIA).metricas.contratos.atual, 0);
  });

  test('reunião que veio do site (ninguém marcou) fica em "sem responsável", e o total fecha com a soma', () => {
    assert.equal(d.semResponsavel.metricas['reunioes-agendadas'].atual, 1, 'g2');
    const soma = (id) => d.pessoas.reduce((t, p) => t + p.metricas[id].atual, 0) + (d.semResponsavel?.metricas[id].atual ?? 0);
    for (const id of IDS_METRICAS) assert.equal(d.total[id].atual, soma(id), id);
  });

  test('comparação com o período anterior de mesmo tamanho, cortado no mesmo ponto', () => {
    assert.deepEqual(d.comparadoCom, { de: '2026-12-09', ate: '2026-12-09' });
    assert.equal(pessoa(ANA).metricas.ligacoes.anterior, 1, 'ontem até as 12h');
    assert.deepEqual(pessoa(ANA).metricas.ligacoes.variacao, { pct: 200, tipo: 'sobe' });
    assert.equal(d.total.ligacoes.anterior, 1);
  });

  test('por nicho: agrupa sem acento/maiúscula, usa a categoria quando falta o nicho e junta o que não tem', () => {
    const nome = (l) => l.rotulo;
    assert.deepEqual(d.nichos.map(nome).sort(), ['Barbearia', 'Oficina mecânica', 'Sem nicho informado'].sort().filter((x) => d.nichos.some((l) => l.rotulo === x)));
    const barb = d.nichos.find((l) => l.chave === 'barbearia');
    assert.equal(barb.metricas.ligacoes.atual, 2, 'c1 e c2 (l1) — l2 não teve ligação');
    assert.equal(barb.metricas['primeiros-contatos'].atual, 1, 'só o l2 foi contatado hoje (o l1 foi ontem)');
    assert.equal(barb.metricas.contratos.atual, 250_000);
    const oficina = d.nichos.find((l) => l.rotulo === 'Oficina mecânica');
    assert.equal(oficina.metricas.ligacoes.atual, 1);
  });

  test('período de 7 dias: o anterior tem o mesmo tamanho e termina antes', () => {
    const s = calcularDesempenho(eventos, { de: '2026-12-04', ate: '2026-12-10', pessoas, nichos }, AGORA);
    assert.equal(s.periodo.dias, 7);
    assert.deepEqual(s.comparadoCom, { de: '2026-11-27', ate: '2026-12-03' });
    assert.equal(s.total.ligacoes.atual, 5, 'as 3 de hoje + as 2 de ontem');
  });

  test('ordena quem mais fechou/marcou/ligou primeiro; pessoa desconhecida na equipe aparece pelo e-mail', () => {
    assert.equal(d.pessoas[0].email, ANA);
    const extra = extrairEventos({ ...base, ligacoes: [...base.ligacoes, lig('x', 'l1', 'ex@exemplo.com', 'atendida', ['2026-12-10', '09:00'])] }, AGORA);
    const r = calcularDesempenho(extra.eventos, { de: '2026-12-10', ate: '2026-12-10', pessoas, nichos: extra.nichos }, AGORA);
    assert.equal(r.pessoas.find((p) => p.email === 'ex@exemplo.com').nome, 'ex@exemplo.com');
  });
});
