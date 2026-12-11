// Metas rastreáveis da equipe por HTTP real: quem pode o quê, andamento automático (CRM) e manual, status, limites e e-mail ao designar.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { LIMITES_META, percentualDaMeta, statusDaMeta } from '../shared/metas.js';
import { criarRepoMemoria } from '../server/repo/memoria.js';
import { criarRepoPostgres } from '../server/repo/postgres.js';
import { cliente, entrarComo, subir } from './ajuda.js';

const HOJE = '2026-12-10';
const nova = (extra = {}) => ({ titulo: 'SDR - Faça primeiro contato com 10 novas empresas hoje', responsavelEmail: 'ana@exemplo.com', tipo: 'manual', alvo: 10, prazo: '2026-12-10', nicho: 'Salão de beleza', regiao: 'Pinheiros, São Paulo', descricao: 'Priorize quem tem Instagram ativo.', ...extra });

describe('regras puras', () => {
  test('status: cancelada > concluída > vencida > agendada > ativa', () => {
    const base = { progresso: 3, alvo: 10, inicio: '2026-12-01', prazo: '2026-12-10', hoje: HOJE };
    assert.equal(statusDaMeta(base), 'ativa');
    assert.equal(statusDaMeta({ ...base, progresso: 10 }), 'concluida');
    assert.equal(statusDaMeta({ ...base, hoje: '2026-12-11' }), 'vencida');
    assert.equal(statusDaMeta({ ...base, hoje: '2026-11-30' }), 'agendada');
    assert.equal(statusDaMeta({ ...base, progresso: 10, canceladaEm: '2026-12-02T10:00:00Z' }), 'cancelada');
    assert.equal(statusDaMeta({ ...base, progresso: 12, hoje: '2026-12-20' }), 'concluida', 'bateu o alvo: concluída mesmo depois do prazo');
    assert.equal(percentualDaMeta(3, 10), 30);
    assert.equal(percentualDaMeta(15, 10), 100);
    assert.equal(percentualDaMeta(0, 0), 0);
  });
});

