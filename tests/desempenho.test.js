// Overview e desempenho por pessoa/nicho, de ponta a ponta (HTTP real, sessão real, memória). Relógio: quinta 10/12/2026, 12:00 em São Paulo.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { cliente, entrarComo, subir } from './ajuda.js';

const ZAP = (n) => `55119888877${String(n).padStart(2, '0')}`;

describe('Overview e desempenho · acesso, validação e números', () => {
  let s;
  let dono;
  let ana;
  let sara;
  before(async () => {
    s = await subir({ limites: { desempenho: 10_000, painel: 10_000, crmEscrita: 10_000 } });
    dono = await entrarComo(s);
    await dono.post('/api/admin/equipe', { email: 'ana@exemplo.com', nome: 'Ana Souza', papel: 'membro', funcao: 'sdr', permissoes: ['sdr', 'crm'] });
    await dono.post('/api/admin/equipe', { email: 'gil@exemplo.com', nome: 'Gil Gestor', papel: 'admin', funcao: 'gestao', permissoes: [] });
    await dono.post('/api/admin/equipe', { email: 'sara@exemplo.com', nome: 'Sara Suporte', papel: 'membro', funcao: 'atendente', permissoes: ['suporte'] });
    ana = await entrarComo(s, 'ana@exemplo.com');
    sara = await entrarComo(s, 'sara@exemplo.com');
  });
  after(() => s.fechar());

  const metrica = (r, id) => r.metricas.find((m) => m.id === id);

  test('sem sessão: 401 nas duas rotas; Overview vale para QUALQUER pessoa logada; desempenho por pessoa só para acesso total', async () => {
    assert.equal((await cliente(s.url).get('/api/admin/overview')).status, 401);
    assert.equal((await cliente(s.url).get('/api/admin/desempenho')).status, 401);
    for (const quem of [dono, ana, sara]) assert.equal((await quem.get('/api/admin/overview')).status, 200);
    assert.equal((await ana.get('/api/admin/desempenho')).status, 403);
    assert.equal((await sara.get('/api/admin/desempenho')).status, 403);
    const gil = await entrarComo(s, 'gil@exemplo.com');
    assert.equal((await gil.get('/api/admin/desempenho')).status, 200);
    assert.equal((await dono.get('/api/admin/desempenho')).status, 200);
    assert.match((await dono.get('/api/admin/overview')).headers.get('cache-control'), /no-store/);
  });

  test('só leitura e entrada validada', async () => {
    assert.equal((await dono.get('/api/admin/desempenho?periodo=ontem')).status, 422);
    assert.equal((await dono.get('/api/admin/desempenho?periodo=7d&extra=1')).status, 422);
    assert.equal((await dono.get('/api/admin/desempenho?periodo=custom')).status, 422, 'datas livres não existem aqui');
    for (const p of ['hoje', '7d', '30d', 'mes']) assert.equal((await dono.get(`/api/admin/desempenho?periodo=${p}`)).status, 200, p);
    assert.equal((await dono.post('/api/admin/overview', {})).status, 404);
    assert.equal((await dono.apagar('/api/admin/desempenho')).status, 404);
  });

  test('estrutura: sete medidas com 24 horas; dia no relógio de São Paulo', async () => {
    const r = (await dono.get('/api/admin/overview')).json;
    assert.equal(r.dia, '2026-12-10');
    assert.equal(r.metricas.length, 7);
    for (const m of r.metricas) {
      assert.equal(m.horasHoje.length, 24);
      assert.equal(m.horasOntem.length, 24);
      assert.ok('variacao' in m);
    }
    assert.equal(r.podeVerValores, true);
  });

  test('o que a equipe faz aparece nos números (hoje) e por pessoa', async () => {
    const zeca = (await ana.post('/api/admin/sdr/salvar', { empresa: { nome: 'Barbearia do Zeca', whatsapp: ZAP(1), categoria: 'Barbearia', nicho: 'Barbearia' } })).json.lead;
    const l = await s.repo.criarLigacao({ leadId: zeca.id, numero: '+5511988887701', nome: 'x', membroEmail: 'ana@exemplo.com', membroNome: 'Ana Souza' });
    const callSid = `CA${'b'.repeat(32)}`;
    await s.repo.iniciarLigacao(l.id, { callSid, em: s.relogio.t });
    await s.servicos.ligacoes.aoTerminar(l.id, { CallSid: callSid, DialCallStatus: 'no-answer', DialCallDuration: '0' });
    assert.equal((await ana.post(`/api/admin/crm/leads/${zeca.id}/retornos`, { data: '2026-12-11', hora: '10:00', nota: '' })).status, 201);
    const m = await ana.post(`/api/admin/crm/leads/${zeca.id}/reuniao`, { email: 'zeca@exemplo.com', data: '2026-12-11', hora: '14:00' });
    assert.equal(m.status, 201, JSON.stringify(m.json));
    const v = await dono.post(`/api/admin/crm/leads/${zeca.id}/vendas`, { valorCentavos: 300_000, forma: 'pix', parcelas: [{ valorCentavos: 300_000, vencimento: '2026-12-20' }] });
    assert.equal(v.status, 201, JSON.stringify(v.json));
    await new Promise((ok) => setTimeout(ok, 20));
    s.servicos.desempenho.limparCache();

    const r = (await dono.get('/api/admin/overview')).json;
    assert.equal(metrica(r, 'ligacoes').hoje, 1);
    assert.equal(metrica(r, 'primeiros-contatos').hoje, 1);
    assert.equal(metrica(r, 'retornos-agendados').hoje, 1);
    assert.equal(metrica(r, 'reunioes-agendadas').hoje, 1);
    assert.equal(metrica(r, 'reunioes-feitas').hoje, 0, 'a reunião é amanhã');
    assert.equal(metrica(r, 'contratos').hoje, 300_000);
    assert.deepEqual(metrica(r, 'ligacoes').variacao, { pct: null, tipo: 'novo' }, 'ontem foi zero');
    assert.equal(metrica(r, 'ligacoes').horasHoje[12], 1);

    const d = (await dono.get('/api/admin/desempenho?periodo=hoje')).json;
    const a = d.pessoas.find((p) => p.email === 'ana@exemplo.com');
    assert.equal(a.metricas.ligacoes.atual, 1);
    assert.equal(a.metricas['reunioes-agendadas'].atual, 1);
    assert.equal(a.metricas['retornos-agendados'].atual, 1);
    assert.equal(d.pessoas.find((p) => p.email === 'sara@exemplo.com').metricas.ligacoes.atual, 0, 'quem não fez nada aparece zerada');
    const contratos = d.total.contratos;
    assert.equal(contratos.atual, 300_000);
    assert.equal(contratos.quantidade, 1);
    const donos = d.pessoas.filter((p) => p.metricas.contratos.atual === 300_000);
    assert.equal(donos.length, 1, 'a venda é de UMA pessoa: quem a registrou (o dono, não a Ana)');
    assert.notEqual(donos[0].email, 'ana@exemplo.com');
    const nicho = d.nichos.find((n) => n.chave === 'barbearia');
    assert.equal(nicho.metricas.ligacoes.atual, 1);
    assert.equal(nicho.metricas.contratos.atual, 300_000);
  });

  test('quem não tem acesso total vê quantos contratos, mas NÃO o valor em dinheiro', async () => {
    const r = (await ana.get('/api/admin/overview')).json;
    const c = metrica(r, 'contratos');
    assert.equal(r.podeVerValores, false);
    assert.equal(c.restrito, true);
    assert.equal(c.hoje, 1, 'a quantidade');
    assert.ok(!JSON.stringify(r).includes('300000'), 'o valor não sai do servidor');
    assert.ok(c.horasHoje.every((h) => h === 0));
  });

  test('a navegação para a aba Overview entra no contador de atividade', async () => {
    const r = await ana.post('/api/admin/atividade', { eventos: [{ t: 'navegacao', secao: 'overview' }] });
    assert.equal(r.status, 200, JSON.stringify(r.json));
  });

  test('o resultado fica guardado por alguns segundos (várias telas abertas não repetem a leitura pesada)', async () => {
    let leituras = 0;
    const original = s.repo.kpiLeads;
    s.repo.kpiLeads = async (...a) => {
      leituras += 1;
      return original.apply(s.repo, a);
    };
    s.servicos.desempenho.limparCache();
    await Promise.all([dono.get('/api/admin/overview'), ana.get('/api/admin/overview'), dono.get('/api/admin/desempenho?periodo=7d')]);
    s.repo.kpiLeads = original;
    assert.equal(leituras, 1);
  });
});
