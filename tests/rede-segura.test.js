// Defesa contra SSRF: o servidor não pode ser usado para alcançar a rede interna ao verificar sites de terceiros.
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, test } from 'node:test';
import { baixarHtml, comLimite, ipProibido, lookupSeguro, validarDestino } from '../server/lib/rede-segura.js';

describe('ipProibido', () => {
  test('bloqueia privados, loopback, link-local (metadados de nuvem), CGNAT, multicast e reservados', () => {
    const proibidos = ['0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '127.255.0.9', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '198.18.0.1', '224.0.0.1', '240.0.0.1', '255.255.255.255',
      '::', '::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:169.254.169.254', '64:ff9b::7f00:1', '2002:7f00:1::1', 'não é ip', ''];
    for (const ip of proibidos) assert.equal(ipProibido(ip), true, ip);
  });
  test('libera endereços públicos comuns', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '172.15.0.1', '172.32.0.1', '200.147.35.149', '2606:4700:4700::1111', '2800:3f0:4001:80d::2004', '::ffff:8.8.8.8']) assert.equal(ipProibido(ip), false, ip);
  });
  test('modo teste libera SÓ o loopback, nada mais', () => {
    assert.equal(ipProibido('127.0.0.1', { permitirLoopback: true }), false);
    assert.equal(ipProibido('::1', { permitirLoopback: true }), false);
    for (const ip of ['169.254.169.254', '10.0.0.1', '192.168.0.1', 'fe80::1']) assert.equal(ipProibido(ip, { permitirLoopback: true }), true, ip);
  });
});

describe('validarDestino', () => {
  const ruim = (u, opcoes) => assert.throws(() => validarDestino(new URL(u), opcoes), /destino bloqueado/, u);
  test('esquemas, credenciais, nomes internos, IPs internos e portas estranhas', () => {
    for (const u of ['ftp://exemplo.com/', 'file:///etc/passwd', 'gopher://x/', 'https://user:pass@exemplo.com/', 'http://localhost/', 'http://app.localhost/', 'http://impressora.local/', 'http://db.internal/',
      'http://127.0.0.1/', 'http://[::1]/', 'http://169.254.169.254/latest/meta-data/', 'http://10.0.0.5/', 'http://2130706433/', 'http://0x7f.1/', 'http://017700000001/', 'http://[::ffff:127.0.0.1]/',
      'https://exemplo.com:22/', 'http://exemplo.com:8080/', 'https://exemplo.com:6379/']) ruim(u);
  });
  test('sites normais passam (http, https, portas padrão)', () => {
    for (const u of ['https://exemplo.com.br/', 'http://exemplo.com.br/x?y=1', 'https://exemplo.com:443/', 'http://exemplo.com:80/', 'https://8.8.8.8/']) assert.doesNotThrow(() => validarDestino(new URL(u)), u);
  });
  test('modo teste: loopback com qualquer porta; o resto continua bloqueado', () => {
    assert.doesNotThrow(() => validarDestino(new URL('http://127.0.0.1:34567/'), { permitirLoopback: true }));
    ruim('http://169.254.169.254/', { permitirLoopback: true });
    ruim('http://192.168.0.1:3000/', { permitirLoopback: true });
    ruim('http://exemplo.com:3000/', { permitirLoopback: true });
  });
});

