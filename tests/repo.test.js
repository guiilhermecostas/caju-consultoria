// Mesma bateria para os dois repositórios: o de memória (testes/dev) e o Postgres real (PGlite + migrações 0001 e 0002).
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { ConflitoHorario } from '../server/lib/erros.js';
import { criarRepoMemoria } from '../server/repo/memoria.js';
import { criarRepoPostgres } from '../server/repo/postgres.js';

const sql = (f) => readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), 'utf8');
const MIN = 60_000;
const dado = (min, extra = {}) => {
  const inicio = new Date(Date.UTC(2030, 0, 15, 12, 0) + min * MIN);
  return { inicio: inicio.toISOString(), fim: new Date(+inicio + 30 * MIN).toISOString(), nome: 'Lúcia Ferreira', empresa: 'Studio', instagram: 'N/A', equipe: '1', faturamento: '0-5k', dor: 'Preciso organizar o atendimento do WhatsApp', email: 'a@x.com', whatsapp: '5511988887777', interesse: null, sala: randomBytes(32).toString('base64url'), ...extra };
};

function suite(nome, criar) {
  describe(`repositório ${nome}`, () => {
    let repo;
    let fechar;
    before(async () => ({ repo, fechar } = await criar()));
    after(() => fechar?.());

    test('cria, devolve com id e status, e o horário vira ocupado', async () => {
      const a = await repo.criarAgendamento(dado(0));
      assert.ok(a.id);
      assert.equal(a.status, 'confirmado');
      assert.equal(a.email_enviado, false);
      assert.equal(new Date(a.inicio).toISOString(), dado(0).inicio);
      const ocupados = await repo.listarOcupados(new Date(dado(-60).inicio), new Date(dado(600).inicio));
      assert.deepEqual(ocupados, [dado(0).inicio]);
    });

    test('mesmo horário → ConflitoHorario; corrida de 8 → só 1', async () => {
      await assert.rejects(repo.criarAgendamento(dado(0, { email: 'b@x.com' })), ConflitoHorario);
      const r = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => repo.criarAgendamento(dado(60, { email: `c${i}@x.com` }))));
      assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
      assert.ok(r.filter((x) => x.status === 'rejected').every((x) => x.reason instanceof ConflitoHorario));
    });

    test('conta futuros por e-mail e filtra por data', async () => {
      assert.equal(await repo.contarFuturosPorEmail('a@x.com', new Date(dado(-1000).inicio)), 1);
      assert.equal(await repo.contarFuturosPorEmail('a@x.com', new Date(dado(1000).inicio)), 0);
      assert.equal(await repo.contarFuturosPorEmail('ninguem@x.com', new Date(0)), 0);
    });

    test('lista próximos/passados/cancelados; cancelar libera o horário e não repete', async () => {
      const antes = new Date(dado(-1000).inicio);
      const depois = new Date(dado(1000).inicio);
      assert.equal((await repo.listarAgendamentos({ filtro: 'proximos', agora: antes })).length, 2);
      assert.equal((await repo.listarAgendamentos({ filtro: 'passados', agora: depois })).length, 2);
      assert.equal((await repo.listarAgendamentos({ filtro: 'passados', agora: antes })).length, 0);
      const [primeiro] = await repo.listarAgendamentos({ filtro: 'proximos', agora: antes });
      assert.equal(new Date(primeiro.inicio).toISOString(), dado(0).inicio, 'ordenado do mais próximo');
      const c = await repo.cancelarAgendamento(primeiro.id, new Date());
      assert.equal(c.status, 'cancelado');
      assert.equal(await repo.cancelarAgendamento(primeiro.id, new Date()), null);
      assert.equal((await repo.listarAgendamentos({ filtro: 'cancelados', agora: antes })).length, 1);
      await repo.criarAgendamento(dado(0, { email: 'novo@x.com' })); // horário livre de novo
    });

    test('renomearAgendamento: muda só o nome de conversa confirmada; cancelada ou inexistente → null', async () => {
      const a = await repo.criarAgendamento(dado(240));
      const r = await repo.renomearAgendamento(a.id, 'Nome Corrigido');
      assert.equal(r.nome, 'Nome Corrigido');
      assert.equal(r.email, a.email, 'o resto do cadastro não muda');
      await repo.cancelarAgendamento(a.id, new Date());
      assert.equal(await repo.renomearAgendamento(a.id, 'Outro Nome'), null);
      assert.equal(await repo.renomearAgendamento('00000000-0000-4000-8000-000000000000', 'Outro Nome'), null);
    });

    test('marcarEmail', async () => {
      const a = await repo.criarAgendamento(dado(120));
      await repo.marcarEmail(a.id, true);
      const lista = await repo.listarAgendamentos({ filtro: 'proximos', agora: new Date(dado(-1000).inicio) });
      assert.equal(lista.find((x) => x.id === a.id).email_enviado, true);
    });

    test('código do admin: uso único, 5 erros bloqueiam, limite por hora, novo invalida o antigo', async () => {
      const exp = new Date(Date.now() + 10 * MIN);
      assert.equal(await repo.novoCodigo({ email: 'adm@x.com', hash: 'h1', expiraEm: exp, maxPorHora: 5 }), true);
      assert.equal(await repo.tentarCodigo({ email: 'adm@x.com', hash: 'h1' }), true);
      assert.equal(await repo.tentarCodigo({ email: 'adm@x.com', hash: 'h1' }), false);

      await repo.novoCodigo({ email: 'adm@x.com', hash: 'h2', expiraEm: exp, maxPorHora: 5 });
      await repo.novoCodigo({ email: 'adm@x.com', hash: 'h3', expiraEm: exp, maxPorHora: 5 });
      assert.equal(await repo.tentarCodigo({ email: 'adm@x.com', hash: 'h2' }), false, 'antigo invalidado (e gasta tentativa do atual)');
      for (let i = 0; i < 5; i++) await repo.tentarCodigo({ email: 'adm@x.com', hash: 'errado' });
      assert.equal(await repo.tentarCodigo({ email: 'adm@x.com', hash: 'h3' }), false, 'bloqueado após 5 erros');

      assert.equal(await repo.novoCodigo({ email: 'adm@x.com', hash: 'h4', expiraEm: exp, maxPorHora: 5 }), true); // 4º na hora
      assert.equal(await repo.novoCodigo({ email: 'adm@x.com', hash: 'h5', expiraEm: exp, maxPorHora: 5 }), true); // 5º na hora
      assert.equal(await repo.novoCodigo({ email: 'adm@x.com', hash: 'h6', expiraEm: exp, maxPorHora: 5 }), false, '6º na mesma hora é recusado');
      await repo.novoCodigo({ email: 'exp@x.com', hash: 'e1', expiraEm: new Date(Date.now() - MIN), maxPorHora: 5 });
      assert.equal(await repo.tentarCodigo({ email: 'exp@x.com', hash: 'e1' }), false, 'expirado não vale');
    });

    test('sessão: cria, valida, expira, remove, limpa', async () => {
      await repo.criarSessao({ tokenHash: 'tok1', email: 'adm@x.com', expiraEm: new Date(Date.now() + 60 * MIN) });
      assert.deepEqual(await repo.obterSessao('tok1', new Date()), { email: 'adm@x.com' });
      assert.equal(await repo.obterSessao('tok1', new Date(Date.now() + 61 * MIN)), null, 'expirada');
      assert.equal(await repo.obterSessao('inexistente', new Date()), null);
      await repo.removerSessao('tok1');
      assert.equal(await repo.obterSessao('tok1', new Date()), null);
      await repo.criarSessao({ tokenHash: 'velha', email: 'adm@x.com', expiraEm: new Date(Date.now() - MIN) });
      await repo.limparExpirados(new Date());
    });

    test('sala avulsa: cria, lê, não repete e é limpa depois de 1 dia de vencida', async () => {
      const sala = randomBytes(32).toString('base64url');
      const expiraEm = new Date(Date.now() + 4 * 60 * MIN);
      await repo.criarSala({ sala, expiraEm });
      const lida = await repo.obterSalaAvulsa(sala);
      assert.equal(lida.sala, sala);
      assert.equal(new Date(lida.expira_em).toISOString(), expiraEm.toISOString());
      assert.equal(await repo.obterSalaAvulsa('y'.repeat(43)), null);
      await assert.rejects(repo.criarSala({ sala, expiraEm }), 'token repetido é recusado');
      await repo.limparExpirados(new Date(expiraEm.getTime() + 25 * 60 * MIN));
      assert.equal(await repo.obterSalaAvulsa(sala), null);
    });

    test('obterPorSala acha o agendamento pelo token e devolve nulo para desconhecido', async () => {
      const d = dado(900);
      const a = await repo.criarAgendamento(d);
      assert.equal((await repo.obterPorSala(d.sala)).id, a.id);
      assert.equal(await repo.obterPorSala('x'.repeat(43)), null);
    });
  });
}

