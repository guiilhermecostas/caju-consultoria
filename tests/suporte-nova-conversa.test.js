// "+" do Suporte: abrir conversa pelo número e mandar "Opa" (HTTP real, WhatsApp falso).
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { entrarComo, subir } from './ajuda.js';
import { esperar, whatsappFalso } from './zap-falso.js';

describe('Suporte: nova conversa pelo número', () => {
  let s;
  let f;
  let dono;
  before(async () => {
    f = whatsappFalso();
    s = await subir({ agora: new Date().toISOString(), whatsappDeps: f.deps, configExtra: { WHATSAPP_ABERTURAS_POR_DIA: '3', WHATSAPP_ENVIOS_POR_MINUTO: '50' } });
    dono = await entrarComo(s);
    await dono.post('/api/admin/equipe', { email: 'semzap@exemplo.com', nome: 'Sem Zap', papel: 'membro', funcao: 'sdr', permissoes: ['crm'] });
  });
  after(() => s.fechar());
  const abrir = (numero) => dono.post('/api/admin/suporte/conversas', { numero });

  test('com o WhatsApp desligado: 409', async () => {
    assert.equal((await abrir('(11) 98888-7777')).status, 409);
  });

  test('conectado: abre a conversa, manda "Opa" e ela aparece na lista', async () => {
    await dono.post('/api/admin/suporte/conectar', {});
    await esperar(() => f.atual());
    f.estadoAuth.registered = true;
    f.atual().user = { id: '5511999990000:7@s.whatsapp.net', name: 'Caju' };
    f.atual().emitir('connection.update', { connection: 'open' });
    const r = await abrir('(11) 98888-7777');
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.deepEqual(r.json, { id: '5511988887777-s', enviada: true, jaExistia: false });
    const env = f.atual().enviados.at(-1);
    assert.deepEqual([env.jid, env.text], ['5511988887777@s.whatsapp.net', 'Opa']);
    const lista = (await dono.get('/api/admin/suporte/conversas')).json.conversas;
    assert.equal(lista[0].id, '5511988887777-s');
    assert.equal(lista[0].ultima.texto, 'Opa');
    assert.equal(lista[0].ultima.deMim, true);
  });

  test('número que já tem conversa (mesmo escrito de outro jeito, sem o 9): só abre, não manda de novo', async () => {
    const antes = f.atual().enviados.length;
    for (const n of ['11988887777', '+55 11 98888-7777', '5511988887777', '(11) 8888-7777']) {
      const r = await abrir(n);
      assert.equal(r.status, 200, n);
      assert.deepEqual(r.json, { id: '5511988887777-s', enviada: false, jaExistia: true }, n);
    }
    assert.equal(f.atual().enviados.length, antes, 'nenhum "Opa" repetido');
  });

  test('número que não serve é recusado (422) sem mandar nada', async () => {
    const antes = f.atual().enviados.length;
    for (const n of ['', '123', '(10) 98888-7777', '+1 415 555 2671', '0800 123 4567', 'abc', '11 1234']) assert.equal((await abrir(n)).status, 422, `"${n}"`);
    assert.equal((await dono.post('/api/admin/suporte/conversas', { numero: '11988886666', texto: 'outra coisa' })).status, 422, 'o texto não vem do navegador');
    assert.equal(f.atual().enviados.length, antes);
  });

  test('número sem WhatsApp: 422 e nada vira conversa', async () => {
    f.atual().onWhatsApp = async () => [{ jid: '5511977770000@s.whatsapp.net', exists: false }];
    const r = await abrir('(11) 97777-0000');
    assert.equal(r.status, 422);
    assert.equal((await dono.get('/api/admin/suporte/conversas')).json.conversas.some((c) => c.id.startsWith('5511977770000')), false);
    f.atual().onWhatsApp = async (n) => [{ jid: `${n}@s.whatsapp.net`, exists: true }];
  });

  test('teto diário de conversas novas e quem não tem a área Suporte', async () => {
    assert.equal((await abrir('(11) 97777-1111')).status, 201);
    assert.equal((await abrir('(11) 97777-2222')).status, 201);
    const topo = await abrir('(11) 97777-3333'); // a 1ª (98888-7777) + 2 = 3 hoje
    assert.equal(topo.status, 429);
    assert.equal(topo.json.codigo ?? topo.json.erro?.codigo, 'LIMITE_DIARIO');
    const semArea = await entrarComo(s, 'semzap@exemplo.com');
    assert.equal((await semArea.post('/api/admin/suporte/conversas', { numero: '(11) 97777-4444' })).status, 403);
  });
});