describe('baixarHtml (servidor HTTP real)', () => {
  let servidor;
  let base;
  const t = { ctrl: 0 };
  before(async () => {
    servidor = http.createServer((req, res) => {
      const rotas = {
        '/ok': () => (res.setHeader('Content-Type', 'text/html; charset=utf-8'), res.end('<a href="https://instagram.com/loja">ig</a>')),
        '/redir-ok': () => (res.writeHead(302, { Location: '/ok' }), res.end()),
        '/redir-metadados': () => (res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' }), res.end()),
        '/redir-interno': () => (res.writeHead(302, { Location: 'http://10.0.0.1/admin' }), res.end()),
        '/redir-loop': () => (res.writeHead(302, { Location: '/redir-loop' }), res.end()),
        '/json': () => (res.setHeader('Content-Type', 'application/json'), res.end('{"a":1}')),
        '/gzip': () => (res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'gzip' }), res.end('x')),
        '/404': () => (res.writeHead(404, { 'Content-Type': 'text/html' }), res.end('nada')),
        '/grande': () => (res.setHeader('Content-Type', 'text/html'), res.write('<p>' + 'a'.repeat(50_000)), res.write('b'.repeat(50_000)), res.end('c'.repeat(500_000))),
        '/lento': () => {
          res.setHeader('Content-Type', 'text/html');
          res.write('<p>começo');
          t.ctrl++;
        },
      };
      (rotas[req.url.split('?')[0]] ?? (() => res.end()))();
    });
    await new Promise((ok) => servidor.listen(0, '127.0.0.1', ok));
    base = `http://127.0.0.1:${servidor.address().port}`;
  });
  after(() => {
    servidor.closeAllConnections?.();
    return new Promise((ok) => servidor.close(ok));
  });
  const baixar = (c, o = {}) => baixarHtml(base + c, { permitirLoopback: true, ...o });

  test('em produção (sem a opção de teste) o próprio servidor local é inalcançável', async () => {
    await assert.rejects(baixarHtml(base + '/ok'), /destino bloqueado/);
    await assert.rejects(baixarHtml('http://localhost:1/'), /destino bloqueado/);
  });
  test('baixa HTML e segue redirecionamento normal', async () => {
    assert.match((await baixar('/ok')).html, /instagram\.com\/loja/);
    assert.match((await baixar('/redir-ok')).html, /instagram\.com\/loja/);
  });
  test('redirecionamento para metadados de nuvem ou rede interna é BLOQUEADO, mesmo vindo de site "legítimo"', async () => {
    await assert.rejects(baixar('/redir-metadados'), /destino bloqueado/);
    await assert.rejects(baixar('/redir-interno'), /destino bloqueado/);
  });
  test('laço de redirecionamentos para depois de 3', async () => {
    await assert.rejects(baixar('/redir-loop'), /redirecionamentos demais/);
  });
  test('conteúdo que não é HTML, comprimido ou com erro vira página vazia (sem quebrar)', async () => {
    for (const c of ['/json', '/gzip', '/404']) assert.equal((await baixar(c)).html, '', c);
  });
  test('corta o download no limite de bytes', async () => {
    const r = await baixar('/grande', { maxBytes: 20_000 });
    assert.ok(r.html.length <= 20_000 && r.html.length > 1000);
  });
  test('servidor que "pendura" estoura o tempo', async () => {
    const t0 = Date.now();
    await assert.rejects(baixar('/lento', { timeoutMs: 300 }), /tempo esgotado/);
    assert.ok(Date.now() - t0 < 2000);
  });
  test('DNS que aponta para endereço interno é recusado (rebinding), e a conexão usa o IP conferido', async () => {
    const lookupInterno = (h, o, cb) => cb(null, [{ address: '10.0.0.7', family: 4 }]);
    await assert.rejects(baixarHtml('http://publico.teste/', { lookup: lookupInterno }), /destino bloqueado/);
  });
  test('lookupSeguro filtra endereços proibidos de uma resposta mista e recusa quando só sobram proibidos', async () => {
    const resolve = (lista) => (h, o, cb) => cb(null, lista);
    const chamar = (lookup, o = {}, opcoes = {}) => new Promise((ok) => lookupSeguro(lookup, opcoes)('x.teste', o, (erro, a, f) => ok({ erro, a, f })));
    const misto = resolve([{ address: '10.0.0.7', family: 4 }, { address: '8.8.8.8', family: 4 }, { address: '169.254.169.254', family: 4 }]);
    assert.deepEqual((await chamar(misto, { all: true })).a, [{ address: '8.8.8.8', family: 4 }], 'modo "all" só devolve o público');
    const unico = await chamar(misto, {});
    assert.equal(unico.a, '8.8.8.8');
    assert.equal(unico.f, 4);
    const soInterno = await chamar(resolve([{ address: '10.0.0.7', family: 4 }, { address: '::1', family: 6 }]), { all: true });
    assert.match(soInterno.erro.message, /destino bloqueado/);
    assert.equal((await chamar(resolve([{ address: '127.0.0.1', family: 4 }]), { all: true }, { permitirLoopback: true })).a.length, 1);
    assert.ok((await chamar((h, o, cb) => cb(new Error('ENOTFOUND')), {})).erro.message.includes('ENOTFOUND'), 'erro de DNS é repassado');
  });
  test('URL inválida e esquema perigoso', async () => {
    await assert.rejects(baixarHtml('isto não é url'), /destino bloqueado/);
    await assert.rejects(baixarHtml('file:///etc/passwd'), /destino bloqueado/);
  });
});

describe('comLimite', () => {
  test('nunca passa do limite de tarefas simultâneas e processa tudo', async () => {
    let ativas = 0;
    let pico = 0;
    const feitos = [];
    await comLimite([...Array(25).keys()], 4, async (i) => {
      ativas++;
      pico = Math.max(pico, ativas);
      await new Promise((ok) => setTimeout(ok, 5));
      feitos.push(i);
      ativas--;
    });
    assert.equal(feitos.length, 25);
    assert.ok(pico <= 4 && pico > 1, `pico ${pico}`);
  });
});
