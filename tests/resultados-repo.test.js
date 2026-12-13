// Resultado da reunião e follow-up automático: o repositório (memória e Postgres real, como o usuário limitado caju_app) e a migração 0021.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { IDS_TIPOS_ACAO } from '../shared/kpi.js';
import { criarRepoMemoria } from '../server/repo/memoria.js';
import { criarRepoPostgres } from '../server/repo/postgres.js';

const AGORA = new Date('2026-12-10T15:00:00Z');
const CHAVE_A = '5511988887777';
const nova = (n, extra = {}) => ({ inicio: new Date(+AGORA - n * 3_600_000).toISOString(), fim: new Date(+AGORA - n * 3_600_000 + 1_800_000).toISOString(), nome: 'Maria da Padaria', empresa: 'Padaria Pão Quente', email: `m${n}@exemplo.com`, whatsapp: CHAVE_A, sala: randomBytes(16).toString('hex'), origem: 'encaixe', ...extra });

function suite(nome, criar) {
  describe(`resultado da reunião e follow-up · ${nome}`, () => {
    let repo;
    let fechar;
    let ag;
    before(async () => ({ repo, fechar } = await criar()));
    after(() => fechar?.());

    test('resultado: um por reunião; salvar de novo atualiza; vendeu exige serviço e valor; venda agendada exige o dia (CHECK no banco)', async () => {
      ag = await repo.criarAgendamento(nova(3));
      assert.equal(await repo.obterResultado(ag.id), null);
      const a = await repo.salvarResultado({ agendamentoId: ag.id, resultado: 'nao-vendeu', motivo: 'Achou caro', followupAuto: true, registradoPor: 'ana@exemplo.com' });
      assert.deepEqual([a.resultado, a.motivo, a.followup_auto, a.fechamento_em, a.valor_centavos], ['nao-vendeu', 'Achou caro', true, null, null]);
      const b = await repo.salvarResultado({ agendamentoId: ag.id, resultado: 'venda-agendada', fechamentoEm: '2026-12-15', servico: 'Site profissional', valorCentavos: 250000, registradoPor: 'bia@exemplo.com' });
      assert.equal(b.id, a.id, 'a mesma linha');
      assert.deepEqual([b.resultado, b.fechamento_em, b.valor_centavos, b.registrado_por, b.motivo, b.followup_auto], ['venda-agendada', '2026-12-15', 250000, 'bia@exemplo.com', null, false]);
      assert.equal(typeof b.valor_centavos, 'number', 'bigint do banco vira número');
      assert.equal(await repo.salvarResultado({ agendamentoId: '00000000-0000-4000-8000-000000000000', resultado: 'nao-vendeu', registradoPor: 'x@exemplo.com' }), null, 'reunião que não existe');
      assert.deepEqual((await repo.listarResultados([ag.id, '00000000-0000-4000-8000-000000000000'])).map((r) => r.id), [a.id]);
      assert.deepEqual(await repo.listarResultados([]), []);
    });

    test('venda agendada: aparece com os dados da reunião, pelo dia; o aviso do dia sai UMA vez e volta a valer se o dia muda', async () => {
      const outro = await repo.criarAgendamento(nova(5, { whatsapp: '5511977776666', nome: 'João Silva' }));
      await repo.salvarResultado({ agendamentoId: outro.id, resultado: 'venda-agendada', fechamentoEm: '2026-12-12', registradoPor: 'ana@exemplo.com' });
      const lista = await repo.listarVendasAgendadas();
      assert.deepEqual(lista.map((r) => [r.fechamento_em, r.agendamento.nome]), [['2026-12-12', 'João Silva'], ['2026-12-15', 'Maria da Padaria']]);
      assert.equal(typeof lista[0].agendamento.inicio, 'string');
      assert.ok((await repo.reservarAvisoFechamento(outro.id)).fechamento_avisado_em);
      assert.equal(await repo.reservarAvisoFechamento(outro.id), null, 'segunda rodada não repete o aviso');
      await repo.salvarResultado({ agendamentoId: outro.id, resultado: 'venda-agendada', fechamentoEm: '2026-12-12', registradoPor: 'ana@exemplo.com' });
      assert.equal(await repo.reservarAvisoFechamento(outro.id), null, 'mesmo dia: continua avisado');
      await repo.salvarResultado({ agendamentoId: outro.id, resultado: 'venda-agendada', fechamentoEm: '2026-12-13', registradoPor: 'ana@exemplo.com' });
      assert.ok(await repo.reservarAvisoFechamento(outro.id), 'dia novo: avisa de novo');
      assert.equal(await repo.reservarAvisoFechamento(ag.id).then((x) => x?.agendamento_id), ag.id);
      await repo.salvarResultado({ agendamentoId: outro.id, resultado: 'nao-vendeu', registradoPor: 'ana@exemplo.com' });
      assert.equal(await repo.reservarAvisoFechamento(outro.id), null, 'só vale para venda agendada');
      assert.deepEqual((await repo.atualizarResultado(outro.id, { motivo_cliente: 'preco', resultado: 'vendeu' })).motivo_cliente, 'preco');
      assert.equal((await repo.obterResultado(outro.id)).resultado, 'nao-vendeu', 'só o motivo do cliente muda por aqui');
    });

    test('reuniões sem resultado: só as confirmadas que já começaram (até 30 dias), a mais recente primeiro', async () => {
      const velha = await repo.criarAgendamento(nova(24 * 40));
      const futura = await repo.criarAgendamento(nova(-5));
      const cancelada = await repo.criarAgendamento(nova(30));
      await repo.cancelarAgendamento(cancelada.id, AGORA.toISOString());
      const sem = await repo.criarAgendamento(nova(7));
      const ids = (await repo.listarReunioesSemResultado({ agora: AGORA })).map((a) => a.id);
      assert.deepEqual(ids, [sem.id]);
      assert.ok(![velha.id, futura.id, cancelada.id, ag.id].some((id) => ids.includes(id)));
    });

    test('follow-up: um ativo por número; reservar é atômico; devidos; "pare" bloqueia para sempre (e a recusa por 30 dias); o mais recente por reunião', async () => {
      const f = await repo.criarFollowup({ chave: CHAVE_A, numero: CHAVE_A, agendamentoId: ag.id, nome: 'Maria', responsavel: 'ana@exemplo.com', proximoEm: new Date(+AGORA - 60_000), contexto: { fase: 'motivo' } });
      assert.deepEqual([f.estado, f.contexto, f.toques], ['pendente', { fase: 'motivo' }, 0]);
      assert.equal(await repo.criarFollowup({ chave: CHAVE_A, numero: CHAVE_A, responsavel: 'ana@exemplo.com' }), null, 'um ativo por número');
      assert.equal((await repo.followupAtivo(CHAVE_A)).id, f.id);
      assert.deepEqual((await repo.listarFollowupsDevidos({ agora: AGORA })).map((x) => x.id), [f.id]);
      assert.equal((await repo.reservarFollowup(f.id, ['pendente'], 'enviando')).estado, 'enviando');
      assert.equal(await repo.reservarFollowup(f.id, ['pendente'], 'enviando'), null, 'a segunda rodada perde');
      assert.deepEqual(await repo.listarFollowupsDevidos({ agora: AGORA }), [], 'enviando recente não é devido');
      const depois = await repo.atualizarFollowup(f.id, { estado: 'aguardando', toques: 1, msgs_bot: 2, contexto: { fase: 'proxima', chatId: 'x' }, proximo_em: new Date(+AGORA + 3_600_000), numero: 'hacker', chave: 'hacker', id: 'x' });
      assert.deepEqual([depois.estado, depois.toques, depois.contexto.fase, depois.numero, depois.id], ['aguardando', 1, 'proxima', CHAVE_A, f.id], 'só colunas permitidas');
      const agoraReal = Date.now();
      assert.equal(await repo.numeroBloqueado(CHAVE_A, new Date(agoraReal - 30 * 86_400_000)), false);
      await repo.atualizarFollowup(f.id, { estado: 'encerrado', motivo_fim: 'recusou', proximo_em: null });
      assert.equal(await repo.numeroBloqueado(CHAVE_A, new Date(agoraReal - 3_600_000)), true, 'recusou há pouco');
      assert.equal(await repo.numeroBloqueado(CHAVE_A, new Date(agoraReal + 86_400_000)), false, 'a recusa antiga (antes do limite) não vale');
      const g = await repo.criarFollowup({ chave: CHAVE_A, numero: CHAVE_A, agendamentoId: ag.id, responsavel: 'ana@exemplo.com' });
      assert.ok(g, 'encerrado libera um novo');
      await repo.atualizarFollowup(g.id, { estado: 'encerrado', motivo_fim: 'pediu-parar' });
      assert.equal(await repo.numeroBloqueado(CHAVE_A, new Date(agoraReal + 365 * 86_400_000)), true, 'pediu para parar: nunca mais');
      assert.equal((await repo.ultimoFollowup(CHAVE_A)).id, g.id);
      assert.deepEqual((await repo.listarFollowupsPorAgendamento([ag.id])).map((x) => x.id), [g.id], 'o mais recente da reunião');
      assert.equal(await repo.contarFollowupsDesde(new Date(agoraReal - 86_400_000)), 2);
      assert.equal(await repo.reservarFollowup('00000000-0000-4000-8000-000000000000', ['pendente'], 'enviando'), null);
      assert.equal((await repo.listarFollowupsDesde(new Date(agoraReal - 3_600_000))).length, 2);
    });
  });
}

