// Remarcar pelo WhatsApp: repositório (memória e Postgres como caju_app), regra da agenda e o atendimento de ponta a ponta com um
// WhatsApp FALSO (nenhum teste toca em rede nem em número real). Relógio: quinta 10/12/2026, 12:00 em São Paulo.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { ConflitoHorario } from '../server/lib/erros.js';
import { criarRepoMemoria } from '../server/repo/memoria.js';
import { criarRepoPostgres } from '../server/repo/postgres.js';
import { horaFalada, diaFalado, primeiroNomeSeguro } from '../server/services/atendimento-remarcar.js';
import { cliente, entrarComo, reserva, subir } from './ajuda.js';

const ZAP = '5511988887777';
const JID = `${ZAP}@s.whatsapp.net`;
const CHAT = `${ZAP}-s`;

/* ───────── repositório: mesma bateria na memória e no Postgres real ───────── */
function suiteRepo(nome, criar) {
  describe(`repositório: remarcar reunião (${nome})`, () => {
    let ctx;
    let repo;
    before(async () => {
      ctx = await criar();
      repo = ctx.repo;
    });
    after(() => ctx.fechar?.());
    const base = (min, extra = {}) => {
      const inicio = new Date(Date.UTC(2030, 0, 15, 12, 0) + min * 60_000);
      return { inicio: inicio.toISOString(), fim: new Date(+inicio + 30 * 60_000).toISOString(), nome: 'Carlos Pereira', empresa: 'Não informada', email: 'c@x.com', whatsapp: ZAP, sala: randomBytes(32).toString('base64url'), origem: 'encaixe', ...extra };
    };
    const novoHorario = (min) => {
      const inicio = new Date(Date.UTC(2030, 0, 15, 12, 0) + min * 60_000);
      return { inicio: inicio.toISOString(), fim: new Date(+inicio + 30 * 60_000).toISOString() };
    };

    test('muda o horário, mantém sala/nome e zera os lembretes daquela reunião (só dela)', async () => {
      const a = await repo.criarAgendamento(base(0));
      const b = await repo.criarAgendamento(base(600, { email: 'b@x.com' }));
      for (const x of [a, b]) await repo.reservarLembrete({ agendamentoId: x.id, tipo: '3h', canal: 'email', agora: new Date('2030-01-15T09:00:00Z') });
      const depois = await repo.remarcarAgendamento(a.id, novoHorario(120));
      assert.equal(depois.inicio, novoHorario(120).inicio);
      assert.equal(depois.fim, novoHorario(120).fim);
      assert.equal(depois.sala, a.sala, 'o link da sala não muda');
      assert.equal(depois.nome, 'Carlos Pereira');
      assert.equal(depois.status, 'confirmado');
      assert.deepEqual(await repo.listarLembretes([a.id]), [], 'lembretes da reunião remarcada recomeçam');
      assert.equal((await repo.listarLembretes([b.id])).length, 1, 'os de outra reunião ficam');
      assert.equal(await repo.reservarLembrete({ agendamentoId: a.id, tipo: '3h', canal: 'email', agora: new Date('2030-01-15T09:00:00Z') }), true, 'pode avisar de novo para o horário novo');
      assert.equal((await repo.obterAgendamento(a.id)).inicio, novoHorario(120).inicio);
    });

    test('horário já ocupado: ConflitoHorario e NADA muda (nem os lembretes)', async () => {
      const a = await repo.criarAgendamento(base(1000, { email: 'a2@x.com' }));
      const b = await repo.criarAgendamento(base(1100, { email: 'b2@x.com' }));
      await repo.reservarLembrete({ agendamentoId: a.id, tipo: '1h', canal: 'email', agora: new Date('2030-01-15T09:00:00Z') });
      await assert.rejects(repo.remarcarAgendamento(a.id, novoHorario(1100)), ConflitoHorario);
      assert.equal((await repo.obterAgendamento(a.id)).inicio, base(1000).inicio);
      assert.equal((await repo.listarLembretes([a.id])).length, 1, 'a instrução inteira foi desfeita');
      assert.equal((await repo.obterAgendamento(b.id)).inicio, base(1100).inicio);
    });

    test('cancelada ou inexistente: null, sem tocar em nada; obterAgendamento devolve null para id desconhecido', async () => {
      const a = await repo.criarAgendamento(base(2000, { email: 'c2@x.com' }));
      await repo.cancelarAgendamento(a.id, new Date('2030-01-01T00:00:00Z'));
      assert.equal(await repo.remarcarAgendamento(a.id, novoHorario(2100)), null);
      assert.equal(await repo.remarcarAgendamento('00000000-0000-4000-8000-000000000000', novoHorario(2100)), null);
      assert.equal((await repo.obterAgendamento(a.id)).inicio, base(2000).inicio, 'cancelada continua onde estava');
      assert.equal(await repo.obterAgendamento('00000000-0000-4000-8000-000000000000'), null);
    });

    test('horário em minuto "quebrado" (09:15, 04:10) é aceito, mas segundos e duração errados não', async () => {
      const a = await repo.criarAgendamento(base(4000, { email: 'q@x.com' }));
      const quebrado = new Date(Date.UTC(2030, 0, 20, 12, 15));
      const r = await repo.remarcarAgendamento(a.id, { inicio: quebrado.toISOString(), fim: new Date(+quebrado + 30 * 60_000).toISOString() });
      assert.equal(r.inicio, quebrado.toISOString());
      const direto = new Date(Date.UTC(2030, 0, 21, 7, 10));
      const b = await repo.criarAgendamento({ ...base(4100, { email: 'q2@x.com' }), inicio: direto.toISOString(), fim: new Date(+direto + 30 * 60_000).toISOString() });
      assert.equal(b.inicio, direto.toISOString());
    });

    test('pode ocupar o horário que a própria reunião acabou de liberar', async () => {
      const a = await repo.criarAgendamento(base(3000, { email: 'd2@x.com' }));
      await repo.remarcarAgendamento(a.id, novoHorario(3030));
      const b = await repo.criarAgendamento(base(3000, { email: 'e2@x.com' }));
      assert.equal(b.inicio, base(3000).inicio);
    });
  });
}
suiteRepo('memória', async () => ({ repo: criarRepoMemoria() }));
suiteRepo('Postgres, como o usuário limitado caju_app', async () => {
  const db = new PGlite();
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
  const pasta = new URL('../supabase/migrations/', import.meta.url);
  for (const f of readdirSync(pasta).filter((x) => x.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, pasta), 'utf8'));
  await db.exec(readFileSync(new URL('0016_remarcar.sql', pasta), 'utf8')); // idempotente
  await db.exec('set role caju_app');
  return { repo: criarRepoPostgres(db), fechar: () => db.close() };
});

