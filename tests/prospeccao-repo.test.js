// Prospecção: o repositório se comporta igual na memória e no Postgres real (como o usuário limitado caju_app) e a migração 0017
// protege o que importa: uma conversa ativa por número, uma por ligação, bloqueio que ninguém apaga.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { criarRepoMemoria } from '../server/repo/memoria.js';
import { criarRepoPostgres } from '../server/repo/postgres.js';

const T0 = new Date('2030-01-15T15:00:00Z');
const base = (n, extra = {}) => ({ chave: `55119${String(n).padStart(8, '0')}`, numero: `55119${String(n).padStart(8, '0')}`, nome: 'Padaria Pão Quente', responsavel: 'ana@exemplo.com', ...extra });

function suite(nome, criar) {
  describe(`repositório: prospecção (${nome})`, () => {
    let ctx;
    let repo;
    before(async () => {
      ctx = await criar();
      repo = ctx.repo;
    });
    after(() => ctx.fechar?.());

    test('cria, lê e atualiza só colunas permitidas (contexto JSON volta como objeto, horários como ISO)', async () => {
      const p = await repo.criarProspeccao(base(1, { proximoEm: T0, contexto: { fase: 'abertura' } }));
      assert.equal(p.estado, 'abertura-pendente');
      assert.equal(p.proximo_em, T0.toISOString());
      assert.deepEqual(p.contexto, { fase: 'abertura' });
      assert.equal(p.toques, 0);
      const a = await repo.atualizarProspeccao(p.id, { estado: 'aguardando', msgs_bot: 1, ultima_nossa_msg: 'ABC', ultima_nossa_em: T0, contexto: { fase: 'quando', opcoes: [{ data: '2030-01-16', hora: '10:00' }] }, id: 'outro', criado_em: '2000-01-01T00:00:00Z' });
      assert.equal(a.estado, 'aguardando');
      assert.equal(a.id, p.id, 'id não é gravável');
      assert.equal(a.criado_em, p.criado_em, 'criado_em não é gravável');
      assert.equal(a.ultima_nossa_em, T0.toISOString());
      assert.deepEqual(a.contexto.opcoes, [{ data: '2030-01-16', hora: '10:00' }]);
      assert.equal((await repo.obterProspeccao(p.id)).msgs_bot, 1);
      assert.equal(await repo.obterProspeccao('00000000-0000-4000-8000-000000000000'), null);
      assert.equal(await repo.atualizarProspeccao('00000000-0000-4000-8000-000000000000', { toques: 1 }), null);
    });

    test('um número só tem UMA conversa ativa; depois de encerrada, pode ter outra', async () => {
      const a = await repo.criarProspeccao(base(2));
      assert.ok(a);
      assert.equal(await repo.criarProspeccao(base(2)), null, 'segunda ativa do mesmo número é recusada');
      assert.equal((await repo.prospeccaoAtiva(base(2).chave)).id, a.id);
      await repo.atualizarProspeccao(a.id, { estado: 'encerrado', motivo_fim: 'sem-resposta' });
      assert.equal(await repo.prospeccaoAtiva(base(2).chave), null);
      const b = await repo.criarProspeccao(base(2));
      assert.ok(b, 'encerrada libera o número');
      assert.equal((await repo.ultimaProspeccao(base(2).chave)).id, b.id, 'a última é a mais nova');
    });

    test('reservar é atômico: só uma rodada passa do estado antigo para o novo', async () => {
      const a = await repo.criarProspeccao(base(3));
      const [x, y] = await Promise.all([repo.reservarProspeccao(a.id, ['abertura-pendente'], 'enviando'), repo.reservarProspeccao(a.id, ['abertura-pendente'], 'enviando')]);
      assert.equal([x, y].filter(Boolean).length, 1);
      assert.equal(await repo.reservarProspeccao(a.id, ['abertura-pendente'], 'enviando'), null);
      assert.equal((await repo.obterProspeccao(a.id)).estado, 'enviando');
    });

    test('devidas: só o que já chegou a hora, na ordem; "enviando" parado há muito tempo também aparece', async () => {
      const cedo = await repo.criarProspeccao(base(4, { proximoEm: new Date(+T0 - 60_000) }));
      const tarde = await repo.criarProspeccao(base(5, { proximoEm: new Date(+T0 + 3_600_000) }));
      const semHora = await repo.criarProspeccao(base(6));
      const devidas = (await repo.listarProspeccoesDevidas({ agora: T0, limite: 50 })).map((p) => p.id);
      assert.ok(devidas.includes(cedo.id));
      assert.ok(!devidas.includes(tarde.id), 'ainda não é a hora');
      assert.ok(!devidas.includes(semHora.id), 'sem horário marcado');
      assert.ok(devidas.indexOf(cedo.id) >= 0);
      const preso = await repo.criarProspeccao(base(7));
      await repo.reservarProspeccao(preso.id, ['abertura-pendente'], 'enviando');
      assert.ok(!(await repo.listarProspeccoesDevidas({ agora: new Date(Date.now()), limite: 50, presaMin: 10 })).some((p) => p.id === preso.id), 'recém reservado não é "preso"');
      assert.ok((await repo.listarProspeccoesDevidas({ agora: new Date(Date.now() + 11 * 60_000), limite: 50, presaMin: 10 })).some((p) => p.id === preso.id), 'preso há 11 min aparece');
    });

    test('bloqueio: pediu para parar vale para sempre; recusou vale só dentro do prazo', async () => {
      const parou = await repo.criarProspeccao(base(8));
      await repo.atualizarProspeccao(parou.id, { estado: 'encerrado', motivo_fim: 'pediu-parar' });
      const recusou = await repo.criarProspeccao(base(9));
      await repo.atualizarProspeccao(recusou.id, { estado: 'encerrado', motivo_fim: 'recusou' });
      const livre = await repo.criarProspeccao(base(10));
      await repo.atualizarProspeccao(livre.id, { estado: 'encerrado', motivo_fim: 'sem-resposta' });
      const futuro = new Date(Date.now() + 40 * 86_400_000);
      assert.equal(await repo.numeroBloqueado(base(8).chave, futuro), true, 'pediu para parar: nunca mais');
      assert.equal(await repo.numeroBloqueado(base(9).chave, new Date(Date.now() - 86_400_000)), true, 'recusou há pouco');
      assert.equal(await repo.numeroBloqueado(base(9).chave, futuro), false, 'recusou há mais que o prazo');
      assert.equal(await repo.numeroBloqueado(base(10).chave, new Date(0)), false, 'sem resposta não bloqueia');
      assert.equal(await repo.numeroBloqueado('5511900000000', new Date(0)), false);
    });

    test('contar do dia e listar as recentes', async () => {
      const antes = await repo.contarProspeccoesDesde(new Date(Date.now() - 60_000));
      await repo.criarProspeccao(base(11));
      assert.equal(await repo.contarProspeccoesDesde(new Date(Date.now() - 60_000)), antes + 1);
      assert.equal(await repo.contarProspeccoesDesde(new Date(Date.now() + 86_400_000)), 0);
      const lista = await repo.listarProspeccoesDesde(new Date(Date.now() - 60_000));
      assert.ok(lista.some((p) => p.chave === base(11).chave));
    });

    test('a mesma ligação nunca gera duas conversas', async () => {
      const lig = await repo.criarLigacao({ numero: '+5511977776666', nome: 'X', membroEmail: 'ana@exemplo.com' });
      const a = await repo.criarProspeccao(base(12, { ligacaoId: lig.id }));
      assert.ok(a);
      await repo.atualizarProspeccao(a.id, { estado: 'encerrado', motivo_fim: 'sem-resposta' });
      assert.equal(await repo.criarProspeccao(base(12, { ligacaoId: lig.id })), null, 'o aviso da Twilio repetido não cria outra');
    });
  });
}
suite('memória', async () => ({ repo: criarRepoMemoria() }));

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