describe('Metas', () => {
  let s;
  let dono;
  let ana;
  let bruno;
  before(async () => {
    s = await subir();
    dono = await entrarComo(s);
    await dono.post('/api/admin/equipe', { email: 'ana@exemplo.com', nome: 'Ana Souza', papel: 'membro', funcao: 'sdr', permissoes: ['sdr', 'crm'] });
    await dono.post('/api/admin/equipe', { email: 'bruno@exemplo.com', nome: 'Bruno Lima', papel: 'membro', funcao: 'closer', permissoes: ['crm'] });
    ana = await entrarComo(s, 'ana@exemplo.com');
    bruno = await entrarComo(s, 'bruno@exemplo.com');
  });
  after(() => s.fechar());
  const meta = async (extra, quem = dono) => (await quem.post('/api/admin/metas', nova(extra))).json.meta;

  test('exige sessão; só o gestor designa, edita, cancela e apaga; cada um vê só as suas', async () => {
    assert.equal((await cliente(s.url).get('/api/admin/metas/minhas')).status, 401);
    assert.equal((await ana.post('/api/admin/metas', nova())).status, 403);
    assert.equal((await ana.get('/api/admin/metas')).status, 403);
    const m = await meta();
    assert.equal((await ana.patch(`/api/admin/metas/${m.id}`, { alvo: 1 })).status, 403);
    assert.equal((await ana.apagar(`/api/admin/metas/${m.id}`)).status, 403);
    assert.equal((await bruno.get(`/api/admin/metas/${m.id}`)).status, 404, 'meta de outra pessoa nem aparece que existe');
    assert.equal((await bruno.post(`/api/admin/metas/${m.id}/progresso`, { incremento: 1 })).status, 404);
    assert.equal((await ana.get(`/api/admin/metas/${m.id}`)).status, 200);
    assert.equal((await bruno.get('/api/admin/metas/minhas')).json.metas.length, 0);
    assert.deepEqual((await ana.get('/api/admin/metas/minhas')).json.metas.map((x) => x.id), [m.id]);
    assert.equal((await dono.get('/api/admin/metas')).json.metas.some((x) => x.id === m.id), true);
    assert.equal((await dono.get('/api/admin/metas/nao-e-uuid')).status, 422);
    await dono.apagar(`/api/admin/metas/${m.id}`);
  });

  test('designar: salva, calcula o andamento e AVISA A PESSOA POR E-MAIL com os detalhes', async () => {
    const antes = s.mailer.enviados.length;
    const r = await dono.post('/api/admin/metas', nova({ titulo: 'Fechar <b>3</b> reuniões', descricao: 'Linha 1\nLinha 2' }));
    assert.equal(r.status, 201);
    assert.equal(r.json.emailEnviado, true);
    const m = r.json.meta;
    assert.deepEqual({ ...m, id: undefined, criadoEm: undefined }, {
      id: undefined, titulo: 'Fechar <b>3</b> reuniões', descricao: 'Linha 1\nLinha 2', responsavel: { email: 'ana@exemplo.com', nome: 'Ana Souza' }, tipo: 'manual', tipoRotulo: 'Manual', unidade: 'feitos', automatica: false,
      alvo: 10, nicho: 'Salão de beleza', regiao: 'Pinheiros, São Paulo', inicio: HOJE, prazo: HOJE, progresso: 0, percentual: 0, status: 'ativa', criadoPor: 'admin@exemplo.com', criadoEm: undefined, canceladaEm: null,
    });
    const email = s.mailer.enviados[antes];
    assert.equal(email.para, 'ana@exemplo.com');
    assert.match(email.assunto, /^Nova meta para você: Fechar/);
    for (const trecho of ['Salão de beleza', 'Pinheiros, São Paulo', '10/12/2026', 'Fechar &lt;b&gt;3&lt;/b&gt; reuniões']) assert.ok(email.html.includes(trecho), trecho);
    assert.doesNotMatch(email.html, /<b>3<\/b>/, 'título do usuário sai escapado');
    assert.match(email.texto, /Nicho: Salão de beleza/);
    assert.match(email.texto, /\/admin#metas/);
    assert.equal(s.mailer.enviados.length, antes + 1, 'um e-mail só, para o responsável');
  });

  test('validações: pessoa fora da equipe, prazo no passado/antes do início/longo demais, alvo, texto, campo extra', async () => {
    const recusa = async (extra, campo) => {
      const r = await dono.post('/api/admin/metas', nova(extra));
      assert.equal(r.status, 422, JSON.stringify(extra));
      if (campo) assert.ok(r.json.campos?.[campo], `${campo}: ${JSON.stringify(r.json)}`);
    };
    await recusa({ responsavelEmail: 'estranho@exemplo.com' }, 'responsavelEmail');
    await recusa({ prazo: '2026-12-09' }, 'prazo');
    await recusa({ inicio: '2026-12-12', prazo: '2026-12-11' }, 'prazo');
    await recusa({ prazo: '2028-01-01' }, 'prazo');
    await recusa({ alvo: 0 }, 'alvo');
    await recusa({ alvo: 1.5 }, 'alvo');
    await recusa({ alvo: LIMITES_META.alvoMax + 1 }, 'alvo');
    await recusa({ titulo: 'ab' }, 'titulo');
    await recusa({ titulo: 'x'.repeat(LIMITES_META.titulo + 1) }, 'titulo');
    await recusa({ tipo: 'hackear' }, 'tipo');
    await recusa({ nicho: 'n'.repeat(81) }, 'nicho');
    await recusa({ prazo: '31/12/2026' }, 'prazo');
    await recusa({ responsavelEmail: 'ana@exemplo.com', extra: 'x' });
    const dados = nova();
    delete dados.titulo;
    assert.equal((await dono.post('/api/admin/metas', dados)).status, 422);
    assert.equal((await dono.post('/api/admin/metas', nova({ nicho: '', regiao: '', descricao: '' }))).json.meta.nicho, null, 'campo vazio vira "sem nicho"');
  });

  test('andamento MANUAL: a própria pessoa soma e ajusta; nunca fica negativo; conclui no alvo; só ela e o gestor mexem', async () => {
    const m = await meta({ alvo: 3, titulo: 'Manual de teste' });
    let r = await ana.post(`/api/admin/metas/${m.id}/progresso`, { incremento: 1 });
    assert.equal(r.json.meta.progresso, 1);
    assert.equal(r.json.meta.percentual, 33);
    r = await ana.post(`/api/admin/metas/${m.id}/progresso`, { incremento: -5 });
    assert.equal(r.json.meta.progresso, 0, 'piso em zero');
    r = await ana.post(`/api/admin/metas/${m.id}/progresso`, { valor: 3 });
    assert.equal(r.json.meta.status, 'concluida');
    assert.equal((await ana.post(`/api/admin/metas/${m.id}/progresso`, {})).status, 422, 'precisa de valor ou incremento');
    assert.equal((await ana.post(`/api/admin/metas/${m.id}/progresso`, { valor: 1, incremento: 1 })).status, 422);
    assert.equal((await ana.post(`/api/admin/metas/${m.id}/progresso`, { valor: -1 })).status, 422);
    assert.equal((await ana.post(`/api/admin/metas/${m.id}/progresso`, { valor: 2.5 })).status, 422);
    assert.equal((await dono.post(`/api/admin/metas/${m.id}/progresso`, { valor: 2 })).json.meta.progresso, 2, 'o gestor também pode ajustar');
  });

  test('andamento AUTOMÁTICO: primeiros contatos, clientes novos e vendas vêm do CRM, por pessoa e dentro do período', async () => {
    const abord = await meta({ tipo: 'abordagens', alvo: 2, titulo: 'Abordagens da Ana', prazo: '2026-12-15' });
    const novos = await meta({ tipo: 'leads_novos', alvo: 5, titulo: 'Clientes novos da Ana', prazo: '2026-12-15' });
    const vend = await meta({ tipo: 'vendas', alvo: 2, titulo: 'Vendas do Bruno', responsavelEmail: 'bruno@exemplo.com', prazo: '2026-12-15' });
    const ver = async (quem, id) => (await quem.get(`/api/admin/metas/${id}`)).json.meta.progresso;
    assert.deepEqual([await ver(ana, abord.id), await ver(ana, novos.id), await ver(bruno, vend.id)], [0, 0, 0]);

    // Ana cadastra clientes vindos da aba SDR (ela vira o SDR) e aborda um deles
    const l1 = (await ana.post('/api/admin/crm/leads', { nome: 'Salão Alfa', whatsapp: '5511955550001', origem: 'sdr' })).json.lead;
    await ana.post('/api/admin/crm/leads', { nome: 'Salão Beta', whatsapp: '5511955550002', origem: 'sdr' });
    await ana.post('/api/admin/crm/leads', { nome: 'Cliente manual sem SDR', whatsapp: '5511955550003' });
    assert.equal(await ver(ana, novos.id), 2, 'só os que ela trouxe como SDR');
    await s.repo.atualizarLead(l1.id, { abordado_em: new Date(s.relogio.t) });
    assert.equal(await ver(ana, abord.id), 1);
    await s.repo.atualizarLead(l1.id, { abordado_em: new Date('2026-12-09T10:00:00Z') });
    assert.equal(await ver(ana, abord.id), 0, 'abordado antes do início da meta não conta');

    // venda: o Closer do cliente (Bruno) ganha a contagem
    await dono.patch(`/api/admin/crm/leads/${l1.id}`, { closer: 'bruno@exemplo.com' });
    const venda = { descricao: 'Site', valorCentavos: 100000, forma: 'pix', parcelas: [{ valorCentavos: 100000, vencimento: '2026-12-20' }] };
    assert.equal((await bruno.post(`/api/admin/crm/leads/${l1.id}/vendas`, venda)).status, 201);
    assert.equal(await ver(bruno, vend.id), 1);
    assert.equal(await ver(ana, novos.id), 2, 'a venda não mexe na meta de clientes novos');
    // meta automática não aceita marcação manual
    const r = await ana.post(`/api/admin/metas/${abord.id}/progresso`, { incremento: 1 });
    assert.equal(r.status, 422);
    assert.equal(r.json.codigo, 'META_AUTOMATICA');
  });

  test('status acompanha o relógio: agendada → ativa → prazo encerrado; concluída vence o prazo', async () => {
    const t = await subir({ agora: '2026-12-11T01:00:00Z' }); // 22:00 de 10/12 em São Paulo (a sessão dura 12 h: só dá para andar algumas horas)
    try {
      const d = await entrarComo(t);
      await d.post('/api/admin/equipe', { email: 'ana@exemplo.com', nome: 'Ana Souza', papel: 'membro', funcao: 'sdr', permissoes: ['sdr'] });
      const a = await entrarComo(t, 'ana@exemplo.com');
      const criar = async (extra) => (await d.post('/api/admin/metas', nova(extra))).json.meta;
      assert.equal((await criar({ inicio: '2026-12-12', prazo: '2026-12-14', titulo: 'Começa depois' })).status, 'agendada');
      assert.equal((await criar({ prazo: '2026-12-10', titulo: 'Vence hoje' })).status, 'ativa');
      const feita = await criar({ prazo: '2026-12-10', alvo: 1, titulo: 'Já feita' });
      await a.post(`/api/admin/metas/${feita.id}/progresso`, { valor: 1 });
      t.avancar(4 * 3600 * 1000); // 02:00 de 11/12
      const lista = (await a.get('/api/admin/metas/minhas')).json.metas;
      const por = (titulo) => lista.find((x) => x.titulo === titulo);
      assert.equal(por('Começa depois').status, 'agendada');
      assert.equal(por('Vence hoje').status, 'vencida');
      assert.equal(por('Já feita').status, 'concluida');
    } finally {
      await t.fechar();
    }
  });

  test('editar: título, alvo, prazo; trocar de pessoa avisa a nova por e-mail; cancelar e reabrir; apagar', async () => {
    const m = await meta({ titulo: 'Para editar', prazo: '2026-12-20' });
    const antes = s.mailer.enviados.length;
    let r = await dono.patch(`/api/admin/metas/${m.id}`, { titulo: 'Editada', alvo: 4, prazo: '2026-12-22' });
    assert.equal(r.json.meta.titulo, 'Editada');
    assert.equal(r.json.meta.alvo, 4);
    assert.equal(r.json.emailEnviado, null, 'editar sem trocar de pessoa não manda e-mail');
    assert.equal(s.mailer.enviados.length, antes);
    r = await dono.patch(`/api/admin/metas/${m.id}`, { responsavelEmail: 'bruno@exemplo.com' });
    assert.equal(r.json.meta.responsavel.nome, 'Bruno Lima');
    assert.equal(r.json.emailEnviado, true);
    assert.equal(s.mailer.enviados.at(-1).para, 'bruno@exemplo.com');
    assert.equal((await ana.get(`/api/admin/metas/${m.id}`)).status, 404, 'saiu da Ana');
    assert.equal((await dono.patch(`/api/admin/metas/${m.id}`, { responsavelEmail: 'estranho@exemplo.com' })).status, 422);
    assert.equal((await dono.patch(`/api/admin/metas/${m.id}`, {})).status, 422);
    assert.equal((await dono.patch(`/api/admin/metas/${m.id}`, { prazo: '2026-12-01' })).status, 422, 'prazo antes do início');
    r = await dono.patch(`/api/admin/metas/${m.id}`, { cancelada: true });
    assert.equal(r.json.meta.status, 'cancelada');
    assert.equal((await bruno.get('/api/admin/metas/minhas')).json.metas.some((x) => x.id === m.id), false, 'cancelada some do painel da pessoa');
    assert.equal((await bruno.post(`/api/admin/metas/${m.id}/progresso`, { incremento: 1 })).status, 409);
    r = await dono.patch(`/api/admin/metas/${m.id}`, { cancelada: false });
    assert.equal(r.json.meta.status, 'ativa');
    assert.equal((await dono.apagar(`/api/admin/metas/${m.id}`)).status, 200);
    assert.equal((await dono.get(`/api/admin/metas/${m.id}`)).status, 404);
    assert.equal((await dono.apagar(`/api/admin/metas/${m.id}`)).status, 404);
  });

  test('o e-mail falhar não desfaz a meta; o resultado avisa', async () => {
    const t = await subir({ mailerExtra: (memoria) => ({ nome: 'quebrado', enviar: async (m) => { if (/Nova meta/.test(m.assunto)) throw new Error('resend:500'); return memoria.enviar(m); } }) });
    try {
      const d = await entrarComo(t);
      await d.post('/api/admin/equipe', { email: 'ana@exemplo.com', nome: 'Ana Souza', papel: 'membro', funcao: 'sdr', permissoes: ['sdr'] });
      const r = await d.post('/api/admin/metas', nova());
      assert.equal(r.status, 201);
      assert.equal(r.json.emailEnviado, false);
      assert.equal((await d.get('/api/admin/metas')).json.metas.length, 1);
    } finally {
      await t.fechar();
    }
  });

  test('limite de metas em andamento por pessoa', async () => {
    const t = await subir();
    try {
      const d = await entrarComo(t);
      await d.post('/api/admin/equipe', { email: 'ana@exemplo.com', nome: 'Ana Souza', papel: 'membro', funcao: 'sdr', permissoes: ['sdr'] });
      for (let i = 0; i < LIMITES_META.ativasPorPessoa; i++) assert.equal((await d.post('/api/admin/metas', nova({ titulo: `Meta número ${i}` }))).status, 201);
      const r = await d.post('/api/admin/metas', nova({ titulo: 'Uma a mais' }));
      assert.equal(r.status, 422);
      assert.equal(r.json.codigo, 'LIMITE_METAS');
    } finally {
      await t.fechar();
    }
  });

  test('o contador de atividade aceita a área "metas"', async () => {
    const r = await ana.post('/api/admin/atividade', { eventos: [{ t: 'navegacao', secao: 'metas' }] });
    assert.ok(r.status < 300, JSON.stringify(r.json));
  });
});

/* ───────── repositório: mesma bateria na memória e no Postgres real ───────── */
const sql = (f) => readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), 'utf8');
const migracoes = () => readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter((f) => f.endsWith('.sql')).sort();
const dados = (extra = {}) => ({ titulo: 'Meta do repo', descricao: '', responsavel_email: 'a@x.com', responsavel_nome: 'A', tipo: 'manual', alvo: 5, nicho: null, regiao: null, inicio: '2026-12-10', prazo: '2026-12-12', criado_por: 'dono@x.com', ...extra });