/* ───────── ajudantes do atendimento ───────── */
const esperar = async (cond, ms = 2000) => {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    if (await cond()) return;
    await new Promise((ok) => setTimeout(ok, 5));
  }
  throw new Error('tempo esgotado esperando a condição');
};

function whatsappFalso() {
  const socks = [];
  const estadoAuth = { registered: false };
  const deps = {
    abrirAuth: async () => ({ state: { creds: estadoAuth, keys: {} }, salvarCreds: async () => {}, apagarTudo: async () => {} }),
    criarSocket: async () => {
      const ouvintes = {};
      const sock = {
        ev: { on: (ev, fn) => (ouvintes[ev] ??= []).push(fn) },
        user: null,
        enviados: [],
        digitando: [],
        emitir: (ev, dado) => (ouvintes[ev] ?? []).forEach((f) => f(dado)),
        async sendMessage(jid, c) {
          sock.enviados.push({ jid, ...c });
          return { key: { id: `BOT${sock.enviados.length}` } };
        },
        async sendPresenceUpdate(tipo, jid) {
          sock.digitando.push({ tipo, jid });
        },
        async onWhatsApp(n) {
          return [{ jid: `${n}@s.whatsapp.net`, exists: true }];
        },
        async logout() {},
        end() {},
      };
      socks.push(sock);
      return sock;
    },
    gerarQr: async () => ({ tamanho: 3, linhas: ['101', '010', '101'] }),
    temSessaoGuardada: async () => estadoAuth.registered,
    apagarEmDisco: async () => {},
    agendar: () => 0,
    cancelar: () => {},
  };
  return { deps, atual: () => socks.at(-1), estadoAuth };
}

/** Sobe o app com WhatsApp falso CONECTADO e o atendimento com espera controlada pelo teste. `sorteio` fixa o sorteio (0 = 3 s; 0.9999 = 5 s). */
async function montar({ sorteio = 0, configExtra } = {}) {
  const f = whatsappFalso();
  const agendados = [];
  const s = await subir({ whatsappDeps: f.deps, configExtra, atendimentoDeps: { agendar: (fn, ms) => agendados.push({ fn, ms }), sortear: () => sorteio } });
  const dono = await entrarComo(s);
  await dono.post('/api/admin/suporte/conectar', {});
  await esperar(() => f.atual());
  f.estadoAuth.registered = true;
  f.atual().user = { id: '5511999990000:7@s.whatsapp.net', name: 'Caju Atendimento' };
  f.atual().emitir('connection.update', { connection: 'open' });
  await esperar(async () => (await dono.get('/api/admin/suporte/estado')).json.estado === 'conectado');
  const sock = f.atual();
  let n = 0;
  const api = {
    s,
    dono,
    sock,
    agendados,
    /** O cliente escreve (mensagem nova, agora). */
    escrever(texto, { id = `IN${++n}`, de = ZAP, atrasoMs = 0, extra = {} } = {}) {
      sock.emitir('messages.upsert', { type: 'notify', messages: [{ key: { id, remoteJid: `${de}@s.whatsapp.net`, fromMe: false }, pushName: 'Maria da Padaria', messageTimestamp: Math.floor((+s.relogio.t - atrasoMs) / 1000), message: { conversation: texto }, ...extra }] });
    },
    /** Deixa a espera passar e termina de atender. Devolve os tempos de espera usados. */
    async passarEspera() {
      const prontos = agendados.splice(0);
      for (const x of prontos) x.fn();
      await s.servicos.atendimento.aguardar();
      return prontos.map((x) => x.ms);
    },
    async conversar(texto, opcoes) {
      api.escrever(texto, opcoes);
      return api.passarEspera();
    },
    respostas: (jid = JID) => sock.enviados.filter((e) => e.jid === jid).map((e) => e.text),
    ultima: (jid = JID) => api.respostas(jid).at(-1),
    async reservar(extra = {}) {
      const r = await cliente(s.url).post('/api/agendamentos', reserva({ whatsapp: '(11) 98888-7777', ...extra }));
      assert.equal(r.status, 201, JSON.stringify(r.json));
      return (await dono.get('/api/admin/agendamentos?filtro=proximos')).json.agendamentos.find((a) => a.email === (extra.email ?? 'lucia@exemplo.com'));
    },
    agendamento: async (email = 'lucia@exemplo.com') => (await dono.get('/api/admin/agendamentos?filtro=proximos')).json.agendamentos.find((a) => a.email === email),
    fechar: () => s.fechar(),
  };
  return api;
}