suite('memória', async () => ({ repo: criarRepoMemoria() })); // relógio real: o Postgres também usa o now() do banco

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
  // o Postgres usa now() do banco: as datas de "agora" do teste valem para o que o teste manda; a criação usa o relógio real
  return { repo: criarRepoPostgres(db), fechar: () => db.close() };
});

describe('migração 0021 (Postgres real)', () => {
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
  let hora = 0;
  const reuniao = async () => {
    const inicio = new Date(Date.UTC(2026, 11, 1, 12) + 3_600_000 * hora++);
    return (await sql(`insert into public.caju_agendamentos (inicio, fim, nome, empresa, email, whatsapp, sala, origem) values ($2, $3, 'Maria Souza', 'Padaria', 'm@exemplo.com', '5511988887777', $1, 'encaixe') returning id`, randomBytes(16).toString('hex'), inicio.toISOString(), new Date(+inicio + 1_800_000).toISOString())).rows[0].id;
  };

  test('é idempotente', async () => {
    const f = readFileSync(new URL('0021_resultado_reuniao.sql', pasta), 'utf8');
    await db.exec(f);
    await db.exec(f);
  });

  test('o KPI aceita a ação "resultado-reuniao" e a lista do CHECK é a mesma do código', async () => {
    const ok = (await sql(`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'caju_acoes_tipo'`)).rows[0].def;
    for (const tipo of IDS_TIPOS_ACAO) assert.ok(ok.includes(`'${tipo}'`), `o banco não conhece a ação ${tipo}`);
    assert.equal((ok.match(/'[a-z-]+'/g) ?? []).length, IDS_TIPOS_ACAO.length);
    await comoApp(() => sql(`insert into public.caju_sdr_acoes (membro_email, tipo) values ('a@exemplo.com', 'resultado-reuniao')`));
  });

  test('regras do banco: resultado válido, vendeu com serviço e valor, venda agendada com dia, motivo do cliente conhecido, um por reunião', async () => {
    const id = await reuniao();
    const ins = (campos, valores) => comoApp(() => sql(`insert into public.caju_reuniao_resultados (agendamento_id, registrado_por, ${campos}) values ($1, 'a@exemplo.com', ${valores.map((_, i) => `$${i + 2}`).join(', ')})`, id, ...valores));
    await assert.rejects(ins('resultado', ['talvez']), /caju_res_resultado/);
    await assert.rejects(ins('resultado', ['vendeu']), /caju_res_vendeu/, 'vendeu sem serviço e valor');
    await assert.rejects(ins('resultado, servico, valor_centavos', ['vendeu', 'Site', 0]), /caju_res_valor/);
    await assert.rejects(ins('resultado', ['venda-agendada']), /caju_res_agendada/, 'venda agendada sem o dia');
    await assert.rejects(ins('resultado, motivo_cliente', ['nao-vendeu', 'inventado']), /caju_res_motivo_cl/);
    await assert.rejects(ins('resultado, forma', ['nao-vendeu', 'cripto']), /caju_res_forma/);
    await assert.rejects(ins('resultado, motivo', ['nao-vendeu', 'x'.repeat(501)]), /caju_res_motivo/);
    await ins('resultado, servico, valor_centavos, forma, parcelas', ['vendeu', 'Site', 150000, 'pix', 1]);
    await assert.rejects(ins('resultado', ['nao-vendeu']), /duplicate key|unique/, 'um resultado por reunião');
  });

  test('regras do follow-up: estado e motivo conhecidos, número válido, "encerrado" sempre com motivo, um ativo por número', async () => {
    const ins = (n, estado, motivo, numero = '5511988887777') => comoApp(() => sql(`insert into public.caju_followups (chave, numero, responsavel_email, estado, motivo_fim) values ($1, $1, 'a@exemplo.com', $2, $3)`, numero, estado, motivo));
    await assert.rejects(ins(1, 'voando', null), /caju_fu_estado/);
    await assert.rejects(ins(1, 'encerrado', 'inventado'), /caju_fu_motivo/);
    await assert.rejects(ins(1, 'encerrado', null), /caju_fu_fim/);
    await assert.rejects(ins(1, 'pendente', 'recusou'), /caju_fu_fim/);
    await assert.rejects(ins(1, 'pendente', null, '123'), /caju_fu_numero/);
    await ins(1, 'pendente', null);
    await assert.rejects(ins(1, 'aguardando', null), /duplicate key|unique/, 'só um ativo por número');
    await ins(1, 'encerrado', 'sem-resposta');
  });

  test('o app lê, inclui e atualiza, mas NUNCA apaga (o "pare" do cliente não se perde); só o app tem acesso (RLS)', async () => {
    await comoApp(async () => {
      await assert.rejects(sql(`delete from public.caju_followups`), /permission denied/);
      await assert.rejects(sql(`delete from public.caju_reuniao_resultados`), /permission denied/);
    });
    for (const tabela of ['caju_reuniao_resultados', 'caju_followups']) {
      assert.equal((await sql(`select relrowsecurity from pg_class where relname = $1`, tabela)).rows[0].relrowsecurity, true);
      for (const papel of ['anon', 'authenticated']) {
        assert.equal((await sql(`select has_table_privilege($1, $2, 'select') as p`, papel, `public.${tabela}`)).rows[0].p, false, `${papel} não lê ${tabela}`);
      }
    }
  });

  test('apagar a reunião apaga o resultado (cascade); o follow-up só perde o vínculo (continua valendo o bloqueio)', async () => {
    const id = await reuniao();
    await sql(`insert into public.caju_reuniao_resultados (agendamento_id, resultado, registrado_por) values ($1, 'nao-vendeu', 'a@exemplo.com')`, id);
    await sql(`insert into public.caju_followups (chave, numero, agendamento_id, responsavel_email, estado, motivo_fim) values ('5511900001111', '5511900001111', $1, 'a@exemplo.com', 'encerrado', 'pediu-parar')`, id);
    await sql(`delete from public.caju_agendamentos where id = $1`, id);
    assert.equal((await sql(`select count(*)::int as n from public.caju_reuniao_resultados where agendamento_id = $1`, id)).rows[0].n, 0);
    const f = (await sql(`select agendamento_id, motivo_fim from public.caju_followups where chave = '5511900001111'`)).rows[0];
    assert.deepEqual([f.agendamento_id, f.motivo_fim], [null, 'pediu-parar']);
  });
});