describe('migração 0017 (Postgres real)', () => {
  let db;
  let pasta;
  before(async () => ({ db, pasta } = await bancoPostgres()));
  after(() => db.close());
  const sql = (texto, ...p) => db.query(texto, p);

  test('é idempotente', async () => {
    await db.exec(readFileSync(new URL('0017_prospeccao.sql', pasta), 'utf8'));
    await db.exec(readFileSync(new URL('0017_prospeccao.sql', pasta), 'utf8'));
  });

  test('caju_app lê, cria e atualiza, mas NÃO apaga (o bloqueio de quem pediu para parar é permanente) nem altera a estrutura', async () => {
    await db.exec('set role caju_app');
    try {
      const r = await sql(`insert into public.caju_prospeccoes (chave, numero, responsavel_email) values ('5511911112222', '5511911112222', 'ana@exemplo.com') returning id`);
      await sql(`update public.caju_prospeccoes set toques = 1 where id = $1`, r.rows[0].id);
      await assert.rejects(sql(`delete from public.caju_prospeccoes where id = $1`, r.rows[0].id), /permission denied/);
      await assert.rejects(db.exec('alter table public.caju_prospeccoes add column x int'), /must be owner|permission denied/);
    } finally {
      await db.exec('reset role');
    }
  });

  test('o banco recusa estado inválido, "encerrado" sem motivo, motivo sem "encerrado", número feio e contagem absurda', async () => {
    const ins = (extra) => sql(`insert into public.caju_prospeccoes (chave, numero, responsavel_email ${extra.cols ?? ''}) values ('5511922223333', '5511922223333', 'ana@exemplo.com' ${extra.vals ?? ''})`);
    await assert.rejects(ins({ cols: ', estado', vals: ", 'qualquer'" }), /caju_prosp_estado/);
    await assert.rejects(ins({ cols: ', estado', vals: ", 'encerrado'" }), /caju_prosp_fim/);
    await assert.rejects(ins({ cols: ', motivo_fim', vals: ", 'recusou'" }), /caju_prosp_fim/);
    await assert.rejects(ins({ cols: ', estado, motivo_fim', vals: ", 'encerrado', 'inventado'" }), /caju_prosp_motivo/);
    await assert.rejects(ins({ cols: ', toques', vals: ', 99' }), /caju_prosp_contagens/);
    await assert.rejects(sql(`insert into public.caju_prospeccoes (chave, numero, responsavel_email) values ('abc', '5511922223333', 'ana@exemplo.com')`), /caju_prosp_numero/);
    await ins({});
    await assert.rejects(ins({}), /caju_prosp_ativa/, 'duas ativas do mesmo número');
  });

  test('só o papel caju_app tem acesso (RLS ligada, anon e authenticated sem nada)', async () => {
    const r = await sql(`select relrowsecurity from pg_class where relname = 'caju_prospeccoes'`);
    assert.equal(r.rows[0].relrowsecurity, true);
    for (const papel of ['anon', 'authenticated']) {
      await db.exec(`set role ${papel}`);
      try {
        await assert.rejects(sql('select 1 from public.caju_prospeccoes'), /permission denied/);
      } finally {
        await db.exec('reset role');
      }
    }
  });
});
