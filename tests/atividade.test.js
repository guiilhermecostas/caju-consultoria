// Contador de tempo e atividade da equipe: soma, privacidade, permissões e limites.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { formatarDuracao, limparAlvo } from '../shared/atividade.js';
import { blocosDeAtividade, somarAtividade } from '../server/services/atividade.js';
import { cliente, entrarComo, subir } from './ajuda.js';

const ev = (email, tipo, em, extra = {}) => ({ email, nome: email.split('@')[0], tipo, secao: null, alvo: null, em, ...extra });
const esperar = async (cond, ms = 1000) => {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    if (await cond()) return;
    await new Promise((ok) => setTimeout(ok, 10));
  }
  throw new Error('tempo esgotado esperando a condição');
};

describe('funções puras', () => {
  test('formatarDuracao e limparAlvo', () => {
    assert.equal(formatarDuracao(0), '0 min');
    assert.equal(formatarDuracao(90), '1 min');
    assert.equal(formatarDuracao(5430), '1 h 30 min');
    assert.equal(formatarDuracao(-5), '0 min');
    assert.equal(limparAlvo('  Enviar “Olá” · (11) 95555-4444  '), 'Enviar “Olá” · (11) …-…', 'telefone longo some');
    assert.equal(limparAlvo('CNPJ 12345678000190'), 'CNPJ …');
    assert.equal(limparAlvo('a'.repeat(200)).length, 60);
    assert.equal(limparAlvo('x\u0000y\n\tz'), 'x y z');
  });

  test('somarAtividade: tempo ativo conta intervalos de 30 s DISTINTOS (duas abas não dobram), por dia de São Paulo', () => {
    const e = [
      ev('ana@x.com', 'entrada', '2026-12-10T12:00:00.000Z'),
      ev('ana@x.com', 'ativo', '2026-12-10T12:00:05.000Z', { secao: 'crm' }),
      ev('ana@x.com', 'ativo', '2026-12-10T12:00:20.000Z', { secao: 'crm' }), // mesmo intervalo de 30 s da anterior (outra aba)
      ev('ana@x.com', 'ativo', '2026-12-10T12:00:40.000Z', { secao: 'sdr' }),
      ev('ana@x.com', 'clique', '2026-12-10T12:00:41.000Z', { alvo: 'Salvar dados' }),
      ev('ana@x.com', 'navegacao', '2026-12-10T12:00:42.000Z', { secao: 'sdr' }),
      // 02:30 UTC de 11/12 = 23:30 de 10/12 em São Paulo; 03:30 UTC = 00:30 de 11/12
      ev('ana@x.com', 'ativo', '2026-12-11T02:30:00.000Z', { secao: 'crm' }),
      ev('ana@x.com', 'ativo', '2026-12-11T03:30:00.000Z', { secao: 'crm' }),
      ev('bia@x.com', 'ativo', '2026-12-10T12:00:10.000Z', { secao: 'meet' }),
    ].sort((a, b) => a.em.localeCompare(b.em));
    const r = somarAtividade(e);
    const ana = r.get('ana@x.com');
    assert.equal(ana.total.ativoSegundos, 4 * 30, '4 intervalos distintos');
    assert.equal(ana.total.cliques, 1);
    assert.equal(ana.total.navegacoes, 1);
    assert.equal(ana.total.entradas, 1);
    assert.deepEqual(ana.porSecao, { crm: 90, sdr: 30 });
    assert.deepEqual([...ana.porDia.keys()].sort(), ['2026-12-10', '2026-12-11']);
    assert.equal(ana.porDia.get('2026-12-10').ativoSegundos, 90, 'o das 23:30 em SP ainda é dia 10');
    assert.equal(ana.porDia.get('2026-12-11').ativoSegundos, 30);
    assert.equal(r.get('bia@x.com').total.ativoSegundos, 30, 'cada pessoa conta separado');
  });

  test('blocosDeAtividade: junta sinais próximos e separa pausas longas', () => {
    const base = Date.parse('2026-12-10T12:00:00Z');
    const sinal = (seg) => ev('a@x.com', 'ativo', new Date(base + seg * 1000).toISOString());
    const b = blocosDeAtividade([sinal(0), sinal(30), sinal(60), sinal(100), sinal(600), sinal(630)]);
    assert.equal(b.length, 2);
    assert.equal(b[0].segundos, 120, '0, 30, 60 e 90 (o de 100 s cai no intervalo 90) = 4 intervalos');
    assert.equal(b[1].segundos, 60);
    assert.ok(Date.parse(b[0].fim) > Date.parse(b[0].inicio));
  });
});

