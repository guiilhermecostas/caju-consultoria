// Apresentação da reunião: o repositório (memória e Postgres real, como o usuário limitado caju_app) e a migração 0026.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { criarRepoMemoria } from '../server/repo/memoria.js';
import { criarRepoPostgres } from '../server/repo/postgres.js';

const hash = (b) => createHash('sha256').update(b).digest('hex');
const AGORA = new Date('2026-12-10T15:00:00Z');
const PDF = Buffer.from('%PDF-1.4\n% apresentacao de teste');
const dados = (extra = {}) => ({ titulo: 'Proposta Caju', nomeArquivo: 'proposta-caju.pdf', pdf: PDF, sha256: hash(PDF), paginas: 12, criadoPor: 'ana@exemplo.com', criadoPorNome: 'Ana', ...extra });
const ID_QUE_NAO_EXISTE = '00000000-0000-4000-8000-000000000000';

function suite(nome, criar) {
  describe(`apresentações · ${nome}`, () => {
    let repo;
    let fechar;
    before(async () => ({ repo, fechar } = await criar()));
    after(() => fechar?.());

    test('criar: devolve a linha SEM o PDF; a lista nunca traz o PDF; obter completo traz os bytes exatos', async () => {
      const a = await repo.criarApresentacao(dados());
      assert.deepEqual([a.titulo, a.nome_arquivo, a.paginas, a.tamanho, a.pdf_sha256, a.criado_por, a.criado_por_nome], ['Proposta Caju', 'proposta-caju.pdf', 12, PDF.length, hash(PDF), 'ana@exemplo.com', 'Ana']);
      assert.equal('pdf' in a, false);
      assert.match(a.id, /^[0-9a-f-]{36}$/);
      const lista = await repo.listarApresentacoes();
      assert.ok(lista.some((x) => x.id === a.id));
      for (const x of lista) assert.equal('pdf' in x, false, 'a lista não carrega o arquivo');
      assert.equal('pdf' in (await repo.obterApresentacao(a.id)), false);
      const completo = await repo.obterApresentacao(a.id, { completo: true });
      assert.equal(Buffer.compare(completo.pdf, PDF), 0);
      assert.equal(await repo.obterApresentacao(ID_QUE_NAO_EXISTE), null);
      assert.equal(await repo.obterApresentacao(ID_QUE_NAO_EXISTE, { completo: true }), null);
    });

    test('a lista vem da mais nova para a mais antiga', async () => {
      const a = await repo.criarApresentacao(dados({ titulo: 'Primeira lista' }));
      await new Promise((ok) => setTimeout(ok, 15));
      const b = await repo.criarApresentacao(dados({ titulo: 'Segunda lista' }));
      const ids = (await repo.listarApresentacoes()).map((x) => x.id);
      assert.ok(ids.indexOf(b.id) < ids.indexOf(a.id));
    });

    test('renomear muda só o título; apresentação que não existe → null', async () => {
      const a = await repo.criarApresentacao(dados());
      const r = await repo.renomearApresentacao(a.id, 'Novo título');
      assert.deepEqual([r.titulo, r.nome_arquivo, r.paginas], ['Novo título', 'proposta-caju.pdf', 12]);
      assert.equal((await repo.obterApresentacao(a.id)).titulo, 'Novo título');
      assert.equal(await repo.renomearApresentacao(ID_QUE_NAO_EXISTE, 'Qualquer'), null);
    });

    test('remover apaga uma vez só (a segunda devolve false)', async () => {
      const a = await repo.criarApresentacao(dados());
      assert.equal(await repo.removerApresentacao(a.id), true);
      assert.equal(await repo.removerApresentacao(a.id), false);
      assert.equal(await repo.obterApresentacao(a.id), null);
    });
  });
}

suite('memória', async () => ({ repo: criarRepoMemoria({ relogio: () => AGORA }) }));

async function bancoPostgres() {
  const db = new PGlite();
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
  const pasta = new URL('../supabase/migrations/', import.meta.url);
  for (const f of readdirSync(pasta).filter((x) => x.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, pasta), 'utf8'));
  return { db, pasta };
}
suite('Postgres, como o usuário limitado caju_app', async () => {
  const { db } = await bancoPostgres();
  await db.exec('set role caju_app');
  return { repo: criarRepoPostgres(db), fechar: () => db.close() };
});

describe('migração 0026 (Postgres real)', () => {
  let db;
  let pasta;
  before(async () => ({ db, pasta } = await bancoPostgres()));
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
  const inserir = (extra = {}) => {
    const v = { titulo: 'Proposta', nome_arquivo: 'p.pdf', pdf: PDF, pdf_sha256: hash(PDF), tamanho: 10, paginas: 3, criado_por: 'a@exemplo.com', ...extra };
    return comoApp(() => sql(`insert into public.caju_apresentacoes (titulo, nome_arquivo, pdf, pdf_sha256, tamanho, paginas, criado_por) values ($1, $2, $3, $4, $5, $6, $7) returning id`, v.titulo, v.nome_arquivo, v.pdf, v.pdf_sha256, v.tamanho, v.paginas, v.criado_por));
  };

  test('é idempotente', async () => {
    const f = readFileSync(new URL('0026_apresentacoes.sql', pasta), 'utf8');
    await db.exec(f);
    await db.exec(f);
  });

  test('regras do banco: título, tamanho, páginas e hash', async () => {
    await assert.rejects(inserir({ titulo: 'x' }), /caju_apr_titulo/);
    await assert.rejects(inserir({ titulo: 'x'.repeat(81) }), /caju_apr_titulo/);
    await assert.rejects(inserir({ paginas: 0 }), /caju_apr_tamanho/);
    await assert.rejects(inserir({ paginas: 201 }), /caju_apr_tamanho/);
    await assert.rejects(inserir({ tamanho: 16_777_217 }), /caju_apr_tamanho/);
    await assert.rejects(inserir({ pdf_sha256: 'curto' }), /caju_apr_hash/);
    assert.equal((await inserir()).rows.length, 1);
  });

  test('o usuário do app lê, grava, renomeia e apaga; os papéis públicos do Supabase não enxergam a tabela', async () => {
    const { rows } = await inserir();
    const id = rows[0].id;
    await comoApp(async () => {
      assert.equal((await sql('select id from public.caju_apresentacoes where id = $1', id)).rows.length, 1);
      await sql(`update public.caju_apresentacoes set titulo = 'Outro nome' where id = $1`, id);
      assert.equal((await sql('delete from public.caju_apresentacoes where id = $1', id)).affectedRows, 1);
    });
    for (const papel of ['anon', 'authenticated']) {
      await db.exec(`set role ${papel}`);
      try {
        await assert.rejects(sql('select id from public.caju_apresentacoes'), /permission denied/i, papel);
      } finally {
        await db.exec('reset role');
      }
    }
  });

  test('a regra de áreas do registro de atividade aceita "apresentacao" e continua recusando área inventada', async () => {
    await comoApp(async () => {
      await sql(`insert into public.caju_atividade (email, nome, tipo, secao, em) values ('a@exemplo.com', 'Ana', 'navegacao', 'apresentacao', now())`);
      await assert.rejects(sql(`insert into public.caju_atividade (email, nome, tipo, secao, em) values ('a@exemplo.com', 'Ana', 'navegacao', 'inventada', now())`), /caju_atividade_secao/);
    });
  });
});