suite('em memória', async () => ({ repo: criarRepoMemoria() }));

suite('Postgres (migrações 0001 a 0006 e 0013)', async () => {
  const db = new PGlite();
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
  await db.exec(sql('0001_agenda.sql'));
  await db.exec(sql('0002_papel_app.sql'));
  await db.exec(sql('0003_whatsapp_obrigatorio.sql'));
  await db.exec(sql('0004_sala_reuniao.sql'));
  await db.exec(sql('0005_salas_avulsas.sql'));
  await db.exec(sql('0006_whatsapp_so_para_novos.sql'));
  await db.exec(sql('0013_encaixe.sql')); // coluna `origem` usada pelo insert
  // o repositório roda COMO o usuário limitado, igual em produção
  await db.exec('set role caju_app');
  return { repo: criarRepoPostgres(db), fechar: () => db.close() };
});

describe('usuário limitado caju_app (Postgres)', () => {
  let db;
  before(async () => {
    db = new PGlite();
    await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
    await db.exec(sql('0001_agenda.sql'));
    // simula "outro sistema" já existente no mesmo projeto
    await db.exec(`create table public.accounts (id int primary key, saldo numeric); insert into public.accounts values (1, 100);`);
    await db.exec(sql('0002_papel_app.sql'));
    await db.exec(sql('0002_papel_app.sql')); // idempotente
    await db.exec('set role caju_app');
  });
  after(() => db.close());

  const erro = async (p) => p.then(() => null, (e) => e.code);

  test('NÃO consegue ler nem alterar tabelas de outro sistema', async () => {
    assert.equal(await erro(db.query('select * from public.accounts')), '42501');
    assert.equal(await erro(db.query('update public.accounts set saldo = 0')), '42501');
    assert.equal(await erro(db.query('delete from public.accounts')), '42501');
    assert.equal(await erro(db.query('drop table public.accounts')), '42501');
  });

  test('não consegue criar tabelas/schemas, alterar a estrutura nem truncar as caju_', async () => {
    assert.equal(await erro(db.query('create table public.intruso (x int)')), '42501');
    assert.equal(await erro(db.query('alter table public.caju_agendamentos add column x int')), '42501');
    assert.equal(await erro(db.query('drop table public.caju_agendamentos')), '42501');
    assert.equal(await erro(db.query('truncate public.caju_agendamentos')), '42501');
    assert.equal(await erro(db.query('create schema intruso')), '42501');
  });

  test('o outro sistema continua intacto', async () => {
    await db.exec('reset role');
    assert.equal((await db.query('select saldo from public.accounts')).rows[0].saldo, '100');
  });
});