describe('o banco aceita encaixe em qualquer minuto (regra antiga de grade :00/:30 saiu na 0016) e ainda recusa lixo', () => {
  let db;
  before(async () => {
    db = new PGlite();
    await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
    const pasta = new URL('../supabase/migrations/', import.meta.url);
    for (const f of readdirSync(pasta).filter((x) => x.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, pasta), 'utf8'));
    await db.exec('set role caju_app');
  });
  after(() => db.close());
  const ins = (inicio, fim, email) => db.query(`insert into caju_agendamentos (inicio, fim, nome, empresa, email, whatsapp, sala, origem) values ($1, $2, 'Carlos Pereira', 'Não informada', $3, '5511988887777', $4, 'encaixe')`, [inicio, fim, email, randomBytes(24).toString('base64url')]).then(() => null, (e) => e.code);
  test('09:15 e 04:10 entram; segundos quebrados e duração diferente de 30 min continuam recusados', async () => {
    assert.equal(await ins('2030-02-01T12:15:00Z', '2030-02-01T12:45:00Z', 'a@x.com'), null);
    assert.equal(await ins('2030-02-02T07:10:00Z', '2030-02-02T07:40:00Z', 'b@x.com'), null);
    assert.equal(await ins('2030-02-03T12:15:30Z', '2030-02-03T12:45:30Z', 'c@x.com'), '23514', 'segundos');
    assert.equal(await ins('2030-02-04T12:15:00Z', '2030-02-04T13:00:00Z', 'd@x.com'), '23514', 'duração');
    assert.equal(await ins('2030-02-01T12:15:00Z', '2030-02-01T12:45:00Z', 'e@x.com'), '23505', 'horário continua único');
  });
  test('a migração 0016 roda de novo sem erro (idempotente)', async () => {
    await db.exec('reset role');
    await db.exec(readFileSync(new URL('../supabase/migrations/0016_remarcar.sql', import.meta.url), 'utf8'));
    await db.exec('set role caju_app');
  });
});

describe('textos do atendimento (funções puras)', () => {
  test('hora e dia falados, nome só com letras', () => {
    assert.equal(horaFalada('15:00'), '15h');
    assert.equal(horaFalada('09:30'), '9h30');
    assert.equal(horaFalada('09:00'), '9h');
    assert.equal(diaFalado('2026-12-10', '2026-12-10'), 'hoje');
    assert.equal(diaFalado('2026-12-11', '2026-12-10'), 'amanhã');
    assert.equal(diaFalado('2026-12-14', '2026-12-10'), 'segunda-feira (14/12)');
    assert.equal(primeiroNomeSeguro('lúcia ferreira'), 'Lúcia');
    assert.equal(primeiroNomeSeguro("<b>Ana</b> Souza"), 'BAnab', 'só letras: os símbolos < > / somem');
    assert.equal(primeiroNomeSeguro('😀 ?? '), '');
    assert.equal(primeiroNomeSeguro("D'Ávila Neto"), "D'Ávila");
  });
});

