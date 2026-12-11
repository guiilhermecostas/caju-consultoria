// Roda a migração REAL num Postgres de verdade (PGlite, em memória) e testa o que o banco garante sozinho.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const SQL = readFileSync(new URL('../supabase/migrations/0001_agenda.sql', import.meta.url), 'utf8');

const ag = (extra = {}) => ({
  inicio: '2026-12-11T12:00:00Z',
  nome: 'Lúcia Ferreira',
  empresa: 'Studio Lúcia',
  instagram: 'studiolucia',
  equipe: '2-5',
  faturamento: '10k-30k',
  dor: 'Perco tempo no WhatsApp todo dia',
  email: 'lucia@exemplo.com',
  ...extra,
});

async function inserir(db, d) {
  const fim = new Date(+new Date(d.inicio) + 30 * 60_000).toISOString();
  return db.query(
    `insert into public.caju_agendamentos (inicio, fim, nome, empresa, instagram, equipe, faturamento, dor, email, status)
     values ($1, coalesce($10::timestamptz, $2::timestamptz), $3, $4, $5, $6, $7, $8, $9, coalesce($11, 'confirmado')) returning id`,
    [d.inicio, fim, d.nome, d.empresa, d.instagram, d.equipe, d.faturamento, d.dor, d.email, d.fim ?? null, d.status ?? null],
  );
}
const codigoErro = async (promessa) => {
  try {
    await promessa;
    return null;
  } catch (e) {
    return e.code ?? e.message;
  }
};