describe('atividade por HTTP', () => {
  let s;
  let dono;
  let ana;
  before(async () => {
    s = await subir();
    dono = await entrarComo(s);
    await dono.post('/api/admin/equipe', { email: 'ana@exemplo.com', nome: 'Ana SDR', papel: 'membro', funcao: 'sdr', permissoes: ['sdr', 'crm'] });
    await dono.post('/api/admin/equipe', { email: 'bruno@exemplo.com', nome: 'Bruno Closer', papel: 'membro', funcao: 'closer', permissoes: ['crm'] });
    ana = await entrarComo(s, 'ana@exemplo.com');
  });
  after(() => s.fechar());
  const periodo = '?de=2026-12-10&ate=2026-12-10';
  const resumo = async () => (await dono.get(`/api/admin/atividade/resumo${periodo}`)).json;

  test('exige sessão; o relatório é só do dono (nem quem tem acesso total vê)', async () => {
    assert.equal((await cliente(s.url).post('/api/admin/atividade', { eventos: [{ t: 'ativo' }] })).status, 401);
    assert.equal((await cliente(s.url).get(`/api/admin/atividade/resumo${periodo}`)).status, 401);
    assert.equal((await ana.get(`/api/admin/atividade/resumo${periodo}`)).status, 403);
    assert.equal((await ana.get('/api/admin/atividade/dia?email=ana@exemplo.com&dia=2026-12-10')).status, 403);
    await dono.post('/api/admin/equipe', { email: 'adm@exemplo.com', nome: 'Admin Total', papel: 'admin', funcao: 'gestao', permissoes: [] });
    const adm = await entrarComo(s, 'adm@exemplo.com');
    assert.equal((await adm.get(`/api/admin/atividade/resumo${periodo}`)).status, 403, 'acesso total não enxerga a medição das outras pessoas');
  });

  test('o login registra a ENTRADA do convidado (feito pelo servidor); o dono não é medido', async () => {
    await esperar(async () => (await resumo()).pessoas.find((p) => p.email === 'ana@exemplo.com')?.entradas === 1);
    assert.equal((await resumo()).pessoas.some((p) => p.email === 'admin@exemplo.com'), false, 'o dono nunca aparece');
    const r = await dono.post('/api/admin/atividade', { eventos: [{ t: 'ativo' }] });
    assert.deepEqual(r.json, { registrados: 0, monitorado: false });
  });

  test('registrar eventos: navegação, cliques (só o nome do botão) e tempo ativo; mostra no resumo e na linha do dia', async () => {
    const agora = s.relogio.t.toISOString();
    const r = await ana.post('/api/admin/atividade', {
      eventos: [
        { t: 'navegacao', secao: 'crm', em: agora },
        { t: 'clique', secao: 'crm', alvo: 'Novo cliente  ', em: agora },
        { t: 'clique', secao: 'sdr', alvo: 'Enviar “Olá” · (11) 95555-4444', em: agora },
        { t: 'ativo', secao: 'crm', em: agora },
      ],
    });
    assert.deepEqual(r.json, { registrados: 4, monitorado: true });
    const ana_ = (await resumo()).pessoas.find((p) => p.email === 'ana@exemplo.com');
    assert.equal(ana_.cliques, 2);
    assert.equal(ana_.navegacoes, 1);
    assert.equal(ana_.ativoSegundos, 30);
    assert.equal(ana_.porSecao.crm, 30);
    assert.equal(ana_.dias.length, 1);
    const dia = (await dono.get('/api/admin/atividade/dia?email=ana@exemplo.com&dia=2026-12-10')).json;
    assert.deepEqual(dia.eventos.map((e) => e.tipo), ['entrada', 'navegacao', 'clique', 'clique'], 'sem os sinais "ativo" na lista (eles viram blocos)');
    assert.equal(dia.eventos[3].alvo, 'Enviar “Olá” · (11) …-…', 'telefone não fica gravado inteiro');
    assert.equal(dia.blocos.length, 1);
    assert.equal(dia.blocos[0].segundos, 30);
  });

  test('o que NÃO entra: e-mail/nome de outra pessoa no corpo, tipo entrada/saída, campo extra, área inventada, excesso de eventos', async () => {
    const mau = async (corpo) => (await ana.post('/api/admin/atividade', corpo)).status;
    assert.equal(await mau({ eventos: [{ t: 'ativo' }], email: 'bruno@exemplo.com' }), 422, 'o e-mail vem sempre da sessão');
    assert.equal(await mau({ eventos: [{ t: 'ativo', email: 'bruno@exemplo.com' }] }), 422);
    assert.equal(await mau({ eventos: [{ t: 'entrada' }] }), 422, 'entrada e saída são do servidor');
    assert.equal(await mau({ eventos: [{ t: 'saida' }] }), 422);
    assert.equal(await mau({ eventos: [{ t: 'clique', secao: 'hackear' }] }), 422);
    assert.equal(await mau({ eventos: [] }), 422);
    assert.equal(await mau({ eventos: Array(61).fill({ t: 'ativo' }) }), 422);
    assert.equal(await mau({ eventos: [{ t: 'clique', texto: 'digitado' }] }), 422, 'não existe campo para texto digitado');
    assert.equal((await ana.post('/api/admin/atividade', 'nao-json')).status, 400);
  });

  test('horário do navegador: fora de ±janela vale a hora do servidor (relógio errado não falsifica o dia)', async () => {
    const antes = (await resumo()).pessoas.find((p) => p.email === 'ana@exemplo.com').ativoSegundos;
    await ana.post('/api/admin/atividade', { eventos: [{ t: 'ativo', secao: 'crm', em: '2020-01-01T00:00:00Z' }, { t: 'ativo', secao: 'crm', em: '2099-01-01T00:00:00Z' }] });
    const depois = (await resumo()).pessoas.find((p) => p.email === 'ana@exemplo.com').ativoSegundos;
    assert.equal(depois - antes, 0, 'os dois caem no intervalo atual (já contado): nada foi para 2020 nem 2099');
    const longe = await dono.get('/api/admin/atividade/resumo?de=2020-01-01&ate=2020-01-01');
    assert.equal(longe.json.pessoas.every((p) => p.ativoSegundos === 0), true);
  });

  test('o resumo traz também quem não entrou (zeros) e ordena por tempo ativo', async () => {
    const r = await resumo();
    const bruno = r.pessoas.find((p) => p.email === 'bruno@exemplo.com');
    assert.equal(bruno.ativoSegundos, 0);
    assert.equal(bruno.entradas, 0);
    assert.equal(bruno.funcao, 'closer');
    assert.equal(r.pessoas[0].email, 'ana@exemplo.com', 'mais tempo ativo primeiro');
  });

  test('sair registra a SAÍDA; período e dia são validados', async () => {
    const outra = await entrarComo(s, 'bruno@exemplo.com');
    await outra.post('/api/admin/sair', {});
    await esperar(async () => {
      const d = (await dono.get('/api/admin/atividade/dia?email=bruno@exemplo.com&dia=2026-12-10')).json;
      return d.eventos.map((e) => e.tipo).join() === 'entrada,saida';
    });
    const q = async (p) => (await dono.get(`/api/admin/atividade/resumo${p}`)).status;
    assert.equal(await q('?de=2026-12-10&ate=2026-12-09'), 422, 'fim antes do começo');
    assert.equal(await q('?de=2026-10-01&ate=2026-12-10'), 422, 'mais de 62 dias');
    assert.equal(await q('?de=2026-02-31&ate=2026-03-01'), 422, 'data que não existe');
    assert.equal(await q(''), 422);
    assert.equal(await q('?de=2026-12-01&ate=2026-12-10'), 200);
    assert.equal((await dono.get('/api/admin/atividade/dia?email=nao-e-email&dia=2026-12-10')).status, 422);
  });

  test('teto diário por pessoa: depois dele nada mais é gravado', async () => {
    const c = await entrarComo(s, 'bruno@exemplo.com');
    let aceitos = 0;
    for (let i = 0; i < 101; i++) aceitos += (await c.post('/api/admin/atividade', { eventos: Array(60).fill({ t: 'clique', alvo: 'x' }) })).json.registrados;
    assert.ok(aceitos <= 6000 && aceitos >= 5990, `aceitou ${aceitos} (teto 6000 por dia, contando a entrada)`);
  });

  test('retenção: eventos mais velhos que o prazo são apagados', async () => {
    const velho = new Date(+s.relogio.t - 200 * 86_400_000);
    await s.repo.registrarAtividade([ev('antigo@x.com', 'clique', velho, { alvo: 'x' })]);
    s.avancar(25 * 3_600_000); // passa de um dia: a próxima gravação dispara a limpeza
    await entrarComo(s, 'ana@exemplo.com');
    await esperar(async () => (await s.repo.listarAtividade({ de: velho, ate: new Date(+velho + 1000), email: 'antigo@x.com' })).length === 0);
  });
});
