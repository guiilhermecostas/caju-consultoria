// KPI: o repositório guarda e devolve as ações e os dados novos do cliente igual na memória e no Postgres real (como caju_app),
// e a migração 0018 protege o histórico (sem update/delete), valida os dados e preenche o que já existia.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { criarRepoMemoria } from '../server/repo/memoria.js';
import { criarRepoPostgres } from '../server/repo/postgres.js';
import { IDS_TIPOS_ACAO } from '../shared/kpi.js';

const pasta = new URL('../supabase/migrations/', import.meta.url);
const arquivos = readdirSync(pasta).filter((x) => x.endsWith('.sql')).sort();
const ler = (nome) => readFileSync(new URL(nome, pasta), 'utf8');
const ANA = 'ana@exemplo.com';

async function novoBanco(ate = null) {
  const db = new PGlite();
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
  for (const f of arquivos) {
    if (ate && f > ate) break;
    await db.exec(ler(f));
  }
  return db;
}

function suite(nome, criar) {
  describe(`repositório: KPI (${nome})`, () => {
    let ctx;
    let repo;
    before(async () => {
      ctx = await criar();
      repo = ctx.repo;
    });
    after(() => ctx.fechar?.());

    test('guarda a ação e devolve na ordem do tempo; `ate` é exclusivo; no teto devolve as mais novas e avisa', async () => {
      const lead = await repo.criarLead({ chave: 'kpi-1', nome: 'Barbearia do Zé', whatsapp: '5511988887777' });
      await repo.registrarAcaoSdr({ membroEmail: ANA, membroNome: 'Ana', tipo: 'busca', nicho: 'Barbearia', regiao: 'Pinheiros', detalhes: { encontradas: 8 }, em: '2026-12-01T12:00:00Z' });
      await repo.registrarAcaoSdr({ membroEmail: ANA, membroNome: 'Ana', tipo: 'lead-salvo', leadId: lead.id, nicho: 'Barbearia', em: '2026-12-01T12:05:00Z' });
      await repo.registrarAcaoSdr({ membroEmail: ANA, tipo: 'ligacao', leadId: lead.id, detalhes: { status: 'atendida', duracaoSeg: 61 }, em: '2026-12-03T12:00:00Z' });
      const todas = await repo.listarAcoesSdr();
      assert.equal(todas.cortado, false);
      assert.deepEqual(todas.linhas.map((a) => a.tipo), ['busca', 'lead-salvo', 'ligacao']);
      assert.deepEqual(todas.linhas[0].detalhes, { encontradas: 8 });
      assert.equal(todas.linhas[0].criado_em, '2026-12-01T12:00:00.000Z');
      assert.equal(todas.linhas[1].lead_id, lead.id);
      assert.equal(todas.linhas[2].membro_nome, '');
      assert.deepEqual((await repo.listarAcoesSdr({ ate: '2026-12-01T12:05:00Z' })).linhas.map((a) => a.tipo), ['busca'], '`ate` não inclui o próprio instante');
      const curto = await repo.listarAcoesSdr({ limite: 2 });
      assert.equal(curto.cortado, true);
      assert.deepEqual(curto.linhas.map((a) => a.tipo), ['lead-salvo', 'ligacao'], 'as mais novas ficam');
    });

    test('o cliente guarda nicho, região, avaliações e nota (nota volta como número); kpiLeads traz só o que o KPI usa', async () => {
      const l = await repo.criarLead({ chave: 'kpi-2', nome: 'Pet Feliz', nicho: 'Pet shop', regiao: 'Moema, São Paulo', avaliacoes: 250, nota: 4.6, seguidores: 9000, instagram: 'pet.feliz', notas: 'segredo', historico: [{ em: 'x', por: 'y', texto: 'z' }] });
      assert.deepEqual([l.nicho, l.regiao, l.avaliacoes, l.nota], ['Pet shop', 'Moema, São Paulo', 250, 4.6]);
      assert.equal(typeof l.nota, 'number');
      const k = (await repo.kpiLeads()).find((x) => x.id === l.id);
      assert.deepEqual([k.nicho, k.avaliacoes, k.nota, k.seguidores], ['Pet shop', 250, 4.6, 9000]);
      assert.ok(!('notas' in k) && !('historico' in k) && !('socios' in k), 'nada de notas, histórico nem sócios');
      const novo = await repo.atualizarLead(l.id, { nicho: 'Pet', avaliacoes: 251 });
      assert.deepEqual([novo.nicho, novo.avaliacoes], ['Pet', 251]);
      const vazio = await repo.criarLead({ chave: 'kpi-3', nome: 'Sem dados' });
      assert.deepEqual([vazio.nicho, vazio.regiao, vazio.avaliacoes, vazio.nota], [null, null, null, null]);
    });

    test('kpiLigacoes e kpiVendas respeitam `ate` e trazem só as colunas do KPI', async () => {
      const lead = (await repo.listarLeads())[0];
      const l = await repo.criarLigacao({ leadId: lead.id, numero: '+5511988887777', nome: 'X', membroEmail: ANA, membroNome: 'Ana' });
      const lista = await repo.kpiLigacoes({ ate: new Date(Date.now() + 60_000).toISOString() });
      const x = lista.find((y) => y.id === l.id);
      assert.deepEqual([x.status, x.duracao_s, x.membro_email, x.lead_id], ['preparada', 0, ANA, lead.id]);
      assert.ok(!('numero' in x) && !('call_sid' in x) && !('nota' in x), 'nada de telefone nem de nota');
      assert.equal((await repo.kpiLigacoes({ ate: '2000-01-01T00:00:00Z' })).length, 0);
      assert.deepEqual(await repo.kpiVendas({ ate: '2000-01-01T00:00:00Z' }), []);
    });
  });
}

