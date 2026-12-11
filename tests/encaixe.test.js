// Encaixe: a equipe inclui reunião pelo painel, inclusive para HOJE. HTTP real, sessão real, relógio controlado
// (quinta 10/12/2026, 12:00 em São Paulo) e, no fim, o Postgres de verdade (PGlite com todas as migrações).
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { ConflitoHorario } from '../server/lib/erros.js';
import { criarRepoPostgres } from '../server/repo/postgres.js';
import { diasDoEncaixe, horariosDoEncaixe } from '../server/lib/tempo.js';
import { cliente, entrarComo, subir } from './ajuda.js';

const encaixe = (extra = {}) => ({ nome: 'Carlos Pereira', email: 'carlos@cliente.com', whatsapp: '(11) 98888-7777', data: '2026-12-10', hora: '14:00', ...extra });

describe('tempo do encaixe', () => {
  test('horários de 30 em 30 min, das 08:00 às 20:30; dias de hoje até +30', () => {
    const h = horariosDoEncaixe();
    assert.equal(h[0], '08:00');
    assert.equal(h.at(-1), '20:30');
    assert.equal(h.length, 26);
    const dias = diasDoEncaixe(new Date('2026-12-10T15:00:00Z'));
    assert.equal(dias[0], '2026-12-10', 'hoje entra');
    assert.equal(dias.at(-1), '2027-01-09');
    assert.equal(dias.length, 31);
  });
  test('a virada do dia usa o relógio de São Paulo (01:00 UTC ainda é "ontem" aqui)', () => {
    assert.equal(diasDoEncaixe(new Date('2026-12-11T01:00:00Z'))[0], '2026-12-10');
  });
});