function suite(nome, criar) {
  describe(`repositório ${nome}: metas`, () => {
    let repo;
    let fechar;
    before(async () => ({ repo, fechar } = await criar()));
    after(() => fechar?.());

    test('criar, listar por pessoa (ordem do prazo), obter, atualizar e apagar', async () => {
      const a = await repo.criarMeta(dados({ prazo: '2026-12-20', titulo: 'Tarde' }));
      const b = await repo.criarMeta(dados({ prazo: '2026-12-11', titulo: 'Cedo' }));
      await repo.criarMeta(dados({ responsavel_email: 'b@x.com', titulo: 'De outro' }));
      assert.match(a.id, /^[0-9a-f-]{36}$/);
      assert.equal(a.progresso_manual, 0);
      assert.equal(a.inicio, '2026-12-10', 'datas voltam como AAAA-MM-DD, sem fuso');
      assert.equal(a.cancelada_em, null);
      assert.deepEqual((await repo.listarMetas({ responsavel: 'a@x.com' })).map((m) => m.titulo), ['Cedo', 'Tarde']);
      assert.equal((await repo.listarMetas({})).length, 3);
      assert.equal((await repo.listarMetas({ limite: 1 })).length, 1);
      assert.equal((await repo.obterMeta(b.id)).titulo, 'Cedo');
      assert.equal(await repo.obterMeta('00000000-0000-4000-8000-000000000000'), null);
      const up = await repo.atualizarMeta(b.id, { titulo: 'Editada', alvo: 9, progresso_manual: 4, cancelada_em: '2026-12-10T15:00:00.000Z', nicho: 'Barbearia', id: 'ignorado', criado_por: 'ignorado' });
      assert.deepEqual([up.titulo, up.alvo, up.progresso_manual, up.nicho, up.id === b.id, up.criado_por], ['Editada', 9, 4, 'Barbearia', true, 'dono@x.com'], 'só colunas conhecidas mudam');
      assert.match(up.cancelada_em, /^2026-12-10T15:00:00\.000Z$/);
      assert.equal((await repo.atualizarMeta(b.id, { cancelada_em: null })).cancelada_em, null);
      assert.equal(await repo.atualizarMeta('00000000-0000-4000-8000-000000000000', { alvo: 1 }), null);
      assert.equal(await repo.removerMeta(b.id), true);
      assert.equal(await repo.removerMeta(b.id), false);
    });
  });
}

