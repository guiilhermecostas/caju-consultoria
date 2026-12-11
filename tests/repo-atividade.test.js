// Repositório da atividade da equipe: mesma bateria na memória e no Postgres real (PGlite + migrações, rodando COMO o usuário limitado caju_app).
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { criarRepoMemoria } from '../server/repo/memoria.js';
import { criarRepoPostgres } from '../server/repo/postgres.js';

const sql = (f) => readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), 'utf8');
const migracoes = () => readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter((f) => f.endsWith('.sql')).sort();
const ev = (email, tipo, em, extra = {}) => ({ email, nome: 'Fulano', tipo, secao: null, alvo: null, em, ...extra });

function suite(nome, criar) {
  describe(`repositório ${nome}: atividade da equipe`, () => {
    let repo;
    let fechar;
    before(async () => ({ repo, fechar } = await criar()));
    after(() => fechar?.());

    test('registra em lote, filtra por período e por pessoa, em ordem, e conta', async () => {
      await repo.registrarAtividade([]); // lote vazio não quebra
      await repo.registrarAtividade([
        ev('a@x.com', 'clique', '2026-12-10T12:00:03.000Z', { secao: 'crm', alvo: 'Salvar' }),
        ev('a@x.com', 'entrada', '2026-12-10T12:00:00.000Z'),
        ev('b@x.com', 'ativo', '2026-12-10T12:00:10.000Z', { secao: 'sdr' }),
        ev('a@x.com', 'ativo', '2026-12-11T12:00:00.000Z', { secao: 'crm' }),
      ]);
      const dia10 = await repo.listarAtividade({ de: '2026-12-10T00:00:00Z', ate: '2026-12-11T00:00:00Z' });
      assert.deepEqual(dia10.map((e) => `${e.email}:${e.tipo}`), ['a@x.com:entrada', 'a@x.com:clique', 'b@x.com:ativo'], 'ordenado por horário; o fim do período é exclusivo');
      assert.equal(dia10[1].alvo, 'Salvar');
      assert.equal(dia10[1].secao, 'crm');
      assert.equal(dia10[0].secao, null);
      assert.match(dia10[0].em, /^2026-12-10T12:00:00\.000Z$/, 'horário volta como ISO em UTC');
      assert.deepEqual((await repo.listarAtividade({ de: '2026-12-10T00:00:00Z', ate: '2026-12-12T00:00:00Z', email: 'a@x.com' })).map((e) => e.tipo), ['entrada', 'clique', 'ativo']);
      assert.equal((await repo.listarAtividade({ de: '2026-12-10T00:00:00Z', ate: '2026-12-12T00:00:00Z', limite: 2 })).length, 2, 'respeita o limite');
      assert.equal(await repo.contarAtividade('a@x.com', '2026-12-11T00:00:00Z'), 1);
      assert.equal(await repo.contarAtividade('a@x.com', '2026-12-01T00:00:00Z'), 3);
      assert.equal(await repo.contarAtividade('ninguem@x.com', '2026-12-01T00:00:00Z'), 0);
    });

    test('apagar o que é anterior a uma data devolve quantos saíram', async () => {
      assert.equal(await repo.apagarAtividadeAntes('2026-12-11T00:00:00Z'), 3);
      assert.equal((await repo.listarAtividade({ de: '2026-01-01T00:00:00Z', ate: '2027-01-01T00:00:00Z' })).length, 1);
      assert.equal(await repo.apagarAtividadeAntes('2026-12-11T00:00:00Z'), 0);
    });
  });
}

suite('em memória', async () => ({ repo: criarRepoMemoria() }));

suite('Postgres (migrações aplicadas)', async () => {
  const db = new PGlite();
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
  for (const arquivo of migracoes()) await db.exec(sql(arquivo));
  await db.exec(sql('0008_atividade.sql')); // idempotente: rodar de novo não pode falhar
  await db.exec('set role caju_app');
  return { repo: criarRepoPostgres(db), fechar: () => db.close() };
});

describe('migração 0008 no Postgres: o que o banco garante sozinho', () => {
  let db;
  before(async () => {
    db = new PGlite();
    await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
    for (const arquivo of migracoes()) await db.exec(sql(arquivo));
    await db.exec('set role caju_app');
  });
  after(() => db.close());
  const codigo = (p) => p.then(() => null, (e) => e.code);
  const ins = (cols, vals) => db.query(`insert into caju_atividade (email, nome, em, ${cols}) values ('a@x.com', 'A', now(), ${vals})`);

  test('constraints recusam tipo, área e alvo fora do padrão', async () => {
    assert.equal(await codigo(ins('tipo', `'espionar'`)), '23514');
    assert.equal(await codigo(ins('tipo, secao', `'clique', 'hackear'`)), '23514');
    assert.equal(await codigo(ins('tipo, alvo', `'clique', repeat('a', 81)`)), '23514');
    assert.equal(await codigo(ins('tipo, secao, alvo', `'clique', 'crm', 'Salvar'`)), null);
  });

  test('caju_app só lê, grava e apaga: não altera linhas nem a estrutura (o histórico não se reescreve)', async () => {
    assert.equal(await codigo(db.query(`update caju_atividade set alvo = 'x'`)), '42501', 'sem UPDATE');
    assert.equal(await codigo(db.query('alter table caju_atividade add column x int')), '42501');
    assert.equal(await codigo(db.query('delete from caju_atividade where em < now() - interval \'1 day\'')), null, 'DELETE existe (retenção)');
  });
});