describe('encaixe pelo painel (API)', () => {
  let s;
  let c;
  before(async () => {
    s = await subir();
    c = await entrarComo(s);
  });
  after(() => s.fechar());

  test('sem login: 401; membro sem a área Reuniões: 403', async () => {
    assert.equal((await cliente(s.url).post('/api/admin/encaixes', encaixe())).status, 401);
    assert.equal((await cliente(s.url).get('/api/admin/encaixes/horarios?data=2026-12-10')).status, 401);
    await c.post('/api/admin/equipe', { email: 'ana@exemplo.com', nome: 'Ana Souza', papel: 'membro', funcao: 'sdr', permissoes: ['crm'] });
    const ana = await entrarComo(s, 'ana@exemplo.com');
    assert.equal((await ana.post('/api/admin/encaixes', encaixe())).status, 403);
    assert.equal((await ana.get('/api/admin/encaixes/horarios?data=2026-12-10')).status, 403);
  });

  test('horários de hoje: o que já começou vira "passou" (relógio do servidor), o resto fica livre', async () => {
    const r = await c.get('/api/admin/encaixes/horarios?data=2026-12-10');
    assert.equal(r.status, 200);
    assert.equal(r.json.hoje, '2026-12-10');
    const por = Object.fromEntries(r.json.horarios.map((h) => [h.hora, h.estado]));
    assert.equal(por['08:00'], 'passou');
    assert.equal(por['12:00'], 'passou', 'começou exatamente agora: já passou');
    assert.equal(por['12:30'], 'livre');
    assert.equal(por['20:30'], 'livre');
  });

  test('encaixa para HOJE: 201, origem "encaixe", link da sala, e-mail ao cliente (sem aviso ao admin)', async () => {
    s.mailer.enviados.length = 0;
    const r = await c.post('/api/admin/encaixes', encaixe({ observacao: 'Retorno da proposta do site' }));
    assert.equal(r.status, 201);
    assert.equal(r.json.agendamento.origem, 'encaixe');
    assert.equal(r.json.agendamento.status, 'confirmado');
    assert.equal(r.json.agendamento.whatsapp, '5511988887777');
    assert.equal(r.json.agendamento.empresa, 'Não informada');
    assert.equal(r.json.agendamento.equipe, null);
    assert.equal(new Date(r.json.agendamento.inicio).toISOString(), '2026-12-10T17:00:00.000Z', '14:00 em São Paulo');
    assert.match(r.json.link, /\/reuniao\/[\w-]{43}$/);
    assert.equal(r.json.emailEnviado, true);
    const [email] = s.mailer.enviados;
    assert.equal(s.mailer.enviados.length, 1, 'só o cliente recebe; quem encaixou já sabe');
    assert.equal(email.para, 'carlos@cliente.com');
    assert.match(email.assunto, /Conversa confirmada/);
    assert.ok(email.texto.includes(r.json.link));
    assert.ok(email.texto.includes('Retorno da proposta do site'), 'a observação vai como "Combinado"');
    assert.ok(!/Equipe:|Faturamento|Instagram:|undefined|null/.test(email.texto), 'sem campos do questionário nem lixo');
    assert.ok(!/undefined|null/.test(email.html));
  });

  test('aparece na lista de reuniões e a sala é a mesma do link', async () => {
    const lista = (await c.get('/api/admin/agendamentos?filtro=proximos')).json.agendamentos;
    const a = lista.find((x) => x.origem === 'encaixe');
    assert.equal(a.nome, 'Carlos Pereira');
    assert.equal(a.email_enviado, true);
    const info = await cliente(s.url).get(`/api/reuniao/${a.sala}`);
    assert.equal(info.status, 200, 'a página da sala reconhece o encaixe');
  });

  test('o horário fica ocupado: 409 para o mesmo horário e "ocupado" no quadro', async () => {
    const r = await c.post('/api/admin/encaixes', encaixe({ nome: 'Outra Pessoa', email: 'outra@cliente.com' }));
    assert.equal(r.status, 409);
    assert.equal(r.json.codigo, 'HORARIO_INDISPONIVEL');
    const q = (await c.get('/api/admin/encaixes/horarios?data=2026-12-10')).json.horarios.find((h) => h.hora === '14:00');
    assert.equal(q.estado, 'ocupado');
  });

  test('horário que já começou, fora da janela, dia fora do prazo ou formato torto → 422', async () => {
    const quase = async (extra, campo) => {
      const r = await c.post('/api/admin/encaixes', encaixe({ email: `t${Math.random()}@x.com`, ...extra }));
      assert.equal(r.status, 422, JSON.stringify(extra));
      if (campo) assert.ok(r.json.campos?.[campo], `erro no campo ${campo}: ${JSON.stringify(r.json)}`);
      return r;
    };
    assert.equal((await quase({ hora: '11:30' }, 'hora')).json.codigo, 'HORARIO_PASSOU');
    await quase({ hora: '12:00' }, 'hora');
    await quase({ hora: '07:30' }, 'hora');
    await quase({ hora: '21:00' }, 'hora');
    await quase({ hora: '14:15' }, 'hora');
    await quase({ data: '2026-12-09' }, 'data');
    await quase({ data: '2027-01-10' }, 'data');
    await quase({ data: '2026-02-31' }, 'data');
    await quase({ data: 'amanhã' }, 'data');
    await quase({ whatsapp: '123' }, 'whatsapp');
    await quase({ email: 'sem-arroba' }, 'email');
    await quase({ nome: '' }, 'nome');
    await quase({ observacao: 'curta' }, 'observacao');
    await quase({ origem: 'site' });
    await quase({ equipe: '1' });
  });

  test('vale de hoje até 30 dias, em qualquer horário da janela; sem o limite de 2 por e-mail do site', async () => {
    for (const [data, hora] of [['2026-12-10', '20:30'], ['2026-12-11', '08:00'], ['2027-01-09', '12:00'], ['2026-12-12', '18:00']]) {
      const r = await c.post('/api/admin/encaixes', encaixe({ data, hora, email: 'mesmo@cliente.com' }));
      assert.equal(r.status, 201, `${data} ${hora}`);
    }
  });

  test('encaixe amanhã bloqueia o horário no formulário público; cancelar devolve o horário', async () => {
    const r = await c.post('/api/admin/encaixes', encaixe({ data: '2026-12-14', hora: '10:00' }));
    assert.equal(r.status, 201);
    const livre = async () => (await cliente(s.url).get('/api/agenda')).json.dias.find((d) => d.data === '2026-12-14').horarios.find((h) => h.hora === '10:00').livre;
    assert.equal(await livre(), false);
    assert.equal((await c.post(`/api/admin/agendamentos/${r.json.agendamento.id}/cancelar`)).status, 200);
    assert.equal(await livre(), true);
    assert.equal((await c.post('/api/admin/encaixes', encaixe({ data: '2026-12-14', hora: '10:00', email: 'novo@cliente.com' }))).status, 201, 'o horário cancelado volta a servir');
  });

  test('dia inválido na consulta de horários → 422; parâmetro extra → 422', async () => {
    assert.equal((await c.get('/api/admin/encaixes/horarios?data=2026-12-09')).status, 422);
    assert.equal((await c.get('/api/admin/encaixes/horarios')).status, 422);
    assert.equal((await c.get('/api/admin/encaixes/horarios?data=2026-12-10&x=1')).status, 422);
  });

  test('exige JSON e Origin conferida (anti-CSRF), como as demais rotas de escrita', async () => {
    const r = await fetch(`${s.url}/api/admin/encaixes`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(encaixe()) });
    assert.ok([400, 401, 403, 415].includes(r.status), String(r.status));
  });
});