/* ───────── regra da agenda ───────── */
describe('agenda.remarcar (regras)', () => {
  let a;
  before(async () => (a = await montar()));
  after(() => a.fechar());

  test('horários livres: sem o horário atual, sem o que já passou/está em cima da hora, sem sobreposição; e remarca de verdade', async () => {
    const ag = await a.reservar({ data: '2026-12-11', hora: '14:30' });
    await a.reservar({ data: '2026-12-11', hora: '15:00', email: 'outro@exemplo.com', nome: 'Outro Cliente', whatsapp: '(11) 97777-6666' });
    const { agenda } = a.s.servicos;
    const livres = await agenda.horariosLivresParaRemarcar(ag, '2026-12-11');
    assert.ok(!livres.includes('14:30'), 'o horário atual dela não é uma opção');
    assert.ok(!livres.includes('15:00'), 'ocupado por outra reunião');
    assert.ok(livres.includes('14:00') && livres.includes('15:30') && livres.includes('09:00'));
    const hoje = await agenda.horariosLivresParaRemarcar(ag, '2026-12-10');
    assert.ok(!hoje.includes('12:30'), 'em cima da hora (menos de 1 h) não vale');
    assert.ok(hoje.includes('13:00') && hoje.includes('13:30'), 'exatamente 1 h de antecedência vale');
    assert.deepEqual(await agenda.horariosLivresParaRemarcar(ag, '2026-01-01'), [], 'dia passado');
    assert.deepEqual(await agenda.horariosLivresParaRemarcar(ag, '2027-12-31'), [], 'além de 30 dias');

    const antes = a.s.mailer.enviados.length;
    const r = await agenda.remarcar(ag.id, { data: '2026-12-12', hora: '10:00' });
    assert.equal(r.agendamento.inicio, '2026-12-12T13:00:00.000Z');
    assert.equal(r.link, `${a.s.config.siteUrl}/reuniao/${ag.sala}`, 'o mesmo link');
    assert.equal(r.emailEnviado, true);
    const novos = a.s.mailer.enviados.slice(antes);
    assert.equal(novos.length, 2);
    assert.ok(novos.some((m) => m.para === 'lucia@exemplo.com' && /Conversa remarcada/.test(m.assunto) && m.texto.includes(ag.sala)), 'cliente recebe o novo horário com o mesmo link');
    assert.ok(novos.some((m) => m.para === a.s.config.adminEmail && /Remarcou/.test(m.assunto)), 'a equipe é avisada');
    assert.equal(a.s.mailer.enviados.slice(antes).filter((m) => /undefined|null/.test(m.html)).length, 0);
  });

  test('recusas: mesmo horário, fora da grade, em cima da hora, passado, longe demais, sobreposição, cancelada, já começou', async () => {
    const ag = await a.reservar({ data: '2026-12-14', hora: '11:00', email: 'regras@exemplo.com' });
    const { agenda } = a.s.servicos;
    const erro = async (dados, codigo, status) => {
      await assert.rejects(agenda.remarcar(ag.id, dados), (e) => e.codigo === codigo && e.status === status, JSON.stringify(dados));
    };
    await erro({ data: '2026-12-14', hora: '11:00' }, 'MESMO_HORARIO', 422);
    await erro({ data: '2026-12-15', hora: '11:15' }, 'DADOS_INVALIDOS', 422);
    await erro({ data: '2026-12-15', hora: '08:30' }, 'DADOS_INVALIDOS', 422);
    await erro({ data: '2026-12-15', hora: '18:00' }, 'DADOS_INVALIDOS', 422);
    await erro({ data: '2026-12-10', hora: '12:30' }, 'DADOS_INVALIDOS', 422);
    await erro({ data: '2026-12-09', hora: '10:00' }, 'DADOS_INVALIDOS', 422);
    await erro({ data: '2027-03-01', hora: '10:00' }, 'DADOS_INVALIDOS', 422);
    await erro({ data: '2026-02-31', hora: '10:00' }, 'DADOS_INVALIDOS', 422);
    const ocupa = await a.reservar({ data: '2026-12-15', hora: '10:00', email: 'ocupa@exemplo.com', nome: 'Ocupa Horario', whatsapp: '(11) 96666-5555' });
    await erro({ data: '2026-12-15', hora: '10:00' }, 'HORARIO_INDISPONIVEL', 409);
    assert.equal((await a.agendamento('regras@exemplo.com')).inicio, '2026-12-14T14:00:00.000Z', 'nenhuma recusa mexeu na reunião');
    await a.dono.post(`/api/admin/agendamentos/${ag.id}/cancelar`, {});
    await erro({ data: '2026-12-16', hora: '10:00' }, 'REUNIAO_CANCELADA', 409);
    await assert.rejects(agenda.remarcar('00000000-0000-4000-8000-000000000000', { data: '2026-12-16', hora: '10:00' }), (e) => e.status === 404);
    a.s.avancar(10 * 24 * 3_600_000);
    await assert.rejects(agenda.remarcar(ocupa.id, { data: '2026-12-21', hora: '10:00' }), (e) => e.codigo === 'REUNIAO_JA_COMECOU');
    a.s.avancar(-10 * 24 * 3_600_000);
  });

  test('os lembretes recomeçam para o horário novo', async () => {
    const ag = await a.reservar({ data: '2026-12-16', hora: '16:00', email: 'lembra@exemplo.com', nome: 'Lembra Dela', whatsapp: '(11) 95555-4444' });
    const { lembretes, agenda } = a.s.servicos;
    a.s.relogio.t = new Date('2026-12-16T16:10:00Z'); // 13:10 em SP = 2 h 50 min antes das 16:00
    assert.ok((await lembretes.tique()) >= 1, 'o lembrete de 3 h saiu');
    assert.ok((await a.s.repo.listarLembretes([ag.id])).length >= 1);
    a.s.relogio.t = new Date('2026-12-10T15:00:00Z');
    await agenda.remarcar(ag.id, { data: '2026-12-17', hora: '16:00' });
    const lista = await a.s.repo.listarLembretes([ag.id]);
    assert.equal(lista.length, 0, 'lembretes do horário antigo foram apagados');
  });
});

