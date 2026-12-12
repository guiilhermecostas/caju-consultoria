// Lembretes de reunião (3 h, 1 h e 20 min antes, por e-mail e WhatsApp): janelas, nunca duplicar, nunca atrasar, nunca para cancelada.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { LEMBRETES, lembreteDevido, quandoFalta } from '../shared/lembretes.js';
import { ErroHttp } from '../server/lib/erros.js';
import { criarMailerMemoria } from '../server/mailer/mailers.js';
import { criarRepoMemoria } from '../server/repo/memoria.js';
import { criarRepoPostgres } from '../server/repo/postgres.js';
import { criarServicoLembretes } from '../server/services/lembretes.js';
import { cliente, entrarComo, reserva, subir } from './ajuda.js';

const MIN = 60_000;
const INICIO = new Date('2026-12-11T17:30:00Z'); // 14:30 em São Paulo
const mudo = { info() {}, warn() {}, error() {} };
const config = { siteUrl: 'https://caju.exemplo' };

describe('janelas dos lembretes', () => {
  test('3 h, 1 h e 20 min: dentro da janela devolve o lembrete; fora, nada (nunca atrasado)', () => {
    assert.deepEqual(LEMBRETES.map((l) => l.id), ['3h', '1h', '20min']);
    for (const [min, esperado] of [[200, null], [181, null], [180, '3h'], [170, '3h'], [166, '3h'], [165, null], [120, null], [61, null], [60, '1h'], [50, '1h'], [45, null], [30, null], [21, null], [20, '20min'], [15, '20min'], [10.5, '20min'], [10, null], [3, null], [0, null], [-5, null], [NaN, null]]) {
      assert.equal(lembreteDevido(min)?.id ?? null, esperado, `${min} min`);
    }
  });

  test('texto do "quanto falta": o de 20 min usa o tempo real', () => {
    assert.equal(quandoFalta('3h', 175), 'cerca de 3 horas');
    assert.equal(quandoFalta('1h', 59), 'cerca de 1 hora');
    assert.equal(quandoFalta('20min', 19.2), '20 minutos');
    assert.equal(quandoFalta('20min', 14.1), '15 minutos');
    assert.equal(quandoFalta('20min', 0.2), '1 minuto');
  });
});

function montar({ whatsappFalso, mailerFalso } = {}) {
  const relogio = { t: new Date(+INICIO - 5 * 60 * MIN) };
  const hora = () => new Date(relogio.t);
  const repo = criarRepoMemoria({ relogio: hora });
  const mailer = mailerFalso ?? criarMailerMemoria();
  const zap = whatsappFalso ?? criarZapFalso();
  const servico = criarServicoLembretes({ repo, mailer, whatsapp: zap, config, relogio: hora, log: mudo });
  const aTresHoras = (min) => (relogio.t = new Date(+INICIO - min * MIN));
  return { relogio, repo, mailer, zap, servico, faltam: aTresHoras };
}

function criarZapFalso() {
  const z = {
    conectado: true,
    enviados: [],
    falhas: [], // códigos de erro a lançar nas próximas chamadas
    estado: () => ({ estado: z.conectado ? 'conectado' : 'desconectado' }),
    async iniciarConversa(numero, texto) {
      const falha = z.falhas.shift();
      if (falha) throw new ErroHttp(422, falha, 'falha simulada');
      z.enviados.push({ numero, texto });
      return { chatId: `${numero}-s` };
    },
  };
  return z;
}

const agendar = (repo, extra = {}) =>
  repo.criarAgendamento({ inicio: INICIO.toISOString(), fim: new Date(+INICIO + 30 * MIN).toISOString(), nome: 'Lúcia Ferreira', empresa: 'Studio Lúcia', instagram: 'studiolucia', equipe: '2-5', faturamento: '10k-30k', dor: 'Perco tempo respondendo no WhatsApp.', email: 'lucia@exemplo.com', whatsapp: '5511988887777', interesse: null, sala: 'S'.repeat(43), ...extra });