describe('encaixe: falha de e-mail não desfaz a reunião', () => {
  test('reunião fica salva, email_enviado=false e a resposta avisa', async () => {
    const s = await subir({ mailerExtra: (m) => ({ ...m, enviar: async (msg) => { if (!/Código de acesso/.test(msg.assunto)) throw new Error('provedor fora do ar'); return m.enviar(msg); } }) });
    try {
      const c = await entrarComo(s);
      const r = await c.post('/api/admin/encaixes', encaixe());
      assert.equal(r.status, 201);
      assert.equal(r.json.emailEnviado, false);
      const [a] = (await c.get('/api/admin/agendamentos?filtro=proximos')).json.agendamentos;
      assert.equal(a.email_enviado, false);
    } finally {
      await s.fechar();
    }
  });
});

describe('encaixe no Postgres real (todas as migrações, como o usuário limitado caju_app)', () => {
  let db;
  let repo;
  before(async () => {
    db = new PGlite();
    await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
    const pasta = new URL('../supabase/migrations/', import.meta.url);
    for (const f of readdirSync(pasta).filter((x) => x.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, pasta), 'utf8'));
    await db.exec(readFileSync(new URL('0013_encaixe.sql', pasta), 'utf8')); // idempotente
    await db.exec('set role caju_app');
    repo = criarRepoPostgres(db);
  });
  after(() => db.close());
  const base = (min, extra = {}) => {
    const inicio = new Date(Date.UTC(2030, 0, 15, 12, 0) + min * 60_000);
    return { inicio: inicio.toISOString(), fim: new Date(+inicio + 30 * 60_000).toISOString(), nome: 'Carlos Pereira', empresa: 'Não informada', email: 'c@x.com', whatsapp: '5511988887777', sala: randomBytes(32).toString('base64url'), ...extra };
  };

  test('encaixe grava sem questionário e volta com origem "encaixe"', async () => {
    const a = await repo.criarAgendamento(base(0, { origem: 'encaixe', instagram: null, equipe: null, faturamento: null, dor: null }));
    assert.equal(a.origem, 'encaixe');
    assert.equal(a.equipe, null);
    assert.equal(a.dor, null);
  });
  test('reserva do SITE continua exigindo o questionário completo (o banco recusa sem ele)', async () => {
    await assert.rejects(repo.criarAgendamento(base(60, { instagram: 'N/A', equipe: '1', faturamento: '0-5k', dor: null })), (e) => /23514/.test(e.message));
    const ok = await repo.criarAgendamento(base(60, { instagram: 'N/A', equipe: '1', faturamento: '0-5k', dor: 'Preciso organizar o atendimento' }));
    assert.equal(ok.origem, 'site', 'sem informar, a origem é "site"');
  });
  test('origem fora da lista é recusada; valores ruins continuam recusados quando existem', async () => {
    await assert.rejects(repo.criarAgendamento(base(120, { origem: 'hacker', instagram: 'N/A', equipe: '1', faturamento: '0-5k', dor: 'Preciso organizar o atendimento' })), (e) => /23514/.test(e.message));
    await assert.rejects(repo.criarAgendamento(base(180, { origem: 'encaixe', equipe: 'enorme' })), (e) => /23514/.test(e.message));
  });
  test('o mesmo horário continua único entre encaixe e site', async () => {
    await assert.rejects(repo.criarAgendamento(base(0, { origem: 'encaixe', email: 'outro@x.com' })), ConflitoHorario);
  });
});
