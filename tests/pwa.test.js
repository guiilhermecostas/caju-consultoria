// App instalável do painel (PWA): manifest, ícones, página sem conexão, e o service worker rodando de verdade num ambiente de teste.
// O que mais importa: o service worker NUNCA guarda nem intercepta dados (API, WebSocket, salas) e só guarda arquivos com hash.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { after, before, describe, test } from 'node:test';
import { subir } from './ajuda.js';

const raiz = fileURLToPath(new URL('../', import.meta.url));
const dist = join(raiz, 'dist');
const temBuild = existsSync(join(dist, 'admin', 'sw.js'));

describe('arquivos do app (fonte)', () => {
  const manifesto = JSON.parse(readFileSync(join(raiz, 'public/admin/manifest.webmanifest'), 'utf8'));

  test('manifest: abre como app, no escopo do painel, em português', () => {
    assert.equal(manifesto.display, 'standalone');
    assert.equal(manifesto.scope, '/admin/');
    assert.ok(manifesto.start_url.startsWith(manifesto.scope));
    assert.equal(manifesto.id, '/admin/');
    assert.equal(manifesto.lang, 'pt-BR');
    assert.ok(manifesto.name && manifesto.short_name.length <= 12);
    assert.match(manifesto.theme_color, /^#[0-9a-f]{6}$/i);
    assert.match(manifesto.background_color, /^#[0-9a-f]{6}$/i);
  });

  test('manifest: ícones 192 e 512 (any) e 512 maskable existem e têm o tamanho declarado', () => {
    const ok = (src, w) => {
      const b = readFileSync(join(raiz, 'public', src));
      assert.equal(b.subarray(1, 4).toString(), 'PNG', src);
      assert.equal(b.readUInt32BE(16), w, `${src} largura`);
      assert.equal(b.readUInt32BE(20), w, `${src} altura`);
    };
    const por = (proposito, tam) => manifesto.icons.find((i) => i.purpose === proposito && i.sizes === `${tam}x${tam}`);
    for (const [proposito, tam] of [['any', 192], ['any', 512], ['maskable', 512]]) {
      const i = por(proposito, tam);
      assert.ok(i, `${proposito} ${tam}`);
      assert.equal(i.type, 'image/png');
      ok(i.src, tam);
    }
    ok('/admin/icones/apple-touch-icon.png', 180);
  });

  test('manifest: atalhos apontam para áreas que existem e ficam dentro do escopo', async () => {
    const { IDS_AREAS } = await import('../shared/navegacao.js');
    assert.ok(manifesto.shortcuts.length >= 3 && manifesto.shortcuts.length <= 5);
    for (const a of manifesto.shortcuts) {
      assert.ok(a.url.startsWith('/admin/#'), a.url);
      assert.ok(IDS_AREAS.includes(a.url.split('#')[1]), a.url);
    }
  });

  test('página do painel liga o manifest e os ícones do iPhone; o site público não é app', () => {
    const adm = readFileSync(join(raiz, 'admin/index.html'), 'utf8');
    assert.match(adm, /<link rel="manifest" href="\/admin\/manifest\.webmanifest">/);
    assert.match(adm, /rel="apple-touch-icon" href="\/admin\/icones\/apple-touch-icon\.png"/);
    assert.match(adm, /name="apple-mobile-web-app-capable" content="yes"/);
    assert.match(adm, /name="theme-color"/);
    assert.match(adm, /viewport-fit=cover/);
    assert.doesNotMatch(readFileSync(join(raiz, 'index.html'), 'utf8'), /manifest\.webmanifest/);
  });

  test('página sem conexão não usa script na página (CSP) e leva de volta ao painel', () => {
    const h = readFileSync(join(raiz, 'public/admin/offline.html'), 'utf8');
    assert.doesNotMatch(h, /<script(?![^>]*\bsrc=)/);
    assert.match(h, /href="\/admin\/"/);
    assert.match(readFileSync(join(raiz, 'public/admin/offline.js'), 'utf8'), /online/);
  });
});

// No navegador, fetch do próprio site devolve resposta do tipo 'basic' (o Response do Node diz 'default').
const mesmoSite = (resposta) => Object.defineProperty(resposta, 'type', { value: 'basic' });

/** Roda o sw.js de verdade (vm) com um Cache API e um fetch de mentira. */
function montarSw() {
  const ouvintes = {};
  const caches_ = new Map(); // nome → Map(url → Response)
  const chave = (r) => new URL(typeof r === 'string' ? r : r.url, 'https://painel.teste').href; // a Cache API resolve caminhos relativos
  const abrir = (nome) => {
    if (!caches_.has(nome)) caches_.set(nome, new Map());
    const m = caches_.get(nome);
    return {
      match: async (r) => m.get(chave(r))?.clone(),
      put: async (r, resp) => void m.set(chave(r), resp),
      keys: async () => [...m.keys()].map((url) => ({ url })),
      delete: async (r) => m.delete(chave(r)),
      addAll: async (urls) => { for (const u of urls) m.set(new URL(u, 'https://painel.teste').href, new Response(`arquivo ${u}`)); },
    };
  };
  const caches = {
    open: async (n) => abrir(n),
    keys: async () => [...caches_.keys()],
    delete: async (n) => caches_.delete(n),
    match: async (r) => { for (const m of caches_.values()) if (m.has(chave(r))) return m.get(chave(r)).clone(); },
  };
  const estado = { pedidos: [], rede: async (p) => mesmoSite(new Response(`rede ${p.url}`, { status: 200 })), pulou: false, claim: false, preload: 0 };
  const self = {
    location: { origin: 'https://painel.teste' },
    addEventListener: (nome, f) => (ouvintes[nome] = f),
    skipWaiting: () => (estado.pulou = true),
    clients: { claim: async () => (estado.claim = true) },
    registration: { navigationPreload: { enable: async () => estado.preload++ } },
  };
  const fetch = async (p) => { estado.pedidos.push(p.url); return estado.rede(p); };
  runInNewContext(readFileSync(join(raiz, 'admin/sw.js'), 'utf8'), { self, caches, fetch, URL, Response });
  const evento = (url, { method = 'GET', mode = 'no-cors' } = {}) => {
    const e = { request: { method, url: new URL(url, 'https://painel.teste').href, mode }, preloadResponse: Promise.resolve(undefined), resposta: undefined };
    e.respondWith = (p) => (e.resposta = Promise.resolve(p));
    ouvintes.fetch(e);
    return e;
  };
  const esperaEvento = async (nome) => { let p; ouvintes[nome]({ waitUntil: (x) => (p = x) }); await p; };
  return { estado, caches_, evento, esperaEvento, ouvintes };
}

describe('service worker (sw.js)', () => {
  test('o que NÃO é arquivo do app passa direto pela rede: API, WebSocket, salas, link curto, escrita e outros sites', () => {
    const sw = montarSw();
    for (const [url, op] of [
      ['/api/admin/crm/leads'], ['/api/admin/me'], ['/ws/reuniao/abc'], ['/reuniao/abc'], ['/l/Ab3'], ['/logo.png'], ['https://sdk.twilio.com/x.js'],
      ['/assets/admin-ABC.js', { method: 'POST' }], ['/api/admin/crm/leads', { method: 'PATCH' }], ['/api/admin/sair', { method: 'DELETE' }],
    ]) {
      assert.equal(sw.evento(url, op).resposta, undefined, `${op?.method ?? 'GET'} ${url} não pode ser interceptado`);
    }
  });

  test('instalar guarda só a página sem conexão, o script e o ícone dela', async () => {
    const sw = montarSw();
    await sw.esperaEvento('install');
    const [nome, itens] = [...sw.caches_.entries()][0];
    assert.match(nome, /^caju-admin-app-/);
    assert.deepEqual([...itens.keys()].map((u) => new URL(u).pathname).sort(), ['/admin/icones/icone-192.png', '/admin/offline.html', '/admin/offline.js']);
  });

  test('abrir o painel: rede primeiro e NADA é guardado; sem internet cai na página sem conexão', async () => {
    const sw = montarSw();
    await sw.esperaEvento('install');
    const online = await sw.evento('/admin/', { mode: 'navigate' }).resposta;
    assert.equal(await online.text(), 'rede https://painel.teste/admin/');
    assert.equal([...sw.caches_.keys()].some((n) => n === 'caju-admin-arquivos'), false, 'página do painel não pode ser guardada');
    sw.estado.rede = async () => { throw new TypeError('sem rede'); };
    const off = await sw.evento('/admin/', { mode: 'navigate' }).resposta;
    assert.equal(await off.text(), 'arquivo /admin/offline.html');
  });

  test('usa a pré-carga de navegação quando o navegador tem', async () => {
    const sw = montarSw();
    const e = { request: { method: 'GET', url: 'https://painel.teste/admin/', mode: 'navigate' }, preloadResponse: Promise.resolve(new Response('pré-carga')) };
    e.respondWith = (p) => (e.resposta = Promise.resolve(p));
    sw.ouvintes.fetch(e);
    assert.equal(await (await e.resposta).text(), 'pré-carga');
    assert.equal(sw.estado.pedidos.length, 0);
  });

  test('a página sem conexão e o ícone dela abrem sem internet', async () => {
    const sw = montarSw();
    await sw.esperaEvento('install');
    sw.estado.rede = async () => { throw new TypeError('sem rede'); };
    assert.equal(await (await sw.evento('/admin/offline.js').resposta).text(), 'arquivo /admin/offline.js');
    assert.equal(await (await sw.evento('/admin/icones/icone-192.png').resposta).text(), 'arquivo /admin/icones/icone-192.png');
  });

  test('arquivos com hash em /assets: 1ª vez rede, depois do cache; erro e redirecionamento não são guardados', async () => {
    const sw = montarSw();
    const a = '/assets/admin-DLNXtYpJ.js';
    assert.equal(await (await sw.evento(a).resposta).text(), `rede https://painel.teste${a}`);
    assert.equal(await (await sw.evento(a).resposta).text(), `rede https://painel.teste${a}`);
    assert.equal(sw.estado.pedidos.length, 1, 'segunda vez sai do cache, sem rede');
    sw.estado.rede = async () => mesmoSite(new Response('não achei', { status: 404 }));
    await sw.evento('/assets/sumiu.js').resposta;
    await sw.evento('/assets/sumiu.js').resposta;
    assert.equal(sw.estado.pedidos.length, 3, '404 não é guardado');
  });

  test('o cache de arquivos tem teto (120): os mais antigos saem', async () => {
    const sw = montarSw();
    for (let i = 0; i < 130; i++) await sw.evento(`/assets/f-${i}.js`).resposta;
    const guardados = sw.caches_.get('caju-admin-arquivos');
    assert.equal(guardados.size, 120);
    assert.equal(guardados.has('https://painel.teste/assets/f-0.js'), false);
    assert.equal(guardados.has('https://painel.teste/assets/f-129.js'), true);
  });

  test('ativar apaga versões antigas da página sem conexão, mantém os arquivos, liga a pré-carga e assume as abas', async () => {
    const sw = montarSw();
    sw.caches_.set('caju-admin-app-antigo', new Map());
    sw.caches_.set('caju-admin-arquivos', new Map([['x', new Response('y')]]));
    sw.caches_.set('outro-site', new Map());
    await sw.esperaEvento('install');
    await sw.esperaEvento('activate');
    const nomes = [...sw.caches_.keys()];
    assert.ok(!nomes.includes('caju-admin-app-antigo'));
    assert.ok(nomes.includes('caju-admin-arquivos') && nomes.includes('outro-site'));
    assert.equal(sw.estado.claim, true);
    assert.equal(sw.estado.preload, 1);
  });

  test('só troca de versão quando a página pede (não interrompe uma ligação sozinha)', async () => {
    const sw = montarSw();
    await sw.esperaEvento('install');
    assert.equal(sw.estado.pulou, false, 'instalar não pula a espera');
    sw.ouvintes.message({ data: 'qualquer coisa' });
    assert.equal(sw.estado.pulou, false);
    sw.ouvintes.message({ data: 'PULAR_ESPERA' });
    assert.equal(sw.estado.pulou, true);
  });
});

describe('app servido em produção (dist/)', { skip: !temBuild && 'rode "npm run build" antes' }, () => {
  let s;
  before(async () => (s = await subir({ pastaSite: dist })));
  after(() => s?.fechar());
  const get = (c) => fetch(s.url + c, { redirect: 'manual' });

  test('/admin leva para /admin/ (o app vive nesse escopo), mantendo a consulta; /admin/ entrega o painel', async () => {
    const r = await get('/admin?x=1');
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), '/admin/?x=1');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal((await get('/admin')).headers.get('location'), '/admin/');
    const p = await get('/admin/');
    assert.equal(p.status, 200);
    assert.match(await p.text(), /manifest\.webmanifest/);
  });

  test('manifest sai com o tipo certo e é o mesmo do código', async () => {
    const r = await get('/admin/manifest.webmanifest');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /application\/manifest\+json/);
    assert.equal((await r.json()).scope, '/admin/');
  });

  test('ícones e página sem conexão são servidos', async () => {
    for (const [c, tipo] of [['/admin/icones/icone-192.png', /image\/png/], ['/admin/icones/icone-512.png', /image\/png/], ['/admin/icones/icone-maskable-512.png', /image\/png/], ['/admin/icones/apple-touch-icon.png', /image\/png/], ['/admin/offline.html', /text\/html/], ['/admin/offline.js', /javascript/]]) {
      const r = await get(c);
      assert.equal(r.status, 200, c);
      assert.match(r.headers.get('content-type'), tipo, c);
    }
  });

  test('sw.js: JavaScript, com versão do build (não o texto-modelo) e nunca preso em cache', async () => {
    const r = await get('/admin/sw.js');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /javascript/);
    assert.match(r.headers.get('cache-control'), /no-store|no-cache/);
    const t = await r.text();
    assert.match(t, /const VERSAO = '[0-9a-f]{12}'/);
    assert.doesNotMatch(t, /__VERSAO__/);
  });

  test('CSP continua fechada (nada de script inline, nada de outros sites) e o painel segue fora do Google', async () => {
    const r = await get('/admin/');
    const csp = r.headers.get('content-security-policy');
    assert.match(csp, /script-src 'self'(;|$)/);
    assert.doesNotMatch(csp.match(/script-src[^;]*/)[0], /unsafe/);
    assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
  });

  test('o site público e a sala de reunião não ganham service worker nem manifest', async () => {
    assert.doesNotMatch(await (await get('/')).text(), /manifest|serviceWorker/);
    assert.doesNotMatch(await (await get('/reuniao/' + 'a'.repeat(43))).text(), /manifest\.webmanifest/);
  });
});
