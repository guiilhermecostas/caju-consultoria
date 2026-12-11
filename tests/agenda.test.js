import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { cliente, reserva, subir } from './ajuda.js';

describe('API pública da agenda', () => {
  let s;
  before(async () => (s = await subir()));
  after(() => s.fechar());

  test('GET /api/agenda: 7 dias (11 a 17), 18 horários cada, todos livres', async () => {
    const r = await cliente(s.url).get('/api/agenda');
    assert.equal(r.status, 200);
    assert.equal(r.json.fuso, 'America/Sao_Paulo');
    assert.deepEqual(r.json.dias.map((d) => d.data), ['2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17']);
    for (const d of r.json.dias) {
      assert.equal(d.horarios.length, 18);
      assert.equal(d.horarios[0].hora, '09:00');
      assert.equal(d.horarios.at(-1).hora, '17:30');
      assert.ok(d.horarios.every((h) => h.livre));
    }
    assert.equal(r.headers.get('cache-control'), 'no-store');
  });

  test('agendar: 201, horário passa a ocupado, e-mail ao cliente (com link da sala) e aviso ao admin', async () => {
    const c = cliente(s.url);
    const r = await c.post('/api/agendamentos', reserva({ data: '2026-12-11', hora: '14:30', email: 'lucia@exemplo.com', whatsapp: '(11) 98447-3512', interesse: 'Site profissional' }));
    assert.equal(r.status, 201);
    assert.deepEqual({ ...r.json, link: undefined }, { ok: true, data: '2026-12-11', hora: '14:30', emailEnviado: true, link: undefined });
    assert.match(r.json.link, /^http:\/\/127\.0\.0\.1:5173\/reuniao\/[A-Za-z0-9_-]{43}$/);

    const agenda = (await c.get('/api/agenda')).json;
    const dia = agenda.dias.find((d) => d.data === '2026-12-11');
    assert.equal(dia.horarios.find((h) => h.hora === '14:30').livre, false);
    assert.equal(dia.horarios.filter((h) => !h.livre).length, 1);

    const [cliente_, aviso] = s.mailer.enviados;
    assert.equal(cliente_.para, 'lucia@exemplo.com');
    assert.match(cliente_.assunto, /Conversa confirmada/);
    assert.match(cliente_.assunto, /14:30/);
    assert.match(cliente_.html, /Studio Lúcia/);
    assert.equal(cliente_.anexos, undefined, 'sem convite de calendário: a reunião é na sala própria');
    assert.ok(cliente_.html.includes(r.json.link) && cliente_.texto.includes(r.json.link), 'o e-mail leva o link da sala');
    assert.match(cliente_.html, /Entrar na reunião/);
    assert.doesNotMatch(cliente_.html + cliente_.texto, /Google|\.ics|calend/i);
    assert.equal(aviso.para, s.config.adminEmail);
    assert.match(aviso.assunto, /Novo agendamento/);
    assert.match(aviso.texto, /https:\/\/wa\.me\/5511984473512/);
    assert.match(aviso.texto, /Veio de|Maior dor/);
    assert.ok(aviso.texto.includes(r.json.link), 'o admin também recebe o link da sala');
  });

  test('o mesmo horário não pode ser reservado duas vezes (409)', async () => {
    const r = await cliente(s.url).post('/api/agendamentos', reserva({ hora: '14:30', email: 'outra@exemplo.com' }));
    assert.equal(r.status, 409);
    assert.equal(r.json.codigo, 'HORARIO_INDISPONIVEL');
    assert.ok(!s.mailer.enviados.some((m) => m.para === 'outra@exemplo.com'), 'não pode mandar e-mail se não reservou');
  });

  test('corrida: 12 pessoas pedindo o MESMO horário ao mesmo tempo → exatamente 1 vence', async () => {
    const tentativas = await Promise.all(
      Array.from({ length: 12 }, (_, i) => cliente(s.url).post('/api/agendamentos', reserva({ data: '2026-12-13', hora: '10:00', email: `pessoa${i}@exemplo.com` }))),
    );
    const por = (st) => tentativas.filter((t) => t.status === st).length;
    assert.equal(por(201), 1);
    assert.equal(por(409), 11);
  });

  test('horários diferentes ao mesmo tempo funcionam todos', async () => {
    const horas = ['09:00', '09:30', '10:00', '10:30', '11:00'];
    const rs = await Promise.all(horas.map((hora, i) => cliente(s.url).post('/api/agendamentos', reserva({ data: '2026-12-15', hora, email: `par${i}@exemplo.com` }))));
    assert.ok(rs.every((r) => r.status === 201));
  });

  test('só aceita D+1..D+7: hoje, passado e D+8 são recusados', async () => {
    for (const data of ['2026-12-10', '2026-12-09', '2026-12-18', '2027-01-01', '2026-02-31']) {
      const r = await cliente(s.url).post('/api/agendamentos', reserva({ data, hora: '10:00', email: 'zz@exemplo.com' }));
      assert.equal(r.status, 422, data);
      assert.ok(r.json.campos.data, data);
    }
  });

  test('só aceita a grade de 30 em 30 min entre 09:00 e 17:30', async () => {
    for (const hora of ['08:30', '18:00', '18:30', '09:15', '12:45', '00:00', '23:59', '9:00', '09:00:00']) {
      const r = await cliente(s.url).post('/api/agendamentos', reserva({ data: '2026-12-16', hora, email: 'zz@exemplo.com' }));
      assert.equal(r.status, 422, hora);
      assert.ok(r.json.campos.hora, hora);
    }
    for (const hora of ['09:00', '17:30']) {
      const r = await cliente(s.url).post('/api/agendamentos', reserva({ data: '2026-12-16', hora, email: `ok${hora.replace(':', '')}@exemplo.com` }));
      assert.equal(r.status, 201, hora);
    }
  });

  test('domingo e sábado também estão disponíveis (12 e 13 de dezembro)', async () => {
    const r = await cliente(s.url).post('/api/agendamentos', reserva({ data: '2026-12-12', hora: '09:00', email: 'sabado@exemplo.com' }));
    assert.equal(r.status, 201);
  });

  test('dados inválidos devolvem o erro de cada campo (422) e não gravam nada', async () => {
    const antes = (await cliente(s.url).get('/api/agenda')).json.dias.flatMap((d) => d.horarios).filter((h) => !h.livre).length;
    const r = await cliente(s.url).post('/api/agendamentos', { nome: 'x', empresa: '', instagram: 'a b', equipe: '9', faturamento: 'x', dor: 'curta', data: '2026-12-17', hora: '10:00', email: 'ruim' });
    assert.equal(r.status, 422);
    assert.deepEqual(Object.keys(r.json.campos).sort(), ['dor', 'email', 'empresa', 'equipe', 'faturamento', 'instagram', 'nome', 'whatsapp']);
    const depois = (await cliente(s.url).get('/api/agenda')).json.dias.flatMap((d) => d.horarios).filter((h) => !h.livre).length;
    assert.equal(depois, antes);
  });

  test('limite de 2 conversas ativas por e-mail (3ª → 429)', async () => {
    const e = 'muitas@exemplo.com';
    assert.equal((await cliente(s.url).post('/api/agendamentos', reserva({ data: '2026-12-17', hora: '09:00', email: e }))).status, 201);
    assert.equal((await cliente(s.url).post('/api/agendamentos', reserva({ data: '2026-12-17', hora: '09:30', email: e }))).status, 201);
    const r = await cliente(s.url).post('/api/agendamentos', reserva({ data: '2026-12-17', hora: '10:00', email: e }));
    assert.equal(r.status, 429);
    assert.equal(r.json.codigo, 'LIMITE_AGENDAMENTOS');
  });

  test('campo-isca preenchido (robô): finge sucesso e NÃO grava', async () => {
    const r = await cliente(s.url).post('/api/agendamentos', reserva({ data: '2026-12-17', hora: '16:00', email: 'bot@exemplo.com', site: 'http://spam' }));
    assert.equal(r.status, 201);
    const slot = (await cliente(s.url).get('/api/agenda')).json.dias.find((d) => d.data === '2026-12-17').horarios.find((h) => h.hora === '16:00');
    assert.equal(slot.livre, true);
  });

  test('HTML malicioso nos campos é escapado no e-mail', async () => {
    const antes = s.mailer.enviados.length;
    const r = await cliente(s.url).post(
      '/api/agendamentos',
      reserva({ data: '2026-12-14', hora: '15:00', email: 'xss@exemplo.com', nome: '<img src=x onerror=alert(1)> Silva', empresa: '"><script>alert(2)</script>', dor: '<b>negrito</b> & <script>x</script> muito texto' }),
    );
    assert.equal(r.status, 201);
    for (const m of s.mailer.enviados.slice(antes)) {
      assert.ok(!/<script|<img|<b>/i.test(m.html), `HTML sem tags injetadas em "${m.assunto}"`);
      assert.match(m.html, /&lt;script&gt;/);
    }
  });

  test('falha no Resend NÃO desfaz a reserva; resposta avisa que o e-mail não saiu', async () => {
    s.mailer.falhar = true;
    const r = await cliente(s.url).post('/api/agendamentos', reserva({ data: '2026-12-14', hora: '09:00', email: 'sememail@exemplo.com' }));
    s.mailer.falhar = false;
    assert.equal(r.status, 201);
    assert.equal(r.json.emailEnviado, false);
    const slot = (await cliente(s.url).get('/api/agenda')).json.dias.find((d) => d.data === '2026-12-14').horarios.find((h) => h.hora === '09:00');
    assert.equal(slot.livre, false);
  });
});

