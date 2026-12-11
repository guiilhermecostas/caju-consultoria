// Credenciais TURN da Cloudflare: chamada correta, cache, higienização, queda graciosa e nada de segredo vazando.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { carregarConfig } from '../server/config.js';
import { criarProvedorIce } from '../server/services/ice.js';
import { ADMIN, configTeste } from './ajuda.js';

const CHAVE = 'd380778808f40bd65d748b4890a28301';
const TOKEN = 'token-secreto-de-teste-que-nunca-pode-vazar';
const cfg = () => configTeste({ CLOUDFLARE_TURN_KEY_ID: CHAVE, CLOUDFLARE_TURN_API_TOKEN: TOKEN });
const resposta = { iceServers: [{ urls: ['stun:stun.cloudflare.com:3478', 'turn:turn.cloudflare.com:3478?transport=udp', 'turns:turn.cloudflare.com:5349?transport=tcp'], username: 'u-temp', credential: 'c-temp' }] };
const ok = (corpo) => async () => ({ ok: true, status: 200, json: async () => corpo });

describe('provedor de ICE', () => {
  test('sem Cloudflare: só STUN (e TURN próprio se configurado)', async () => {
    const p = criarProvedorIce({ config: configTeste() });
    const [s] = await p.obter();
    assert.ok(s.urls[0].startsWith('stun:'));
    const proprio = criarProvedorIce({ config: configTeste({ TURN_URL: 'turn:meu.exemplo:3478', TURN_USERNAME: 'a', TURN_CREDENTIAL: 'b' }) });
    assert.equal((await proprio.obter()).length, 2);
  });

  test('chama a Cloudflare do jeito certo, devolve o TURN e reaproveita por 1 h', async () => {
    const chamadas = [];
    const t = { agora: new Date('2026-12-10T15:00:00Z') };
    const p = criarProvedorIce({ config: cfg(), relogio: () => t.agora, fetchFn: async (url, o) => (chamadas.push({ url, o }), ok(resposta)()) });
    const [a, b] = await Promise.all([p.obter(), p.obter()]);
    assert.deepEqual(a, b);
    assert.equal(chamadas.length, 1, 'chamadas simultâneas compartilham uma só ida à Cloudflare');
    assert.equal(chamadas[0].url, `https://rtc.live.cloudflare.com/v1/turn/keys/${CHAVE}/credentials/generate-ice-servers`);
    assert.equal(chamadas[0].o.method, 'POST');
    assert.equal(chamadas[0].o.headers.Authorization, `Bearer ${TOKEN}`);
    assert.deepEqual(JSON.parse(chamadas[0].o.body), { ttl: 43200 });
    assert.ok(a[0].urls.some((u) => u.startsWith('turns:')));
    assert.equal(a[0].username, 'u-temp');
    assert.ok(!JSON.stringify(a).includes(TOKEN), 'a chave da Cloudflare nunca vai para o navegador');
    await p.obter();
    assert.equal(chamadas.length, 1, 'dentro de 1 h usa o cache');
    t.agora = new Date('2026-12-10T16:00:01Z');
    await p.obter();
    assert.equal(chamadas.length, 2, 'depois de 1 h gera de novo');
  });

  test('Cloudflare fora do ar ou resposta estranha: cai para STUN, tenta de novo em 1 min, sem logar a chave', async () => {
    const logs = [];
    const t = { agora: new Date('2026-12-10T15:00:00Z') };
    let n = 0;
    const respostas = [{ ok: false, status: 500, json: async () => ({}) }, { ok: true, status: 200, json: async () => ({ iceServers: [{ urls: ['javascript:alert(1)'] }] }) }, { ok: true, status: 200, json: async () => resposta }];
    const p = criarProvedorIce({ config: cfg(), relogio: () => t.agora, log: { error: (m) => logs.push(m) }, fetchFn: async () => respostas[n++] });
    assert.ok((await p.obter())[0].urls[0].startsWith('stun:'));
    await p.obter();
    assert.equal(n, 1, 'não insiste a cada entrada');
    t.agora = new Date(+t.agora + 61_000);
    assert.ok((await p.obter())[0].urls[0].startsWith('stun:'), 'resposta com esquema inválido é descartada');
    t.agora = new Date(+t.agora + 61_000);
    assert.ok((await p.obter())[0].urls.some((u) => u.startsWith('turn:')), 'quando volta, usa o TURN');
    assert.equal(logs.length, 2);
    assert.ok(!logs.join(' ').includes(TOKEN));
  });

  test('config: chave mal formada é recusada; token é obrigatório junto', () => {
    assert.throws(() => configTeste({ CLOUDFLARE_TURN_KEY_ID: '../../x', CLOUDFLARE_TURN_API_TOKEN: 'a' }), /CLOUDFLARE_TURN_KEY_ID inválido/);
    assert.throws(() => configTeste({ CLOUDFLARE_TURN_KEY_ID: CHAVE }), /CLOUDFLARE_TURN_API_TOKEN/);
    assert.equal(carregarConfig({ NODE_ENV: 'test', ADMIN_EMAIL: ADMIN, SESSION_SECRET: 'x'.repeat(40) }).reuniao.cloudflare, null);
  });
});
