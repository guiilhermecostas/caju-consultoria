// Download de páginas de terceiros (sites de empresas) com defesa contra SSRF: o servidor NUNCA pode ser usado para
// alcançar a rede interna (localhost, 10.x, 192.168.x, metadados de nuvem 169.254.169.254...).
// Defesas: só http/https nas portas 80/443, sem usuário/senha na URL, IP literal conferido, DNS conferido NO MOMENTO da
// conexão (anula DNS rebinding), cada redirecionamento revalidado, tempo e tamanho máximos, sem descompressão.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const FAIXAS_V4 = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];
const FAIXAS_V6 = [['::', 128], ['::1', 128], ['64:ff9b::', 96], ['100::', 64], ['2001::', 32], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]];

function montarLista({ permitirLoopback }) {
  const lista = new net.BlockList();
  for (const [base, bits] of FAIXAS_V4) if (!(permitirLoopback && base === '127.0.0.0')) lista.addSubnet(base, bits, 'ipv4');
  for (const [base, bits] of FAIXAS_V6) if (!(permitirLoopback && base === '::1')) lista.addSubnet(base, bits, 'ipv6');
  return lista;
}
const LISTA = montarLista({ permitirLoopback: false });
const LISTA_TESTE = montarLista({ permitirLoopback: true });

/** true se o IP não deve ser alcançado (privado, loopback, link-local, multicast, reservado...). Lixo também é proibido. */
export function ipProibido(ip, { permitirLoopback = false } = {}) {
  const versao = net.isIP(ip);
  if (!versao) return true;
  return (permitirLoopback ? LISTA_TESTE : LISTA).check(ip, versao === 4 ? 'ipv4' : 'ipv6');
}

const erroBloqueado = (motivo) => Object.assign(new Error(`destino bloqueado: ${motivo}`), { code: 'EDESTINO' });

/** Confere a URL antes de qualquer conexão. Lança se não for seguro. */
export function validarDestino(url, { permitirLoopback = false } = {}) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw erroBloqueado('protocolo');
  if (url.username || url.password) throw erroBloqueado('credenciais na URL');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    if (!(permitirLoopback && (host === 'localhost' || host.endsWith('.localhost')))) throw erroBloqueado('nome interno');
  }
  const literal = net.isIP(host);
  if (literal && ipProibido(host, { permitirLoopback })) throw erroBloqueado('endereço interno');
  const padrao = url.protocol === 'https:' ? '443' : '80';
  const loopback = literal && ipProibido(host) && !ipProibido(host, { permitirLoopback: true });
  if (url.port && url.port !== padrao && !(permitirLoopback && (loopback || host.endsWith('localhost')))) throw erroBloqueado('porta');
}

/** `dns.lookup` que só devolve endereços permitidos. Usado na própria conexão: o IP conferido é o IP usado. */
export const lookupSeguro = (lookup, opcoes) => (host, o, cb) => {
  lookup(host, { ...o, all: true }, (erro, enderecos) => {
    if (erro) return cb(erro);
    const bons = enderecos.filter((a) => !ipProibido(a.address, opcoes));
    if (!bons.length) return cb(erroBloqueado('resolve para endereço interno'));
    if (o.all) return cb(null, bons);
    cb(null, bons[0].address, bons[0].family);
  });
};

function pedir(url, { timeoutMs, maxBytes, lookup, permitirLoopback }) {
  return new Promise((resolve, reject) => {
    const modulo = url.protocol === 'https:' ? https : http;
    let pronto = false;
    const fim = (fn, valor) => {
      if (pronto) return;
      pronto = true;
      clearTimeout(prazo);
      fn(valor);
    };
    const req = modulo.request(
      {
        protocol: url.protocol,
        hostname: url.hostname.replace(/^\[|\]$/g, ''),
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        agent: false,
        lookup: lookupSeguro(lookup, { permitirLoopback }),
        headers: { 'User-Agent': 'CajuSDR/1.0 (verificacao de contatos publicos)', Accept: 'text/html,application/xhtml+xml', 'Accept-Encoding': 'identity' },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          return fim(resolve, { redirecionar: res.headers.location });
        }
        const tipo = String(res.headers['content-type'] ?? '');
        const codificado = res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity';
        if (status !== 200 || !/html/i.test(tipo) || codificado) {
          res.destroy();
          return fim(resolve, { status, html: '' });
        }
        const partes = [];
        let total = 0;
        res.on('data', (c) => {
          total += c.length;
          partes.push(c);
          if (total >= maxBytes) {
            res.destroy(); // já temos o começo da página, que é onde ficam os links
            fim(resolve, { status, html: Buffer.concat(partes).subarray(0, maxBytes).toString('utf8') });
          }
        });
        res.on('end', () => fim(resolve, { status, html: Buffer.concat(partes).toString('utf8') }));
        res.on('error', (e) => fim(reject, e));
        res.on('close', () => fim(resolve, { status, html: Buffer.concat(partes).toString('utf8') }));
      },
    );
    const prazo = setTimeout(() => {
      req.destroy();
      fim(reject, Object.assign(new Error('tempo esgotado'), { code: 'ETIMEOUT' }));
    }, timeoutMs);
    req.on('error', (e) => fim(reject, e));
    req.end();
  });
}

/**
 * Baixa o HTML de uma página pública. Devolve { status, html } (html vazio se não for uma página HTML legível).
 * `permitirLoopback` existe só para testes automáticos (o config ignora essa opção em produção).
 */
export async function baixarHtml(urlInicial, { timeoutMs = 3500, maxBytes = 400_000, maxRedirecionamentos = 3, permitirLoopback = false, lookup = dns.lookup } = {}) {
  let url;
  try {
    url = new URL(urlInicial);
  } catch {
    throw erroBloqueado('URL inválida');
  }
  for (let salto = 0; salto <= maxRedirecionamentos; salto++) {
    validarDestino(url, { permitirLoopback });
    const r = await pedir(url, { timeoutMs, maxBytes, lookup, permitirLoopback });
    if (!r.redirecionar) return r;
    try {
      url = new URL(r.redirecionar, url); // relativo ou absoluto; revalidado na volta do laço
    } catch {
      throw erroBloqueado('redirecionamento inválido');
    }
  }
  throw erroBloqueado('redirecionamentos demais');
}

/** Roda `fn` sobre os itens, no máximo `limite` ao mesmo tempo. Nunca lança: `fn` cuida dos próprios erros. */
export async function comLimite(itens, limite, fn) {
  const fila = [...itens];
  const trabalhadores = Array.from({ length: Math.min(limite, fila.length) }, async () => {
    while (fila.length) await fn(fila.shift());
  });
  await Promise.all(trabalhadores);
}