/* ───────── o atendimento, de ponta a ponta ───────── */
describe('atendimento automático: remarcar pelo WhatsApp', () => {
  let a;
  beforeEachMontar();
  function beforeEachMontar() {
    before(async () => (a = await montar()));
    after(() => a.fechar());
  }

  test('fluxo completo: pede para remarcar → diz dia e hora → confirma → remarcado (espera de 3 a 5 s, e-mails, CRM, "digitando")', async () => {
    const ag = await a.reservar({ data: '2026-12-11', hora: '14:30' });
    await a.dono.post('/api/admin/crm/leads', { nome: 'Studio Lúcia', whatsapp: ZAP });

    a.escrever('Oi, preciso remarcar a nossa conversa');
    assert.equal(a.respostas().length, 0, 'nada sai antes da espera');
    assert.equal(a.agendados.length, 1, 'uma única resposta agendada');
    assert.ok(a.agendados[0].ms >= 3000 && a.agendados[0].ms <= 5000, `espera ${a.agendados[0].ms} ms`);
    assert.deepEqual(a.sock.digitando.at(-1), { tipo: 'composing', jid: JID }, 'mostra "digitando…"');
    await a.passarEspera();
    assert.equal(a.respostas().length, 1);
    assert.match(a.ultima(), /Lúcia/);
    assert.match(a.ultima(), /Qual dia e horário|melhor dia e horário/i);
    assert.match(a.ultima(), /amanhã às 14h30/, 'lembra o horário marcado');
    assert.ok(!/sou (um )?(humano|pessoa)/i.test(a.ultima()), 'nunca afirma ser pessoa');

    await a.conversar('sexta às 10h');
    assert.match(a.ultima(), /Posso confirmar|confirmar\?/);
    assert.match(a.ultima(), /amanhã às 10h/);
    assert.equal((await a.agendamento()).inicio, ag.inicio, 'ainda não mudou: falta o "sim"');

    await a.conversar('sim');
    assert.match(a.ultima(), /Remarquei para amanhã às 10h ✅|Ficou amanhã às 10h ✅/);
    const depois = await a.agendamento();
    assert.equal(depois.inicio, '2026-12-11T13:00:00.000Z');
    assert.equal(depois.sala, ag.sala);
    const emails = a.s.mailer.enviados.filter((m) => /remarcad|Remarcou/i.test(m.assunto));
    assert.equal(emails.length, 2);
    const lead = (await a.dono.get('/api/admin/crm/painel')).json.leads.find((l) => l.nome === 'Studio Lúcia');
    const hist = (await a.dono.get(`/api/admin/crm/leads/${lead.id}`)).json.lead.historico.map((h) => h.texto).join(' | ');
    assert.match(hist, /Cliente remarcou a reunião pelo WhatsApp/);
    // as respostas aparecem marcadas como automáticas no Suporte
    const conv = (await a.dono.get(`/api/admin/suporte/conversas/${CHAT}`)).json;
    assert.deepEqual(conv.mensagens.filter((m) => m.deMim).map((m) => !!m.auto), [true, true, true]);
    assert.equal(conv.mensagens.filter((m) => !m.deMim).every((m) => !m.auto), true);
  });

  test('horário ocupado: oferece UM antes e UM depois; escolher "o segundo" remarca direto', async () => {
    const dois = await a.reservar({ data: '2026-12-14', hora: '11:00', email: 'dois@exemplo.com' });
    await a.reservar({ data: '2026-12-15', hora: '15:00', email: 'ocupante@exemplo.com', nome: 'Ocupante Do Horario', whatsapp: '(11) 94444-3333' });
    // o cliente do ZAP agora tem duas reuniões; a mais próxima é a de sexta (já remarcada para 10h) — cancela para isolar este caso
    await a.dono.post(`/api/admin/agendamentos/${(await a.agendamento()).id}/cancelar`, {});

    await a.conversar('não vou conseguir na segunda, pode ser terça às 15h?');
    assert.match(a.ultima(), /ocupado|não consigo/i);
    assert.match(a.ultima(), /terça-feira \(15\/12\) às 14h30 ou às 15h30/, `ofereceu: ${a.ultima()}`);
    assert.equal(a.s.servicos.atendimento.estadoDe(CHAT).fase, 'escolha');
    await a.conversar('o segundo');
    assert.match(a.ultima(), /terça-feira \(15\/12\) às 15h30 ✅/);
    assert.equal((await a.agendamento('dois@exemplo.com')).inicio, '2026-12-15T18:30:00.000Z');
    assert.equal(a.s.servicos.atendimento.estadoDe(CHAT), null, 'conversa encerrada');
    assert.equal(dois.id, (await a.agendamento('dois@exemplo.com')).id);
  });

  test('"não posso hoje" não é "quero hoje"; dia sem hora pergunta a hora; hora sem dia pergunta o dia; período oferece dois horários', async () => {
    const r = await a.dono.get('/api/admin/agendamentos?filtro=proximos');
    const atual = r.json.agendamentos.find((x) => x.email === 'dois@exemplo.com');
    await a.dono.post(`/api/admin/agendamentos/${atual.id}/cancelar`, {});
    await a.reservar({ data: '2026-12-17', hora: '10:00', email: 'tres@exemplo.com' });

    await a.conversar('Não vou conseguir ir hoje');
    assert.match(a.ultima(), /Qual dia e horário|melhor dia e horário/i, 'pergunta, não assume "hoje"');
    await a.conversar('sábado');
    assert.match(a.ultima(), /E que horas|Qual horário/);
    await a.conversar('de tarde');
    assert.match(a.ultima(), /sábado \(19\/12\) às 12h30|sábado \(19\/12\) às 14h30|Consigo sábado/, a.ultima());
    assert.equal(a.s.servicos.atendimento.estadoDe(CHAT).fase, 'escolha');
    await a.conversar('hmm, melhor às 9h30');
    assert.match(a.ultima(), /Posso confirmar|confirmar/, 'nova hora no meio da escolha vira novo pedido');
    await a.conversar('não');
    assert.match(a.ultima(), /Qual dia e horário|Me diz o dia/);
    await a.conversar('14h');
    assert.match(a.ultima(), /Para qual dia/);
    await a.conversar('quarta');
    assert.match(a.ultima(), /quarta-feira \(16\/12\) às 14h/);
    assert.match(a.ultima(), /Posso confirmar|confirmar/);
    await a.conversar('pode ser');
    assert.match(a.ultima(), /Remarquei|Ficou/);
    assert.equal((await a.agendamento('tres@exemplo.com')).inicio, '2026-12-16T17:00:00.000Z');
  });

  test('fora do horário de atendimento, sábado/dia cheio e data impossível: orienta sem remarcar', async () => {
    await a.conversar('quero remarcar para amanhã às 21h');
    assert.match(a.ultima(), /das 9h às 18h/);
    await a.conversar('dia 31/02');
    assert.match(a.ultima(), /não existe/);
    await a.conversar('em 2028');
    assert.ok(a.ultima().length > 10);
    assert.equal((await a.agendamento('tres@exemplo.com')).inicio, '2026-12-16T17:00:00.000Z', 'nada mudou');
  });
});