describe('serviço de lembretes', () => {
  test('manda cada lembrete uma vez só, por e-mail e WhatsApp, no horário certo', async () => {
    const t = montar();
    await agendar(t.repo);
    t.faltam(200);
    assert.equal(await t.servico.tique(), 0, 'cedo demais: nada');

    t.faltam(179);
    assert.equal(await t.servico.tique(), 2);
    assert.equal(t.mailer.enviados.length, 1);
    assert.equal(t.zap.enviados.length, 1);
    assert.match(t.mailer.enviados[0].assunto, /cerca de 3 horas/);
    assert.match(t.mailer.enviados[0].assunto, /14:30/);
    assert.equal(t.mailer.enviados[0].para, 'lucia@exemplo.com');
    assert.ok(t.mailer.enviados[0].html.includes(`https://caju.exemplo/reuniao/${'S'.repeat(43)}`), 'o e-mail leva o link da sala');
    assert.match(t.zap.enviados[0].texto, /^Olá, Lúcia! /);
    assert.match(t.zap.enviados[0].texto, /cerca de 3 horas/);
    assert.match(t.zap.enviados[0].texto, /hoje às 14:30/);
    assert.ok(t.zap.enviados[0].texto.includes(`https://caju.exemplo/reuniao/${'S'.repeat(43)}`));
    assert.equal(t.zap.enviados[0].numero, '5511988887777');
    assert.doesNotMatch(t.mailer.enviados[0].html + t.mailer.enviados[0].texto, /\.ics|Google/i);

    t.faltam(178);
    assert.equal(await t.servico.tique(), 0, 'o mesmo lembrete não sai de novo');
    t.faltam(120);
    assert.equal(await t.servico.tique(), 0, 'entre as janelas: nada');

    t.faltam(59);
    assert.equal(await t.servico.tique(), 2);
    assert.match(t.mailer.enviados[1].assunto, /cerca de 1 hora/);
    t.faltam(19);
    assert.equal(await t.servico.tique(), 2);
    assert.match(t.mailer.enviados[2].assunto, /19 minutos/);
    assert.match(t.zap.enviados[2].texto, /19 minutos/);

    t.faltam(5);
    assert.equal(await t.servico.tique(), 0);
    assert.equal(t.mailer.enviados.length, 3);
    assert.equal(t.zap.enviados.length, 3);
  });

  test('nunca manda atrasado: servidor parado durante a janela não gera "faltam 3 horas" a 40 minutos', async () => {
    const t = montar();
    await agendar(t.repo);
    for (const min of [100, 40, 8, 2]) {
      t.faltam(min);
      assert.equal(await t.servico.tique(), 0, `${min} min`);
    }
    assert.equal(t.mailer.enviados.length + t.zap.enviados.length, 0);
  });

  test('reunião cancelada não recebe lembrete; as passadas também não', async () => {
    const t = montar();
    const ag = await agendar(t.repo);
    await t.repo.cancelarAgendamento(ag.id, t.relogio.t);
    t.faltam(175);
    assert.equal(await t.servico.tique(), 0);
    const t2 = montar();
    await agendar(t2.repo);
    t2.faltam(-30);
    assert.equal(await t2.servico.tique(), 0);
  });

  test('sem WhatsApp no cadastro: só e-mail', async () => {
    const t = montar();
    await agendar(t.repo, { whatsapp: null });
    t.faltam(170);
    assert.equal(await t.servico.tique(), 1);
    assert.equal(t.zap.enviados.length, 0);
  });

  test('WhatsApp desconectado: o e-mail sai, o WhatsApp espera a conexão e sai ainda dentro da janela, sem repetir o e-mail', async () => {
    const t = montar();
    await agendar(t.repo);
    t.zap.conectado = false;
    t.faltam(175);
    assert.equal(await t.servico.tique(), 1);
    assert.equal(t.zap.enviados.length, 0);
    t.faltam(172);
    t.zap.conectado = true;
    assert.equal(await t.servico.tique(), 1, 'agora o WhatsApp');
    assert.equal(t.zap.enviados.length, 1);
    assert.equal(t.mailer.enviados.length, 1, 'o e-mail não se repete');
    t.faltam(168);
    assert.equal(await t.servico.tique(), 0);
  });

  test('falha passageira: tenta de novo depois de 1 minuto (até 5 vezes); número sem WhatsApp não se repete', async () => {
    const t = montar();
    await agendar(t.repo);
    t.zap.falhas.push('ENVIO_FALHOU');
    t.faltam(179);
    assert.equal(await t.servico.tique(), 1, 'e-mail saiu, WhatsApp falhou');
    t.faltam(178.5);
    assert.equal(await t.servico.tique(), 0, 'espera 1 minuto antes de tentar de novo');
    t.faltam(177.9);
    assert.equal(await t.servico.tique(), 1, 'segunda tentativa deu certo');
    assert.equal(t.zap.enviados.length, 1);
    t.faltam(170);
    assert.equal(await t.servico.tique(), 0);

    const u = montar();
    await agendar(u.repo);
    u.zap.falhas.push('SEM_WHATSAPP');
    u.faltam(179);
    await u.servico.tique();
    u.faltam(175);
    assert.equal(await u.servico.tique(), 0, 'sem WhatsApp: marcado como ignorado, nunca insiste');
    assert.equal(u.zap.enviados.length, 0);

    const v = montar();
    await agendar(v.repo);
    v.zap.falhas.push(...Array(10).fill('ENVIO_FALHOU'));
    let tentativas = 0;
    for (let m = 179; m > 166; m -= 1.1) {
      v.faltam(m);
      await v.servico.tique();
      tentativas = 10 - v.zap.falhas.length;
    }
    assert.equal(tentativas, 5, 'no máximo 5 tentativas por aviso');
  });

  test('falha no e-mail: tenta de novo e não derruba o WhatsApp', async () => {
    let falhar = 1;
    const enviados = [];
    const mailerFalso = { nome: 'falso', async enviar(m) { if (falhar-- > 0) throw new Error('resend:500'); enviados.push(m); } };
    const t = montar({ mailerFalso });
    await agendar(t.repo);
    t.faltam(179);
    assert.equal(await t.servico.tique(), 1, 'WhatsApp saiu mesmo com o e-mail falhando');
    t.faltam(177.5);
    assert.equal(await t.servico.tique(), 1, 'e-mail na segunda tentativa');
    assert.equal(enviados.length, 1);
    assert.equal(t.zap.enviados.length, 1);
  });

  test('dois processos ao mesmo tempo (mesmo banco) não duplicam o aviso', async () => {
    const t = montar();
    await agendar(t.repo);
    const outro = criarServicoLembretes({ repo: t.repo, mailer: t.mailer, whatsapp: t.zap, config, relogio: () => new Date(t.relogio.t), log: mudo });
    t.faltam(175);
    const [a, b] = await Promise.all([t.servico.tique(), outro.tique()]);
    assert.equal(a + b, 2, 'um e-mail + um WhatsApp no total');
    assert.equal(t.mailer.enviados.length, 1);
    assert.equal(t.zap.enviados.length, 1);
  });

  test('nome do cliente com HTML sai escapado no e-mail e como texto no WhatsApp', async () => {
    const t = montar();
    await agendar(t.repo, { nome: '<img src=x onerror=alert(1)> Silva' });
    t.faltam(175);
    await t.servico.tique();
    assert.doesNotMatch(t.mailer.enviados[0].html, /<img src=x/);
    assert.match(t.mailer.enviados[0].html, /&lt;img/);
  });
});