suite('memória', async () => ({ repo: criarRepoMemoria() }));
suite('Postgres, como o usuário limitado caju_app', async () => {
  const db = await novoBanco();
  await db.exec('set role caju_app');
  return { repo: criarRepoPostgres(db), fechar: () => db.close() };
});

describe('migração 0018 (Postgres real)', () => {
  let db;
  before(async () => (db = await novoBanco()));
  after(() => db.close());
  const sql = (texto, ...p) => db.query(texto, p);
  const comoApp = async (fn) => {
    await db.exec('set role caju_app');
    try {
      return await fn();
    } finally {
      await db.exec('reset role');
    }
  };
  const acao = (extra = {}) => sql(`insert into public.caju_sdr_acoes (membro_email, tipo ${extra.cols ?? ''}) values ('ana@exemplo.com', ${extra.tipo ?? "'busca'"} ${extra.vals ?? ''})`);

  test('é idempotente (rodar de novo não duplica nem quebra)', async () => {
    await db.exec(ler('0018_kpi.sql'));
    await db.exec(ler('0018_kpi.sql'));
  });

  test('os tipos de ação aceitos pelo banco são exatamente os do código (shared/kpi.js)', async () => {
    const def = (await sql(`select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'caju_acoes_tipo'`)).rows[0].d;
    const doBanco = [...def.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]).sort();
    assert.deepEqual(doBanco, [...IDS_TIPOS_ACAO].sort());
  });

  test('caju_app lê e inclui, mas NÃO altera nem apaga o histórico, nem muda a estrutura', async () => {
    await comoApp(async () => {
      const r = await sql(`insert into public.caju_sdr_acoes (membro_email, membro_nome, tipo, detalhes) values ('ana@exemplo.com', 'Ana', 'ligacao', '{"status":"atendida"}') returning id`);
      assert.equal((await sql('select count(*)::int as n from public.caju_sdr_acoes')).rows[0].n >= 1, true);
      await assert.rejects(sql(`update public.caju_sdr_acoes set tipo = 'busca' where id = $1`, r.rows[0].id), /permission denied/);
      await assert.rejects(sql(`delete from public.caju_sdr_acoes where id = $1`, r.rows[0].id), /permission denied/);
      await assert.rejects(db.exec('alter table public.caju_sdr_acoes add column x int'), /must be owner|permission denied/);
    });
  });

  test('o banco recusa tipo inventado, e-mail vazio, nicho/região longos, detalhes que não são objeto ou são grandes demais', async () => {
    await assert.rejects(acao({ tipo: "'inventada'" }), /caju_acoes_tipo/);
    await assert.rejects(sql(`insert into public.caju_sdr_acoes (membro_email, tipo) values ('a', 'busca')`), /caju_acoes_membro/);
    await assert.rejects(acao({ cols: ', nicho', vals: `, '${'x'.repeat(81)}'` }), /caju_acoes_nicho/);
    await assert.rejects(acao({ cols: ', regiao', vals: `, '${'x'.repeat(101)}'` }), /caju_acoes_regiao/);
    await assert.rejects(acao({ cols: ', detalhes', vals: `, '[1]'::jsonb` }), /caju_acoes_detalhes/);
    await assert.rejects(acao({ cols: ', detalhes', vals: `, jsonb_build_object('k', repeat('x', 1200))` }), /caju_acoes_detalhes/);
    await acao({ cols: ', nicho, regiao', vals: ", 'Barbearia', 'Pinheiros'" });
  });

  test('apagar o cliente não apaga o histórico de ações (a linha fica, sem o cliente)', async () => {
    const l = (await sql(`insert into public.caju_crm_leads (chave, nome) values ('apagar-1', 'Será apagado') returning id`)).rows[0];
    await acao({ cols: ', lead_id', vals: `, '${l.id}'` });
    await sql('delete from public.caju_crm_leads where id = $1', l.id);
    const r = await sql(`select count(*)::int as n from public.caju_sdr_acoes where lead_id is null and tipo = 'busca'`);
    assert.ok(r.rows[0].n >= 1);
    assert.equal((await sql('select count(*)::int as n from public.caju_sdr_acoes where lead_id = $1', l.id)).rows[0].n, 0);
  });

  test('o cliente recusa nota acima de 5, avaliações negativas e nicho/região fora do limite', async () => {
    const ins = (cols, vals) => sql(`insert into public.caju_crm_leads (chave, nome, ${cols}) values ('lead-${Math.random()}', 'X', ${vals})`);
    await assert.rejects(ins('nota', '5.5'), /caju_leads_nota|numeric field overflow/);
    await assert.rejects(ins('avaliacoes', '-1'), /caju_leads_avaliacoes/);
    await assert.rejects(ins('nicho', `'${'x'.repeat(81)}'`), /caju_leads_nicho/);
    await assert.rejects(ins('regiao', `'${'x'.repeat(101)}'`), /caju_leads_regiao/);
    await ins('nicho, regiao, avaliacoes, nota', "'Pet', 'Moema', 12, 4.5");
  });

  test('só o papel caju_app tem acesso (RLS ligada, anon e authenticated sem nada)', async () => {
    assert.equal((await sql(`select relrowsecurity from pg_class where relname = 'caju_sdr_acoes'`)).rows[0].relrowsecurity, true);
    for (const papel of ['anon', 'authenticated']) {
      await db.exec(`set role ${papel}`);
      try {
        await assert.rejects(sql('select 1 from public.caju_sdr_acoes'), /permission denied/);
      } finally {
        await db.exec('reset role');
      }
    }
  });
});