describe('segurança HTTP', () => {
  let s;
  before(async () => (s = await subir()));
  after(() => s.fechar());

  test('cabeçalhos de segurança e sem x-powered-by', async () => {
    const r = await cliente(s.url).get('/api/saude');
    assert.equal(r.status, 200);
    const csp = r.headers.get('content-security-policy');
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /object-src 'none'/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('x-powered-by'), null);
    assert.match(r.headers.get('permissions-policy'), /camera=\(self\)/);
  });

  test('POST de outra origem é bloqueado (CSRF)', async () => {
    const r = await cliente(s.url).post('/api/agendamentos', reserva(), { Origin: 'https://site-malicioso.com' });
    assert.equal(r.status, 403);
  });

  test('POST da mesma origem passa', async () => {
    const r = await cliente(s.url).post('/api/agendamentos', reserva({ hora: '11:00' }), { Origin: s.url });
    assert.equal(r.status, 201);
  });

  test('POST que não é JSON é recusado (415) — impede <form> de outro site', async () => {
    const r = await cliente(s.url).post('/api/agendamentos', 'nome=x', { 'Content-Type': 'application/x-www-form-urlencoded' });
    assert.equal(r.status, 415);
  });

  test('JSON quebrado → 400; corpo grande demais → 413; sem vazar detalhes', async () => {
    const quebrado = await cliente(s.url).post('/api/agendamentos', '{"nome": ');
    assert.equal(quebrado.status, 400);
    assert.ok(!JSON.stringify(quebrado.json).includes('SyntaxError'));
    const grande = await cliente(s.url).post('/api/agendamentos', JSON.stringify({ dor: 'x'.repeat(40_000) }));
    assert.equal(grande.status, 413);
  });

  test('rota inexistente na API → 404 em JSON', async () => {
    const r = await cliente(s.url).get('/api/nada');
    assert.equal(r.status, 404);
    assert.equal(r.json.codigo, 'NAO_ENCONTRADO');
  });

  test('limitador de taxa: depois do limite, 429', async () => {
    const lim = await subir({ limites: { reservas: 3 } });
    const rs = [];
    for (let i = 0; i < 5; i++) rs.push((await cliente(lim.url).post('/api/agendamentos', { nome: 'x' })).status);
    await lim.fechar();
    assert.deepEqual(rs, [422, 422, 422, 429, 429]);
  });
});