/* ───────── o que o banco guarda: mesma bateria na memória e no Postgres real ───────── */
const sql = (f) => readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), 'utf8');
const migracoes = () => readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter((f) => f.endsWith('.sql')).sort();

function suite(nome, criar) {
  describe(`repositório ${nome}: lembretes`, () => {
    let repo;
    let fechar;
    let ag;
    before(async () => {
      ({ repo, fechar } = await criar());
      ag = await agendar(repo, { sala: 'R'.repeat(43) });
    });
    after(() => fechar?.());
    const chave = (canal = 'email', tipo = '3h') => ({ agendamentoId: ag.id, tipo, canal, agora: '2026-12-11T14:40:00Z' });

    test('reservar: o primeiro leva; repetir não; falhou volta a poder até o teto; enviado nunca volta', async () => {
      assert.equal(await repo.reservarLembrete(chave()), true);
      assert.equal(await repo.reservarLembrete(chave()), false, 'em andamento: ninguém mais envia');
      await repo.concluirLembrete({ ...chave(), estado: 'falhou' });
      assert.equal(await repo.reservarLembrete(chave()), true, 'falhou: segunda tentativa');
      await repo.concluirLembrete({ ...chave(), estado: 'enviado' });
      assert.equal(await repo.reservarLembrete(chave()), false, 'enviado: nunca de novo');
      assert.equal(await repo.reservarLembrete(chave('whatsapp')), true, 'outro canal é independente');
      assert.equal(await repo.reservarLembrete(chave('email', '1h')), true, 'outro lembrete é independente');
    });

    test('teto de tentativas e "ignorado" não voltam', async () => {
      const c = chave('whatsapp', '20min');
      let reservas = 0;
      for (let i = 0; i < 9; i++) {
        if (await repo.reservarLembrete(c)) {
          reservas += 1;
          await repo.concluirLembrete({ ...c, estado: 'falhou' });
        }
      }
      assert.equal(reservas, 5);
      const d = chave('email', '20min');
      assert.equal(await repo.reservarLembrete(d), true);
      await repo.concluirLembrete({ ...d, estado: 'ignorado' });
      assert.equal(await repo.reservarLembrete(d), false);
    });

    test('reunião que não existe não reserva; listar devolve só as pedidas', async () => {
      assert.equal(await repo.reservarLembrete({ ...chave(), agendamentoId: '00000000-0000-4000-8000-000000000000' }), false);
      const lista = await repo.listarLembretes([ag.id]);
      assert.equal(lista.length, 5);
      assert.deepEqual(Object.keys(lista[0]).sort(), ['agendamento_id', 'atualizado_em', 'canal', 'estado', 'tentativas', 'tipo']);
      assert.deepEqual(await repo.listarLembretes([]), []);
      assert.deepEqual(await repo.listarLembretes(['00000000-0000-4000-8000-000000000000']), []);
    });
  });
}