describe('migração 0001 no Postgres', () => {
  let db;
  before(async () => {
    db = new PGlite();
    // No Supabase estes papéis já existem; aqui criamos para poder testar permissões.
    await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
    await db.exec('grant usage on schema public to anon, authenticated, service_role; alter default privileges in schema public grant all on tables to anon, authenticated, service_role;');
    await db.exec(SQL);
  });
  after(() => db.close());

  test('é idempotente: rodar duas vezes não quebra', async () => {
    await db.exec(SQL);
  });

  test('RLS ligada nas 3 tabelas', async () => {
    const r = await db.query(`select relname, relrowsecurity from pg_class where relname like 'caju\\_%' and relkind = 'r' order by 1`);
    assert.deepEqual(r.rows.map((x) => x.relname), ['caju_admin_codigos', 'caju_admin_sessoes', 'caju_agendamentos']);
    assert.ok(r.rows.every((x) => x.relrowsecurity === true));
  });

  test('visitante anônimo e usuário logado NÃO leem nem escrevem nada', async () => {
    await inserir(db, ag({ inicio: '2026-12-11T13:00:00Z' }));
    for (const papel of ['anon', 'authenticated']) {
      await db.exec(`set role ${papel}`);
      for (const q of ['select * from public.caju_agendamentos', 'select * from public.caju_admin_sessoes', 'select * from public.caju_admin_codigos', `insert into public.caju_admin_sessoes (token_hash, email, expira_em) values ('x','y', now())`, 'delete from public.caju_agendamentos']) {
        const erro = await codigoErro(db.query(q));
        assert.equal(erro, '42501', `${papel}: ${q}`); // permission denied
      }
      assert.equal(await codigoErro(db.query(`select public.caju_admin_tentar_codigo('a','b')`)), '42501', `${papel} não executa funções do login`);
      await db.exec('reset role');
    }
  });

  test('o horário é único entre confirmados (23505) e volta a ficar livre se cancelado', async () => {
    const inicio = '2026-12-14T15:00:00Z';
    const primeiro = await inserir(db, ag({ inicio }));
    assert.equal(await codigoErro(inserir(db, ag({ inicio, email: 'b@exemplo.com' }))), '23505');
    await db.query(`update public.caju_agendamentos set status = 'cancelado', cancelado_em = now() where id = $1`, [primeiro.rows[0].id]);
    await inserir(db, ag({ inicio, email: 'c@exemplo.com' })); // agora pode
    assert.equal(await codigoErro(inserir(db, ag({ inicio, email: 'd@exemplo.com' }))), '23505');
  });

  test('corrida real: 8 inserts simultâneos no mesmo horário → só 1 entra', async () => {
    const inicio = '2026-12-15T16:30:00Z';
    const r = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => inserir(db, ag({ inicio, email: `c${i}@exemplo.com` }))));
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
    assert.equal(r.filter((x) => x.status === 'rejected' && x.reason.code === '23505').length, 7);
  });

  test('CHECKs: o banco recusa dados fora das regras mesmo que o servidor falhe', async () => {
    const casos = {
      'equipe inválida': ag({ inicio: '2026-12-16T12:00:00Z', equipe: '300' }),
      'faturamento inválido': ag({ inicio: '2026-12-16T12:00:00Z', faturamento: 'muito' }),
      'minuto fora da grade (:15)': ag({ inicio: '2026-12-16T12:15:00Z' }),
      'segundos': ag({ inicio: '2026-12-16T12:00:30Z' }),
      'duração diferente de 30 min': ag({ inicio: '2026-12-16T12:00:00Z', fim: '2026-12-16T13:30:00Z' }),
      'instagram inválido': ag({ inicio: '2026-12-16T12:00:00Z', instagram: 'com espaço' }),
      'status inválido': ag({ inicio: '2026-12-16T12:00:00Z', status: 'apagado' }),
      'dor curta': ag({ inicio: '2026-12-16T12:00:00Z', dor: 'curta' }),
      'dor enorme': ag({ inicio: '2026-12-16T12:00:00Z', dor: 'x'.repeat(1001) }),
      'nome curto': ag({ inicio: '2026-12-16T12:00:00Z', nome: 'ab' }),
    };
    for (const [nome, dados] of Object.entries(casos)) assert.equal(await codigoErro(inserir(db, dados)), '23514', nome);
    await inserir(db, ag({ inicio: '2026-12-16T12:30:00Z', instagram: 'N/A' })); // N/A é permitido
  });

  test('injeção de SQL nos campos é só texto (consulta parametrizada) e não derruba nada', async () => {
    await inserir(db, ag({ inicio: '2026-12-16T13:00:00Z', empresa: "x'); drop table public.caju_agendamentos; --" }));
    const r = await db.query('select count(*)::int as n from public.caju_agendamentos');
    assert.ok(r.rows[0].n > 0);
  });

  test('código do admin: máx. 5 códigos por hora; novo código invalida o anterior', async () => {
    const tentar = async (email, hash) => (await db.query('select public.caju_admin_tentar_codigo($1,$2) as ok', [email, hash])).rows[0].ok;
    const novo = async (email, hash, max = 5) => (await db.query(`select public.caju_admin_novo_codigo($1,$2, now() + interval '10 minutes', $3) as ok`, [email, hash, max])).rows[0].ok;

    assert.equal(await novo('a@x.com', 'h1'), true);
    assert.equal(await novo('a@x.com', 'h2'), true);
    assert.equal(await tentar('a@x.com', 'h1'), false, 'código antigo foi invalidado');
    assert.equal(await tentar('a@x.com', 'h2'), true);
    assert.equal(await tentar('a@x.com', 'h2'), false, 'só vale uma vez');

    assert.equal(await novo('b@x.com', 'h1'), true);
    assert.equal(await novo('b@x.com', 'h2'), true);
    assert.equal(await novo('b@x.com', 'h3'), true);
    assert.equal(await novo('b@x.com', 'h4'), true);
    assert.equal(await novo('b@x.com', 'h5'), true);
    assert.equal(await novo('b@x.com', 'h6'), false, 'sexto na mesma hora é recusado');
  });

  test('código do admin: 5 erros bloqueiam; expirado não vale', async () => {
    const tentar = async (email, hash) => (await db.query('select public.caju_admin_tentar_codigo($1,$2) as ok', [email, hash])).rows[0].ok;
    await db.query(`select public.caju_admin_novo_codigo('c@x.com','certo', now() + interval '10 minutes', 5)`);
    for (let i = 0; i < 5; i++) assert.equal(await tentar('c@x.com', 'errado'), false);
    assert.equal(await tentar('c@x.com', 'certo'), false, 'bloqueado depois de 5 erros');

    await db.query(`select public.caju_admin_novo_codigo('d@x.com','certo', now() - interval '1 minute', 5)`);
    assert.equal(await tentar('d@x.com', 'certo'), false, 'expirado');
  });

  test('migração 0003: WhatsApp obrigatório em novos agendamentos, sem mexer nos antigos', async () => {
    const m3 = readFileSync(new URL('../supabase/migrations/0003_whatsapp_obrigatorio.sql', import.meta.url), 'utf8');
    await db.exec(m3);
    await db.exec(m3); // idempotente
    assert.equal(await codigoErro(inserir(db, ag({ inicio: '2026-12-18T12:00:00Z' }))), '23514', 'sem WhatsApp é recusado');
    await db.query(
      `insert into public.caju_agendamentos (inicio, fim, nome, empresa, instagram, equipe, faturamento, dor, email, whatsapp)
       values ('2026-12-18T12:30:00Z', '2026-12-18T13:00:00Z', 'Lúcia Ferreira', 'Studio', 'N/A', '1', '0-5k', 'Dor com mais de dez letras', 'z@x.com', '5511988887777')`,
    );
    const antigos = await db.query('select count(*)::int as n from public.caju_agendamentos where whatsapp is null');
    assert.ok(antigos.rows[0].n > 0, 'linhas antigas sem WhatsApp continuam existindo');
  });

  test('service_role (o servidor) consegue operar normalmente', async () => {
    await db.exec('set role service_role');
    const r = await db.query('select count(*)::int as n from public.caju_agendamentos');
    assert.ok(r.rows[0].n > 0);
    assert.equal((await db.query(`select public.caju_admin_novo_codigo('s@x.com','h', now() + interval '10 minutes', 5) as ok`)).rows[0].ok, true);
    await db.exec('reset role');
  });

  test('migração 0004: sala de reunião única por agendamento, com preenchimento das linhas antigas', async () => {
    const m4 = readFileSync(new URL('../supabase/migrations/0004_sala_reuniao.sql', import.meta.url), 'utf8');
    const antes = (await db.query('select count(*)::int as n from public.caju_agendamentos')).rows[0].n;
    assert.ok(antes > 0);
    await db.exec(m4);
    await db.exec(m4); // idempotente
    const r = await db.query('select sala from public.caju_agendamentos');
    assert.equal(r.rows.length, antes, 'nenhuma linha perdida');
    assert.ok(r.rows.every((x) => /^[a-f0-9]{64}$/.test(x.sala)), 'todas ganharam um token de 64 caracteres');
    assert.equal(new Set(r.rows.map((x) => x.sala)).size, antes, 'tokens todos diferentes');
    assert.equal(await codigoErro(inserir(db, ag({ inicio: '2026-12-19T12:00:00Z', whatsapp: '5511988887777' }))), '23502', 'sem sala é recusado');
    const insere = (sala) =>
      db.query(
        `insert into public.caju_agendamentos (inicio, fim, nome, empresa, instagram, equipe, faturamento, dor, email, whatsapp, sala)
         values ('2026-12-19T13:00:00Z', '2026-12-19T13:30:00Z', 'Lúcia Ferreira', 'Studio', 'N/A', '1', '0-5k', 'Dor com mais de dez letras', 'w@x.com', '5511988887777', $1)`,
        [sala],
      );
    assert.equal(await codigoErro(insere('curto')), '23514', 'token curto demais');
    assert.equal(await codigoErro(insere('x'.repeat(40) + '!!!')), '23514', 'caracteres inválidos');
    await insere('a'.repeat(43));
    await db.query(`update public.caju_agendamentos set status = 'cancelado', cancelado_em = now() where email = 'w@x.com'`);
    assert.equal(await codigoErro(insere('a'.repeat(43))), '23505', 'o token nunca se repete, nem em cancelados');
  });

  test('migração 0005: tabela de salas avulsas com RLS, sem acesso para anon/authenticated', async () => {
    const m5 = readFileSync(new URL('../supabase/migrations/0005_salas_avulsas.sql', import.meta.url), 'utf8');
    await db.exec(m5);
    await db.exec(m5); // idempotente
    const t = (await db.query(`select relrowsecurity from pg_class where oid = 'public.caju_salas'::regclass`)).rows[0];
    assert.equal(t.relrowsecurity, true);
    const ins = (sala, exp = `now() + interval '4 hours'`) => db.query(`insert into public.caju_salas (sala, expira_em) values ($1, ${exp})`, [sala]);
    assert.equal(await codigoErro(ins('curto')), '23514');
    assert.equal(await codigoErro(ins('b'.repeat(43), `now() - interval '1 hour'`)), '23514', 'não nasce já vencida');
    await ins('b'.repeat(43));
    assert.equal(await codigoErro(ins('b'.repeat(43))), '23505');
    for (const papel of ['anon', 'authenticated']) {
      await db.exec(`set role ${papel}`);
      assert.equal(await codigoErro(db.query('select * from public.caju_salas')), '42501', `${papel} não lê`);
      await db.exec('reset role');
    }
  });

  test('migração 0006: agendamento antigo (sem WhatsApp) pode ser cancelado; novos continuam exigindo WhatsApp', async () => {
    const m3 = readFileSync(new URL('../supabase/migrations/0003_whatsapp_obrigatorio.sql', import.meta.url), 'utf8');
    const m6 = readFileSync(new URL('../supabase/migrations/0006_whatsapp_so_para_novos.sql', import.meta.url), 'utf8');
    // reproduz o estado real: linha antiga sem WhatsApp + regra da 0003 (versão antiga)
    await db.exec('alter table public.caju_agendamentos drop constraint if exists caju_ag_whatsapp_obrigatorio');
    await db.query(
      `insert into public.caju_agendamentos (inicio, fim, nome, empresa, instagram, equipe, faturamento, dor, email, sala, criado_em)
       values ('2026-12-22T12:00:00Z', '2026-12-22T12:30:00Z', 'Lúcia Ferreira', 'Studio', 'N/A', '1', '0-5k', 'Dor com mais de dez letras', 'antigo@x.com', $1, '2026-12-10T22:34:16Z')`,
      ['c'.repeat(43)],
    );
    await db.exec(m3);
    const cancelar = () => db.query(`update public.caju_agendamentos set status = 'cancelado', cancelado_em = now() where email = 'antigo@x.com'`);
    assert.equal(await codigoErro(cancelar()), '23514', 'antes da 0006: o erro que a dona viu');
    await db.exec(m6);
    await db.exec(m6); // idempotente
    await cancelar();
    assert.equal((await db.query(`select status from public.caju_agendamentos where email = 'antigo@x.com'`)).rows[0].status, 'cancelado');
    const semWhats = (sala) =>
      db.query(
        `insert into public.caju_agendamentos (inicio, fim, nome, empresa, instagram, equipe, faturamento, dor, email, sala)
         values ('2026-12-23T12:00:00Z', '2026-12-23T12:30:00Z', 'Lúcia Ferreira', 'Studio', 'N/A', '1', '0-5k', 'Dor com mais de dez letras', 'novo@x.com', $1)`,
        [sala],
      );
    assert.equal(await codigoErro(semWhats('d'.repeat(43))), '23514', 'agendamento novo sem WhatsApp continua recusado');
  });
});