suite('em memória', async () => ({ repo: criarRepoMemoria() }));
suite('Postgres (migrações aplicadas)', async () => {
  const db = new PGlite();
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
  for (const arquivo of migracoes()) await db.exec(sql(arquivo));
  await db.exec(sql('0010_metas.sql')); // idempotente
  await db.exec('set role caju_app');
  return { repo: criarRepoPostgres(db), fechar: () => db.close() };
});

describe('migração 0010 no Postgres: o que o banco garante sozinho', () => {
  let db;
  before(async () => {
    db = new PGlite();
    await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
    for (const arquivo of migracoes()) await db.exec(sql(arquivo));
    await db.exec('set role caju_app');
  });
  after(() => db.close());
  const codigo = (p) => p.then(() => null, (e) => e.code);
  const ins = (campo, valor) => {
    const base = { titulo: 'Meta ok', responsavel_email: 'a@x.com', responsavel_nome: 'A', tipo: 'manual', alvo: 5, inicio: '2026-12-10', prazo: '2026-12-12', criado_por: 'd@x.com', [campo]: valor };
    const cols = Object.keys(base);
    return db.query(`insert into caju_metas (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, cols.map((c) => base[c]));
  };

  test('constraints recusam lixo e o usuário limitado não altera a estrutura', async () => {
    assert.equal(await codigo(ins('titulo', 'Meta ok')), null);
    assert.equal(await codigo(ins('titulo', 'ab')), '23514');
    assert.equal(await codigo(ins('tipo', 'hackear')), '23514');
    assert.equal(await codigo(ins('alvo', 0)), '23514');
    assert.equal(await codigo(ins('alvo', 100_001)), '23514');
    assert.equal(await codigo(ins('prazo', '2026-12-01')), '23514', 'prazo antes do início');
    assert.equal(await codigo(ins('prazo', '2028-12-12')), '23514', 'mais de 366 dias');
    assert.equal(await codigo(ins('nicho', 'n'.repeat(81))), '23514');
    assert.equal(await codigo(db.query('delete from caju_metas')), null);
    assert.equal(await codigo(db.query('alter table caju_metas add column x int')), '42501');
  });
});