suite('em memória', async () => ({ repo: criarRepoMemoria() }));
suite('Postgres (migrações aplicadas)', async () => {
  const db = new PGlite();
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
  for (const arquivo of migracoes()) await db.exec(sql(arquivo));
  await db.exec(sql('0009_lembretes.sql')); // idempotente
  await db.exec('set role caju_app');
  return { repo: criarRepoPostgres(db), fechar: () => db.close() };
});

describe('migração 0009 no Postgres', () => {
  let db;
  before(async () => {
    db = new PGlite();
    await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
    for (const arquivo of migracoes()) await db.exec(sql(arquivo));
  });
  after(() => db.close());
  const codigo = (p) => p.then(() => null, (e) => e.code);

  test('o usuário limitado lê, grava e atualiza, mas não apaga nem altera a estrutura; constraints barram lixo', async () => {
    const r = await db.query(`insert into caju_agendamentos (inicio, fim, nome, empresa, instagram, equipe, faturamento, dor, email, whatsapp, sala) values ('2026-12-11T17:30:00Z', '2026-12-11T18:00:00Z', 'Fulano', 'Empresa', 'N/A', '1', '10k-30k', 'Perco tempo no WhatsApp.', 'f@x.com', '5511999999999', '${'x'.repeat(40)}') returning id`);
    const id = r.rows[0].id;
    await db.exec('set role caju_app');
    const ins = (tipo, canal, estado = 'enviado') => db.query(`insert into caju_lembretes (agendamento_id, tipo, canal, estado) values ($1, $2, $3, $4)`, [id, tipo, canal, estado]);
    assert.equal(await codigo(ins('3h', 'email')), null);
    assert.equal(await codigo(ins('3h', 'email')), '23505', 'chave única: o mesmo aviso não existe duas vezes');
    assert.equal(await codigo(ins('2h', 'email')), '23514');
    assert.equal(await codigo(ins('1h', 'sms')), '23514');
    assert.equal(await codigo(ins('1h', 'email', 'talvez')), '23514');
    assert.equal(await codigo(db.query(`update caju_lembretes set estado = 'falhou'`)), null);
    assert.equal(await codigo(db.query('delete from caju_lembretes')), null, 'desde a migração 0016 o app apaga lembretes (é como a remarcação os reinicia)');
    assert.equal(await codigo(db.query('alter table caju_lembretes add column x int')), '42501');
    assert.equal(await codigo(ins('1h', 'email')), null);
    await db.exec('reset role');
    await db.exec('delete from caju_agendamentos'); // apagar a reunião leva os lembretes junto
    assert.equal((await db.query('select count(*)::int as n from caju_lembretes')).rows[0].n, 0);
  });
});

/* ───────── de ponta a ponta: reservar pela API pública, o relógio anda, o painel mostra o que foi avisado ───────── */
describe('lembretes pela API real', () => {
  let s;
  before(async () => (s = await subir()));
  after(() => s.fechar());

  test('reserva → 3 h antes sai o e-mail (WhatsApp desconectado espera) → o painel mostra a situação', async () => {
    const r = await cliente(s.url).post('/api/agendamentos', reserva({ data: '2026-12-11', hora: '14:30', email: 'lucia@exemplo.com' }));
    assert.equal(r.status, 201);
    const antes = s.mailer.enviados.length;
    const { lembretes } = s.servicos;
    s.relogio.t = new Date('2026-12-11T14:40:00Z'); // 11:40 em SP = 2 h 50 min antes das 14:30
    assert.equal(await lembretes.tique(), 1, 'só o e-mail (WhatsApp do app de teste não está conectado)');
    const lembrete = s.mailer.enviados[antes];
    assert.equal(lembrete.para, 'lucia@exemplo.com');
    assert.match(lembrete.assunto, /Lembrete: sua conversa com a Caju começa em cerca de 3 horas \(14:30\)/);
    assert.equal(await lembretes.tique(), 0);

    const dono = await entrarComo(s);
    const lista = (await dono.get('/api/admin/agendamentos?filtro=proximos')).json.agendamentos;
    assert.deepEqual(lista[0].lembretes, [{ tipo: '3h', canal: 'email', estado: 'enviado' }]);

    // cancelar: nada mais sai
    await dono.post(`/api/admin/agendamentos/${lista[0].id}/cancelar`, {});
    const depois = s.mailer.enviados.length;
    s.relogio.t = new Date('2026-12-11T16:35:00Z'); // 55 min antes (janela da 1 h)
    assert.equal(await lembretes.tique(), 0);
    assert.equal(s.mailer.enviados.length, depois);
  });
});