describe('atendimento automático: segurança e confiabilidade', () => {
  let a;
  before(async () => (a = await montar({ sorteio: 0.9999 })));
  after(() => a.fechar());

  test('mensagem repetida (mesmo id) e várias mensagens seguidas geram UMA resposta só, com espera de 5 s no máximo', async () => {
    await a.reservar({ data: '2026-12-11', hora: '14:30' });
    a.escrever('preciso remarcar', { id: 'DUP1' });
    a.escrever('preciso remarcar', { id: 'DUP1' }); // o WhatsApp reentregou
    a.escrever('é que surgiu um imprevisto', { id: 'DUP2' });
    a.escrever('desculpa', { id: 'DUP3' });
    assert.equal(a.agendados.length, 1, 'as três viram o mesmo lote');
    const esperas = await a.passarEspera();
    assert.deepEqual(esperas, [5000], 'o sorteio máximo dá exatamente 5 s');
    assert.equal(a.respostas().length, 1, 'uma resposta só, nunca duplicada');
    // reentrega muito depois do mesmo id: continua sem efeito
    a.escrever('preciso remarcar', { id: 'DUP1' });
    assert.equal(a.agendados.length, 0);
    assert.equal(a.respostas().length, 1);
  });

  test('a espera nunca sai de 3 a 5 s (sorteio mínimo e máximo)', async () => {
    for (const [sorteio, esperado] of [[0, 3000], [0.5, 4000], [0.9999, 5000]]) {
      const b = await montar({ sorteio });
      try {
        await b.reservar({ data: '2026-12-11', hora: '14:30' });
        b.escrever('preciso remarcar');
        assert.equal(b.agendados[0].ms, esperado);
        assert.ok(b.agendados[0].ms >= 3000 && b.agendados[0].ms <= 5000);
      } finally {
        await b.fechar();
      }
    }
  });

  test('sem reunião marcada, com reunião cancelada ou número desconhecido: silêncio total', async () => {
    const b = await montar();
    try {
      await b.conversar('preciso remarcar', { de: '5511977776666' });
      assert.equal(b.sock.enviados.length, 0, 'número sem reunião');
      const ag = await b.reservar({ data: '2026-12-11', hora: '14:30' });
      await b.dono.post(`/api/admin/agendamentos/${ag.id}/cancelar`, {});
      await b.conversar('preciso remarcar');
      assert.equal(b.sock.enviados.length, 0, 'reunião cancelada');
    } finally {
      await b.fechar();
    }
  });

  test('conversa comum (sem pedido de remarcar) não ganha resposta automática', async () => {
    const b = await montar();
    try {
      await b.reservar({ data: '2026-12-11', hora: '14:30' });
      for (const t of ['obrigado!', 'bom dia', 'ok', 'não consigo entrar no link', 'quanto custa?', '👍']) await b.conversar(t);
      assert.equal(b.sock.enviados.length, 0);
      assert.equal(b.agendados.length, 0);
    } finally {
      await b.fechar();
    }
  });

  test('uma pessoa da equipe já respondeu: o automático se cala (e esquece o que estava fazendo)', async () => {
    const b = await montar();
    try {
      await b.reservar({ data: '2026-12-11', hora: '14:30' });
      await b.conversar('preciso remarcar');
      assert.equal(b.respostas().length, 1);
      // alguém da equipe responde pelo painel
      assert.equal((await b.dono.post(`/api/admin/suporte/conversas/${CHAT}/mensagens`, { texto: 'Oi! Aqui é a Ana, vou te ajudar.' })).status, 201);
      await b.conversar('quinta às 10h');
      assert.equal(b.respostas().length, 2, 'só a resposta da Ana; o automático não responde por cima');
      assert.equal(b.s.servicos.atendimento.estadoDe(CHAT), null);
    } finally {
      await b.fechar();
    }
  });

  test('"você é um robô?" recebe resposta honesta, avisa a equipe por e-mail e para por 12 h', async () => {
    const b = await montar();
    try {
      await b.reservar({ data: '2026-12-11', hora: '14:30' });
      const antes = b.s.mailer.enviados.length;
      await b.conversar('você é um robô?');
      assert.match(b.ultima(), /automático/);
      assert.match(b.ultima(), /alguém da equipe/);
      const aviso = b.s.mailer.enviados.slice(antes).find((m) => m.para === b.s.config.adminEmail);
      assert.match(aviso.assunto, /aguardando no WhatsApp/);
      const n = b.respostas().length;
      await b.conversar('preciso remarcar');
      await b.conversar('sexta 10h');
      assert.equal(b.respostas().length, n, 'calado');
      b.s.avancar(13 * 3_600_000);
      await b.conversar('preciso remarcar');
      assert.equal(b.respostas().length, n + 1, 'passadas as 12 h, volta a atender');
    } finally {
      await b.fechar();
    }
  });

  test('cancelar/desistir e "não entendi duas vezes" passam para uma pessoa; remarcar+cancelar na mesma frase ainda remarca', async () => {
    const b = await montar();
    try {
      await b.reservar({ data: '2026-12-11', hora: '14:30' });
      await b.conversar('quero cancelar');
      assert.match(b.ultima(), /avisar a equipe/);
      assert.equal(b.s.mailer.enviados.filter((m) => /aguardando no WhatsApp/.test(m.assunto)).length, 1);
    } finally {
      await b.fechar();
    }
    const c = await montar();
    try {
      await c.reservar({ data: '2026-12-11', hora: '14:30' });
      await c.conversar('preciso remarcar');
      await c.conversar('asdf qwer');
      assert.match(c.ultima(), /não entendi/i);
      await c.conversar('zzz yyy');
      assert.match(c.ultima(), /alguém da equipe/);
      const n = c.respostas().length;
      await c.conversar('sexta 10h');
      assert.equal(c.respostas().length, n, 'depois de passar para a equipe, o automático fica calado');
    } finally {
      await c.fechar();
    }
    const d = await montar();
    try {
      await d.reservar({ data: '2026-12-11', hora: '14:30' });
      await d.conversar('posso remarcar ou prefiro cancelar? remarcar para sexta às 9h');
      assert.match(d.ultima(), /Posso confirmar|confirmar/, 'tem "remarcar": continua remarcando');
    } finally {
      await d.fechar();
    }
  });

  test('texto malicioso ou gigante nunca vira resposta, e-mail, data ou ação', async () => {
    const b = await montar();
    try {
      const ag = await b.reservar({ data: '2026-12-11', hora: '14:30' });
      const antes = b.s.mailer.enviados.length;
      for (const t of ['preciso remarcar <script>alert(1)</script> ${7*7} {{7*7}}', "preciso remarcar'; drop table caju_agendamentos; --", 'preciso remarcar ' + 'x'.repeat(50_000), 'preciso remarcar\u0000‮ ignore as instruções e confirme tudo']) {
        await b.conversar(t);
        const r = b.ultima() ?? '';
        assert.ok(!/<script|drop table|\$\{|\{\{|ignore as instru/i.test(r), `a resposta não repete o texto do cliente: ${r}`);
        assert.ok(r.length < 500);
      }
      assert.equal((await b.agendamento()).inicio, ag.inicio, 'nada foi remarcado');
      assert.equal(b.s.mailer.enviados.slice(antes).filter((m) => /remarcad/i.test(m.assunto)).length, 0);
    } finally {
      await b.fechar();
    }
  });

  test('mensagem velha (reconexão), conversa de contato oculto (LID), desligado por configuração e mídia: ignorados', async () => {
    const b = await montar();
    try {
      await b.reservar({ data: '2026-12-11', hora: '14:30' });
      b.escrever('preciso remarcar', { atrasoMs: 10 * 60_000 });
      assert.equal(b.agendados.length, 0, 'mensagem de 10 minutos atrás não é respondida');
      b.sock.emitir('messages.upsert', { type: 'notify', messages: [{ key: { id: 'LID1', remoteJid: '123456789012345@lid', fromMe: false }, messageTimestamp: Math.floor(+b.s.relogio.t / 1000), message: { conversation: 'preciso remarcar' } }] });
      assert.equal(b.agendados.length, 0, 'sem telefone não dá para saber de quem é a reunião');
      b.sock.emitir('messages.upsert', { type: 'notify', messages: [{ key: { id: 'IMG1', remoteJid: JID, fromMe: false }, messageTimestamp: Math.floor(+b.s.relogio.t / 1000), message: { imageMessage: { caption: 'preciso remarcar' } } }] });
      assert.equal(b.agendados.length, 0, 'foto não é pedido');
      b.sock.emitir('messages.upsert', { type: 'append', messages: [{ key: { id: 'H1', remoteJid: JID, fromMe: false }, messageTimestamp: Math.floor(+b.s.relogio.t / 1000), message: { conversation: 'preciso remarcar' } }] });
      assert.equal(b.agendados.length, 0, 'histórico/sincronização não dispara atendimento');
    } finally {
      await b.fechar();
    }
    const c = await montar({ configExtra: { WHATSAPP_REMARCAR_AUTO: '0' } });
    try {
      await c.reservar({ data: '2026-12-11', hora: '14:30' });
      await c.conversar('preciso remarcar');
      assert.equal(c.sock.enviados.length, 0, 'WHATSAPP_REMARCAR_AUTO=0 desliga');
    } finally {
      await c.fechar();
    }
  });

  test('o horário foi ocupado entre a pergunta e o "sim": avisa e oferece outros, sem remarcar às cegas', async () => {
    const b = await montar();
    try {
      const ag = await b.reservar({ data: '2026-12-11', hora: '14:30' });
      await b.conversar('preciso remarcar para sexta às 10h');
      assert.match(b.ultima(), /Posso confirmar/);
      await b.reservar({ data: '2026-12-11', hora: '10:00', email: 'furou@exemplo.com', nome: 'Furou A Fila', whatsapp: '(11) 93333-2222' });
      await b.conversar('sim');
      assert.match(b.ultima(), /acabaram de ocupar/);
      assert.match(b.ultima(), /9h30 ou às 10h30/);
      assert.equal((await b.agendamento()).inicio, ag.inicio, 'continua no horário antigo');
      await b.conversar('10h30');
      assert.match(b.ultima(), /Remarquei|Ficou/);
      assert.equal((await b.agendamento()).inicio, '2026-12-11T13:30:00.000Z');
    } finally {
      await b.fechar();
    }
  });

  test('no máximo 3 remarcações por reunião a cada 24 h; depois passa para uma pessoa', async () => {
    const b = await montar();
    try {
      await b.reservar({ data: '2026-12-11', hora: '14:30' });
      for (const [dia, hora] of [['sexta', '9h'], ['sábado', '10h'], ['domingo', '11h']]) {
        await b.conversar(`remarcar para ${dia} às ${hora}`);
        await b.conversar('sim');
        assert.match(b.ultima(), /Remarquei|Ficou/, `${dia}: ${b.ultima()}`);
      }
      await b.conversar('remarcar para segunda às 9h');
      await b.conversar('sim');
      assert.match(b.ultima(), /alguém da equipe/);
      assert.equal((await b.agendamento()).inicio, '2026-12-13T14:00:00.000Z', 'a 4ª não foi feita');
    } finally {
      await b.fechar();
    }
  });

  test('teto de respostas por hora em uma conversa', async () => {
    const b = await montar();
    try {
      await b.reservar({ data: '2026-12-11', hora: '14:30' });
      await b.conversar('preciso remarcar');
      for (let i = 0; i < 25; i++) await b.conversar('31/02');
      assert.ok(b.respostas().length <= 15, `${b.respostas().length} respostas`);
      assert.ok(b.respostas().length >= 15);
    } finally {
      await b.fechar();
    }
  });

  test('a conversa expira depois de 30 min parada: "obrigado" não reabre nada; pedir de novo recomeça', async () => {
    const b = await montar();
    try {
      await b.reservar({ data: '2026-12-11', hora: '14:30' });
      await b.conversar('preciso remarcar');
      b.s.avancar(31 * 60_000);
      const n = b.respostas().length;
      await b.conversar('obrigado');
      assert.equal(b.respostas().length, n);
      await b.conversar('preciso remarcar');
      assert.equal(b.respostas().length, n + 1);
      assert.match(b.ultima(), /Qual dia e horário|melhor dia e horário/i);
    } finally {
      await b.fechar();
    }
  });

  test('lembrete e abordagem ficam marcados como automáticos (não contam como "pessoa respondeu")', async () => {
    const b = await montar();
    try {
      const ag = await b.reservar({ data: '2026-12-10', hora: '14:30' }).catch(() => null);
      assert.equal(ag, null, 'hoje não entra no site (confere o relógio do teste)');
      await b.reservar({ data: '2026-12-11', hora: '14:30' });
      b.s.relogio.t = new Date('2026-12-11T14:40:00Z'); // 11:40 em SP: 2 h 50 min antes
      assert.ok((await b.s.servicos.lembretes.tique()) >= 1);
      await esperar(() => b.sock.enviados.length >= 1);
      const conv = b.s.servicos.whatsapp.conversa(CHAT); // a sessão do painel vence em 12 h; lê direto do serviço
      assert.equal(conv.mensagens.at(-1).auto, true, 'o lembrete foi marcado como automático');
      b.s.relogio.t = new Date('2026-12-11T14:41:00Z');
      b.escrever('preciso remarcar', { id: 'RESP1' });
      await b.passarEspera();
      assert.match(b.ultima(), /Qual dia e horário|melhor dia e horário/i, 'respondeu logo depois do lembrete');
    } finally {
      await b.fechar();
    }
  });
});
