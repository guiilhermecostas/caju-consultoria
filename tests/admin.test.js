import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { ADMIN, cliente, reserva, subir } from './ajuda.js';

const codigoDoEmail = (mailer) => mailer.enviados.filter((m) => m.para === ADMIN && /Código de acesso/.test(m.assunto)).at(-1)?.texto.match(/\b(\d{6})\b/)?.[1];

async function pedirCodigo(s, c, email = ADMIN) {
  const r = await c.post('/api/admin/codigo', { email });
  await new Promise((ok) => setTimeout(ok, 20)); // o envio é em segundo plano (não revela quem é o admin pelo tempo)
  return r;
}

describe('login do admin por código', () => {
  let s;
  before(async () => (s = await subir()));
  after(() => s.fechar());

  test('rotas do painel exigem sessão (401)', async () => {
    const c = cliente(s.url);
    for (const [m, p] of [['get', '/api/admin/sessao'], ['get', '/api/admin/agendamentos'], ['post', '/api/admin/sair'], ['post', '/api/admin/agendamentos/00000000-0000-4000-8000-000000000000/cancelar']]) {
      const r = await c[m](p);
      assert.equal(r.status, 401, `${m} ${p}`);
    }
  });

  test('e-mail que não é do admin: mesma resposta, nenhum e-mail enviado', async () => {
    const c = cliente(s.url);
    const intruso = await pedirCodigo(s, c, 'intruso@exemplo.com');
    const certo = await pedirCodigo(s, c, ADMIN);
    assert.equal(intruso.status, 200);
    assert.deepEqual(intruso.json, certo.json);
    assert.ok(!s.mailer.enviados.some((m) => m.para === 'intruso@exemplo.com'));
    assert.equal(s.mailer.enviados.filter((m) => m.para === ADMIN).length, 1);
  });

  test('o código chega por e-mail (Resend) e NÃO fica salvo em texto puro no banco', async () => {
    const codigo = codigoDoEmail(s.mailer);
    assert.match(codigo, /^\d{6}$/);
    assert.ok(!JSON.stringify(s.repo).includes(codigo));
  });

  test('código errado → 401 e não cria sessão', async () => {
    const c = cliente(s.url);
    const r = await c.post('/api/admin/entrar', { email: ADMIN, codigo: '000000' });
    assert.equal(r.status, 401);
    assert.equal(c.temCookie(), false);
  });

  test('código certo → 200, cookie HttpOnly + SameSite=Strict, e o painel abre', async () => {
    const c = cliente(s.url);
    const codigo = codigoDoEmail(s.mailer);
    const r = await c.post('/api/admin/entrar', { email: ADMIN, codigo });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const cookie = r.setCookie.join(';');
    assert.match(cookie, /caju_admin=/);
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Strict/i);
    assert.match(cookie, /Path=\//);
    const eu = (await c.get('/api/admin/sessao')).json;
    assert.equal(eu.email, ADMIN);
    assert.equal(eu.papel, 'dono');
    assert.deepEqual(eu.permissoes, ['reunioes', 'meet', 'sdr', 'crm', 'suporte']);
  });

  test('o código vale uma vez só', async () => {
    const codigo = codigoDoEmail(s.mailer);
    const r = await cliente(s.url).post('/api/admin/entrar', { email: ADMIN, codigo });
    assert.equal(r.status, 401);
  });

  test('só 5 tentativas erradas: depois disso nem o código certo funciona', async () => {
    const c = cliente(s.url);
    await pedirCodigo(s, c);
    const certo = codigoDoEmail(s.mailer);
    const errado = certo === '111111' ? '222222' : '111111';
    for (let i = 0; i < 5; i++) assert.equal((await c.post('/api/admin/entrar', { email: ADMIN, codigo: errado })).status, 401);
    assert.equal((await c.post('/api/admin/entrar', { email: ADMIN, codigo: certo })).status, 401);
  });

  test('chutes em paralelo também gastam tentativas (sem corrida)', async () => {
    const c = cliente(s.url);
    s.avancar(60 * 60_000 + 1000); // zera o limite de códigos por hora
    await pedirCodigo(s, c);
    const certo = codigoDoEmail(s.mailer);
    const chutes = Array.from({ length: 20 }, (_, i) => String(i).padStart(6, '0')).filter((x) => x !== certo);
    await Promise.all(chutes.map((codigo) => c.post('/api/admin/entrar', { email: ADMIN, codigo })));
    assert.equal((await c.post('/api/admin/entrar', { email: ADMIN, codigo: certo })).status, 401);
  });

  test('código expira em 10 minutos', async () => {
    const c = cliente(s.url);
    s.avancar(60 * 60_000 + 1000);
    await pedirCodigo(s, c);
    const codigo = codigoDoEmail(s.mailer);
    s.avancar(10 * 60_000 + 1000);
    assert.equal((await c.post('/api/admin/entrar', { email: ADMIN, codigo })).status, 401);
  });

  test('pedir código de novo invalida o anterior; limite de 5 códigos por hora', async () => {
    const c = cliente(s.url);
    s.avancar(2 * 60 * 60_000);
    await pedirCodigo(s, c);
    const primeiro = codigoDoEmail(s.mailer);
    await pedirCodigo(s, c);
    const segundo = codigoDoEmail(s.mailer);
    assert.notEqual(primeiro, segundo);
    assert.equal((await c.post('/api/admin/entrar', { email: ADMIN, codigo: primeiro })).status, 401);
    const antes = s.mailer.enviados.length;
    for (let i = 0; i < 6; i++) await pedirCodigo(s, c);
    assert.ok(s.mailer.enviados.length - antes <= 3, 'passou de 5 códigos na hora, o resto é ignorado');
  });
});