describe('migração 0018: preenche o histórico que já existe (só na primeira vez)', () => {
  test('cliente salvo, abordado e levado a "Reunião agendada" viram ações retroativas; rodar de novo não duplica', async () => {
    const db = await novoBanco('0017_prospeccao.sql'); // o banco como estava ANTES do KPI
    try {
      await db.query(`insert into public.caju_membros (email, nome) values ('ana@exemplo.com', 'Ana Souza')`);
      const hist = JSON.stringify([
        { em: '2026-12-02T12:00:00Z', por: 'Ana', texto: 'Salvou o cliente vindo da busca do SDR' },
        { em: '2026-12-03T12:00:00Z', por: 'Ana', texto: 'Moveu de "Primeiro contato" para "Reunião agendada"' },
        { em: '2026-12-05T12:00:00Z', por: 'Ana', texto: 'Marcou reunião para 05/12, 15:00' },
      ]);
      await db.query(
        `insert into public.caju_crm_leads (chave, nome, categoria, sdr_email, criado_em, abordado_em, historico, etapa) values
          ('lead-a', 'Barbearia A', 'Barbearia', 'ana@exemplo.com', '2026-12-01T12:00:00Z', '2026-12-02T13:00:00Z', $1::jsonb, 'reuniao-agendada'),
          ('lead-b', 'Sem SDR', 'Padaria', null, '2026-12-01T12:00:00Z', null, '[]'::jsonb, 'primeiro-contato'),
          ('lead-c', 'Só salvo', null, 'ana@exemplo.com', '2026-12-04T12:00:00Z', null, '[]'::jsonb, 'primeiro-contato')`,
        [hist],
      );
      await db.exec(ler('0018_kpi.sql'));
      const r = await db.query(`select tipo, membro_nome, nicho, criado_em, detalhes from public.caju_sdr_acoes order by tipo, criado_em`);
      const tipos = r.rows.map((x) => x.tipo);
      assert.deepEqual(tipos, ['abordagem-whatsapp', 'lead-salvo', 'lead-salvo', 'reuniao-marcada'], 'o cliente sem SDR não vira ação de ninguém');
      const reuniao = r.rows.find((x) => x.tipo === 'reuniao-marcada');
      assert.equal(new Date(reuniao.criado_em).toISOString(), '2026-12-03T12:00:00.000Z', 'vale a PRIMEIRA marca de reunião do histórico');
      assert.equal(reuniao.membro_nome, 'Ana Souza');
      assert.equal(reuniao.nicho, 'Barbearia', 'usa a categoria do Google como nicho dos clientes antigos');
      assert.ok(r.rows.every((x) => x.detalhes.retroativo === true));
      await db.exec(ler('0018_kpi.sql'));
      assert.equal((await db.query('select count(*)::int as n from public.caju_sdr_acoes')).rows[0].n, 4, 'rodar de novo não duplica');
    } finally {
      await db.close();
    }
  });
});
