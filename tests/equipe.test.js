// Equipe do painel: convite por e-mail, acesso total ou filtrado por área, e as regras que ninguém consegue burlar.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { ADMIN, cliente, entrarComo, subir } from './ajuda.js';

const convite = (extra = {}) => ({ email: 'ana@exemplo.com', nome: 'Ana Souza', papel: 'membro', funcao: 'sdr', permissoes: ['sdr', 'crm'], ...extra });

describe('equipe: convites e acessos', () => {
  let s;
  let dono;
  before(async () => {
    s = await subir();
    dono = await entrarComo(s);
  });
  after(() => s.fechar());

  test('sem sessão: 401; com sessão de membro sem acesso total: 403 em /equipe', async () => {
    assert.equal((await cliente(s.url).get('/api/admin/equipe')).status, 401);
    const c = await dono.post('/api/admin/equipe', convite({ email: 'semacesso@exemplo.com', permissoes: ['meet'] }));
    assert.equal(c.status, 201);
    const membro = await entrarComo(s, 'semacesso@exemplo.com');
    assert.equal((await membro.get('/api/admin/equipe')).status, 403);
    assert.equal((await membro.post('/api/admin/equipe', convite({ email: 'x@exemplo.com' }))).status, 403);
  });

  test('convidar: cria, manda e-mail com o link do painel (sem código nem senha) e lista', async () => {
    const r = await dono.post('/api/admin/equipe', convite());
    assert.equal(r.status, 201);
    assert.equal(r.json.emailEnviado, true);
    assert.equal(r.json.membro.email, 'ana@exemplo.com');
    assert.deepEqual(r.json.membro.permissoes, ['sdr', 'crm']);
    const mail = s.mailer.enviados.find((m) => m.para === 'ana@exemplo.com' && /convidado/.test(m.assunto));
    assert.ok(mail, 'e-mail de convite enviado');
    assert.match(mail.texto, new RegExp(`${s.config.siteUrl}/admin`));
    assert.ok(!/\b\d{6}\b/.test(mail.texto), 'o convite não carrega código de acesso');
    assert.match(mail.texto, /registra o seu uso deste painel/, 'o convite avisa do registro de uso (transparência)');
    assert.match(mail.html, /registra o seu uso deste painel/);
    const lista = (await dono.get('/api/admin/equipe')).json.pessoas;
    assert.equal(lista[0].papel, 'dono');
    assert.ok(lista.some((p) => p.email === 'ana@exemplo.com'));
  });

  test('validação: e-mail do dono, repetido, sem área marcada, papel inventado, campo extra', async () => {
    assert.equal((await dono.post('/api/admin/equipe', convite({ email: ADMIN }))).json.codigo, 'JA_E_DONO');
    assert.equal((await dono.post('/api/admin/equipe', convite())).json.codigo, 'JA_NA_EQUIPE');
    const sem = await dono.post('/api/admin/equipe', convite({ email: 'vazio@exemplo.com', permissoes: [] }));
    assert.equal(sem.status, 422);
    assert.ok(sem.json.campos.permissoes);
    assert.equal((await dono.post('/api/admin/equipe', convite({ email: 'p@exemplo.com', papel: 'dono' }))).status, 422);
    assert.equal((await dono.post('/api/admin/equipe', convite({ email: 'p@exemplo.com', permissoes: ['hackear'] }))).status, 422);
    assert.equal((await dono.post('/api/admin/equipe', { ...convite({ email: 'p@exemplo.com' }), ativo: false })).status, 422);
    assert.equal((await dono.post('/api/admin/equipe', convite({ email: 'não é e-mail' }))).status, 422);
  });

  test('o convidado entra com código por e-mail e só abre as áreas liberadas', async () => {
    const ana = await entrarComo(s, 'ana@exemplo.com');
    const eu = (await ana.get('/api/admin/sessao')).json;
    assert.equal(eu.papel, 'membro');
    assert.deepEqual(eu.permissoes, ['sdr', 'crm']);
    assert.equal((await ana.get('/api/admin/crm/painel')).status, 200);
    assert.equal((await ana.get('/api/admin/sdr/estado')).status, 200);
    for (const [m, p] of [['get', '/api/admin/agendamentos'], ['post', '/api/admin/salas'], ['get', '/api/admin/suporte/estado'], ['get', '/api/admin/equipe']]) {
      const r = await ana[m](p);
      assert.equal(r.status, 403, `${m} ${p}`);
      assert.equal(r.json.codigo, 'SEM_PERMISSAO');
    }
  });

  test('não revela quem é da equipe: pedir código para estranho responde igual e não envia nada', async () => {
    const c = cliente(s.url);
    const antes = s.mailer.enviados.length;
    const r = await c.post('/api/admin/codigo', { email: 'estranho@exemplo.com' });
    await new Promise((ok) => setTimeout(ok, 25));
    assert.equal(r.status, 200);
    assert.equal(s.mailer.enviados.length, antes);
    assert.equal((await c.post('/api/admin/entrar', { email: 'estranho@exemplo.com', codigo: '123456' })).status, 401);
  });

  test('mudar as áreas vale na hora (sem esperar a sessão vencer)', async () => {
    const ana = await entrarComo(s, 'ana@exemplo.com');
    const id = (await dono.get('/api/admin/equipe')).json.pessoas.find((p) => p.email === 'ana@exemplo.com').id;
    assert.equal((await ana.get('/api/admin/agendamentos')).status, 403);
    const e = await dono.patch(`/api/admin/equipe/${id}`, { permissoes: ['reunioes'] });
    assert.equal(e.status, 200);
    assert.equal((await ana.get('/api/admin/agendamentos')).status, 200, 'ganhou Reuniões agora');
    assert.equal((await ana.get('/api/admin/crm/painel')).status, 403, 'perdeu o CRM agora');
  });

  test('desativar derruba as sessões; reativar permite entrar de novo; remover apaga', async () => {
    const id = (await dono.get('/api/admin/equipe')).json.pessoas.find((p) => p.email === 'ana@exemplo.com').id;
    const ana = await entrarComo(s, 'ana@exemplo.com');
    assert.equal((await ana.get('/api/admin/sessao')).status, 200);
    assert.equal((await dono.patch(`/api/admin/equipe/${id}`, { ativo: false })).status, 200);
    assert.equal((await ana.get('/api/admin/sessao')).status, 401, 'sessão caiu na hora');
    const c = cliente(s.url);
    const antes = s.mailer.enviados.length;
    await c.post('/api/admin/codigo', { email: 'ana@exemplo.com' });
    await new Promise((ok) => setTimeout(ok, 25));
    assert.equal(s.mailer.enviados.length, antes, 'desativada não recebe código');
    assert.equal((await dono.patch(`/api/admin/equipe/${id}`, { ativo: true })).status, 200);
    const de_novo = await entrarComo(s, 'ana@exemplo.com');
    assert.equal((await de_novo.get('/api/admin/sessao')).status, 200);
    assert.equal((await dono.apagar(`/api/admin/equipe/${id}`)).status, 200);
    assert.equal((await de_novo.get('/api/admin/sessao')).status, 401);
    assert.equal((await dono.apagar(`/api/admin/equipe/${id}`)).status, 404);
  });

  test('acesso total: gerencia membros, mas não cria/edita outro acesso total nem altera a si mesmo', async () => {
    const r = await dono.post('/api/admin/equipe', convite({ email: 'gestora@exemplo.com', nome: 'Gestora', papel: 'admin', funcao: 'gestao', permissoes: [] }));
    assert.equal(r.status, 201);
    assert.deepEqual(r.json.membro.permissoes, ['reunioes', 'meet', 'sdr', 'crm', 'suporte'], 'acesso total enxerga todas as áreas');
    const gestora = await entrarComo(s, 'gestora@exemplo.com');
    assert.equal((await gestora.get('/api/admin/equipe')).status, 200);
    const novo = await gestora.post('/api/admin/equipe', convite({ email: 'beto@exemplo.com', nome: 'Beto', funcao: 'closer' }));
    assert.equal(novo.status, 201, 'pode convidar membro filtrado');
    assert.equal((await gestora.post('/api/admin/equipe', convite({ email: 'outra@exemplo.com', papel: 'admin' }))).status, 403, 'não cria outro acesso total');
    const meuId = r.json.membro.id;
    assert.equal((await gestora.patch(`/api/admin/equipe/${meuId}`, { papel: 'membro', permissoes: ['crm'] })).status, 403, 'não mexe no próprio acesso');
    assert.equal((await gestora.apagar(`/api/admin/equipe/${meuId}`)).status, 403);
    const betoId = novo.json.membro.id;
    assert.equal((await gestora.patch(`/api/admin/equipe/${betoId}`, { papel: 'admin' })).status, 403, 'não promove ninguém a acesso total');
    assert.equal((await dono.patch(`/api/admin/equipe/${betoId}`, { papel: 'admin' })).status, 200, 'o dono promove');
    assert.equal((await gestora.patch(`/api/admin/equipe/${betoId}`, { ativo: false })).status, 403, 'gestora não mexe em outro acesso total');
  });

  test('o dono não existe no banco: ninguém consegue editá-lo ou removê-lo', async () => {
    assert.equal((await dono.patch('/api/admin/equipe/dono', { ativo: false })).status, 422, 'id "dono" nem é um uuid válido');
    const lista = (await dono.get('/api/admin/equipe')).json.pessoas;
    assert.equal(lista.filter((p) => p.papel === 'dono').length, 1);
  });

  test('reenviar convite e falha do e-mail não desfaz o convite', async () => {
    const r = await dono.post('/api/admin/equipe', convite({ email: 'carla@exemplo.com', nome: 'Carla' }));
    s.mailer.falhar = true;
    const novo = await dono.post('/api/admin/equipe', convite({ email: 'davi@exemplo.com', nome: 'Davi' }));
    assert.equal(novo.status, 201);
    assert.equal(novo.json.emailEnviado, false);
    assert.ok((await dono.get('/api/admin/equipe')).json.pessoas.some((p) => p.email === 'davi@exemplo.com'));
    s.mailer.falhar = false;
    const re = await dono.post(`/api/admin/equipe/${r.json.membro.id}/convite`, {});
    assert.equal(re.json.emailEnviado, true);
  });

  test('o nome do convidado é escapado no e-mail (sem HTML injetado)', async () => {
    await dono.post('/api/admin/equipe', convite({ email: 'xss@exemplo.com', nome: '<img src=x onerror=alert(1)>' }));
    const mail = s.mailer.enviados.filter((m) => m.para === 'xss@exemplo.com').at(-1);
    assert.ok(!mail.html.includes('<img src=x'));
    assert.ok(mail.html.includes('&lt;img'));
  });

  test('anfitrião de reunião: só quem tem Reuniões ou Meet', async () => {
    const sala = (await dono.post('/api/admin/salas', {})).json;
    const sem = await dono.post('/api/admin/equipe', convite({ email: 'sala1@exemplo.com', permissoes: ['crm'] }));
    const com = await dono.post('/api/admin/equipe', convite({ email: 'sala2@exemplo.com', permissoes: ['meet'] }));
    assert.equal(sem.status, 201);
    assert.equal(com.status, 201);
    const a = await entrarComo(s, 'sala1@exemplo.com');
    const b = await entrarComo(s, 'sala2@exemplo.com');
    assert.equal((await a.get(`/api/reuniao/${sala.sala}`)).json.anfitriao, false);
    assert.equal((await b.get(`/api/reuniao/${sala.sala}`)).json.anfitriao, true);
    assert.equal((await dono.get(`/api/reuniao/${sala.sala}`)).json.anfitriao, true);
  });
});