describe('painel do admin', () => {
  let s;
  let c;
  let idAg;
  before(async () => {
    s = await subir();
    c = cliente(s.url);
    await pedirCodigo(s, c);
    const r = await c.post('/api/admin/entrar', { email: ADMIN, codigo: codigoDoEmail(s.mailer) });
    assert.equal(r.status, 200);
    await cliente(s.url).post('/api/agendamentos', reserva({ data: '2026-12-11', hora: '09:00', email: 'um@exemplo.com' }));
    await cliente(s.url).post('/api/agendamentos', reserva({ data: '2026-12-12', hora: '10:30', email: 'dois@exemplo.com', nome: 'Beto Souza', empresa: 'Beto Barbearia' }));
  });
  after(() => s.fechar());

  test('lista próximos agendamentos em ordem, com todos os dados', async () => {
    const r = await c.get('/api/admin/agendamentos?filtro=proximos');
    assert.equal(r.status, 200);
    assert.equal(r.json.agendamentos.length, 2);
    assert.deepEqual(r.json.agendamentos.map((a) => a.empresa), ['Studio Lúcia', 'Beto Barbearia']);
    const a = r.json.agendamentos[0];
    for (const k of ['id', 'inicio', 'nome', 'empresa', 'instagram', 'equipe', 'faturamento', 'dor', 'email', 'status']) assert.ok(k in a, k);
    idAg = a.id;
    assert.equal(r.headers.get('cache-control'), 'no-store');
  });

  test('filtro inválido cai em "próximos"; passados e cancelados começam vazios', async () => {
    assert.equal((await c.get('/api/admin/agendamentos?filtro=<script>')).json.filtro, 'proximos');
    assert.equal((await c.get('/api/admin/agendamentos?filtro=passados')).json.agendamentos.length, 0);
    assert.equal((await c.get('/api/admin/agendamentos?filtro=cancelados')).json.agendamentos.length, 0);
  });

  test('id inválido → 422 (nada de injeção)', async () => {
    assert.equal((await c.post("/api/admin/agendamentos/1' or '1'='1/cancelar")).status, 422);
    assert.equal((await c.post('/api/admin/agendamentos/abc/cancelar')).status, 422);
  });

  test('cancelar libera o horário, avisa o cliente por e-mail e não cancela duas vezes', async () => {
    const antes = s.mailer.enviados.length;
    const r = await c.post(`/api/admin/agendamentos/${idAg}/cancelar`);
    assert.equal(r.status, 200);
    assert.equal(r.json.agendamento.status, 'cancelado');
    assert.equal(r.json.emailEnviado, true);
    assert.match(s.mailer.enviados.at(-1).assunto, /cancelada/i);
    assert.equal(s.mailer.enviados.at(-1).para, 'um@exemplo.com');
    assert.equal(s.mailer.enviados.length, antes + 1);

    const slot = (await cliente(s.url).get('/api/agenda')).json.dias.find((d) => d.data === '2026-12-11').horarios.find((h) => h.hora === '09:00');
    assert.equal(slot.livre, true, 'horário voltou a ficar disponível');

    assert.equal((await c.post(`/api/admin/agendamentos/${idAg}/cancelar`)).status, 404);
    assert.equal((await c.get('/api/admin/agendamentos?filtro=cancelados')).json.agendamentos.length, 1);
    assert.equal((await c.get('/api/admin/agendamentos?filtro=proximos')).json.agendamentos.length, 1);
    assert.equal((await cliente(s.url).post('/api/agendamentos', reserva({ data: '2026-12-11', hora: '09:00', email: 'novo@exemplo.com' }))).status, 201, 'outro cliente já pode pegar o horário');
  });

  test('sem CSRF: cancelar de outra origem é bloqueado mesmo com cookie', async () => {
    const r = await c.post(`/api/admin/agendamentos/${idAg}/cancelar`, {}, { Origin: 'https://evil.example' });
    assert.equal(r.status, 403);
  });

  test('passados: agendamento de ontem aparece em "passados", não em "próximos"', async () => {
    s.avancar(29 * 3600_000); // 11/12 às 17:00 em SP: o das 09:00 (novo) já passou (e a sessão antiga expirou)
    const novo = cliente(s.url);
    await pedirCodigo(s, novo);
    assert.equal((await novo.post('/api/admin/entrar', { email: ADMIN, codigo: codigoDoEmail(s.mailer) })).status, 200);
    const passados = (await novo.get('/api/admin/agendamentos?filtro=passados')).json.agendamentos;
    assert.ok(passados.some((a) => a.email === 'novo@exemplo.com'));
    assert.ok((await novo.get('/api/admin/agendamentos?filtro=proximos')).json.agendamentos.every((a) => new Date(a.inicio) > s.relogio.t));
  });

  test('sair encerra a sessão de verdade (o cookie antigo deixa de valer)', async () => {
    const copia = cliente(s.url);
    await pedirCodigo(s, copia);
    s.avancar(0);
    const codigo = codigoDoEmail(s.mailer);
    assert.equal((await copia.post('/api/admin/entrar', { email: ADMIN, codigo })).status, 200);
    assert.equal((await copia.get('/api/admin/sessao')).status, 200);
    const saida = await copia.post('/api/admin/sair');
    assert.equal(saida.status, 200);
    assert.equal((await copia.get('/api/admin/sessao')).status, 401);
  });

  test('a sessão expira em 12 horas', async () => {
    const outro = cliente(s.url);
    s.avancar(2 * 3600_000);
    await pedirCodigo(s, outro);
    assert.equal((await outro.post('/api/admin/entrar', { email: ADMIN, codigo: codigoDoEmail(s.mailer) })).status, 200);
    s.avancar(11 * 3600_000);
    assert.equal((await outro.get('/api/admin/sessao')).status, 200);
    s.avancar(2 * 3600_000);
    assert.equal((await outro.get('/api/admin/sessao')).status, 401);
  });

  test('cookie inventado ou adulterado não dá acesso', async () => {
    for (const valor of ['abc', 'x'.repeat(43), '%E0%A4%A', '']) {
      const r = await cliente(s.url).get('/api/admin/sessao', { Cookie: `caju_admin=${valor}` });
      assert.equal(r.status, 401, valor);
    }
  });
});
