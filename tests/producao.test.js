// Serve o dist/ de verdade (como em produção) e confere rotas, cabeçalhos e que nenhum segredo foi parar no site.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, test } from 'node:test';
import { subir } from './ajuda.js';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const temBuild = existsSync(join(dist, 'index.html'));

describe('site em produção (dist/)', { skip: !temBuild && 'rode "npm run build" antes' }, () => {
  let s;
  before(async () => (s = await subir({ pastaSite: dist })));
  after(() => s?.fechar());
  const get = (c, h) => fetch(s.url + c, { headers: h, redirect: 'manual' });

  test('/ entrega o site com CSP e sem cache velho', async () => {
    const r = await get('/');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/html/);
    assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal(r.headers.get('cache-control'), 'no-cache');
    assert.match(await r.text(), /Agende sua conversa/);
  });

  test('/admin leva para /admin/ e o painel é entregue sem cache e fora do Google', async () => {
    const ir = await get('/admin');
    assert.equal(ir.status, 302);
    assert.equal(ir.headers.get('location'), '/admin/');
    const r = await get('/admin/');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.match(await r.text(), /Painel/);
  });

  test('/reuniao/<token> entrega a página da sala (sem cache, fora do Google, com câmera/microfone liberados só para o próprio site)', async () => {
    const r = await get('/reuniao/' + 'a'.repeat(43));
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.match(r.headers.get('permissions-policy'), /camera=\(self\)/);
    assert.match(r.headers.get('permissions-policy'), /microphone=\(self\)/);
    assert.match(r.headers.get('content-security-policy'), /connect-src 'self' ws:\/\/127\.0\.0\.1:5173/);
    assert.match(await r.text(), /Pronto para/);
  });

  test('/assinar/<token> entrega a página de assinatura do contrato (sem cache, fora do Google, sem referrer, câmera só para o próprio site)', async () => {
    const r = await get('/assinar/' + 'a'.repeat(43));
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
    assert.match(r.headers.get('permissions-policy'), /camera=\(self\)/);
    const html = await r.text();
    assert.match(html, /data-tela="leitura"/);
    assert.match(html, /name="robots" content="noindex, nofollow"/);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/, 'a política de segurança não aceita script dentro da página');
  });

  test('arquivos com hash no nome são cacheados por 1 ano', async () => {
    const html = await (await get('/')).text();
    const js = html.match(/src="(\/assets\/[^"]+\.js)"/)[1];
    const r = await get(js);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('cache-control'), /max-age=31536000, immutable/);
  });

  test('robots.txt esconde /admin e /api', async () => {
    const t = await (await get('/robots.txt')).text();
    assert.match(t, /Disallow: \/admin/);
    assert.match(t, /Disallow: \/api\//);
    assert.match(t, /Disallow: \/assinar\//);
  });

  test('não expõe arquivos do projeto (.env, package.json, server/) nem aceita path traversal', async () => {
    for (const c of ['/.env', '/package.json', '/server/index.js', '/../.env', '/%2e%2e/.env', '/..%2f.env', '/supabase/migrations/0001_agenda.sql', '/assets/../../.env']) {
      const r = await get(c);
      const corpo = await r.text();
      assert.ok(r.status === 404 || r.status === 400 || r.status === 403, `${c} → ${r.status}`);
      assert.ok(!/SESSION_SECRET|RESEND_API_KEY|create table/i.test(corpo), c);
    }
  });

  test('página inexistente → 404 em texto', async () => {
    const r = await get('/nao-existe');
    assert.equal(r.status, 404);
  });

  test('NENHUM segredo no código enviado ao navegador (dist/)', () => {
    const proibidos = [/re_[A-Za-z0-9_]{20,}/, /sbp_[a-f0-9]{30,}/, /service_role/i, /SESSION_SECRET/, /RESEND_API_KEY/, /SUPABASE_/];
    const varrer = (pasta) => {
      for (const nome of readdirSync(pasta)) {
        const caminho = join(pasta, nome);
        if (statSync(caminho).isDirectory()) varrer(caminho);
        else if (/\.(js|css|html|txt|map)$/.test(nome)) {
          const conteudo = readFileSync(caminho, 'utf8');
          for (const p of proibidos) assert.ok(!p.test(conteudo), `${p} encontrado em ${caminho}`);
        }
      }
    };
    varrer(dist);
  });
});
