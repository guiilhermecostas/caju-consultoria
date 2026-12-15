import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { podeAcessar, podeGerirEquipe } from '../../shared/acesso.js';
import { ErroHttp } from '../lib/erros.js';

export const NOME_COOKIE = 'caju_admin';

/** Respostas da API nunca ficam em cache (agenda precisa estar fresca; admin tem dados pessoais). */
export const semCache = (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
};

/**
 * Defesa contra CSRF, além do cookie SameSite=Strict:
 *  1. escrita só com Content-Type JSON (um <form> de outro site não consegue enviar isso sem pré-verificação CORS);
 *  2. se o navegador informou a origem, ela tem que ser o próprio site.
 */
export const protegerEscrita = (origensExtras = []) =>
  function protegerEscritaMw(req, res, next) {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const origem = req.get('origin');
    let mesmoSite = true;
    if (origem) {
      try {
        const u = new URL(origem);
        mesmoSite = u.host === req.host || origensExtras.includes(u.origin);
      } catch {
        mesmoSite = false;
      }
    } else if (req.get('sec-fetch-site') === 'cross-site') {
      mesmoSite = false;
    }
    if (!mesmoSite) return next(new ErroHttp(403, 'ORIGEM_NEGADA', 'Requisição não permitida.'));
    if (!req.is('application/json')) return next(new ErroHttp(415, 'TIPO_NAO_SUPORTADO', 'Envie os dados em JSON.'));
    next();
  };

/** Limitador por IP. Em produção atrás de proxy, configure TRUST_PROXY para o IP real ser lido. */
export const limitar = (janelaMs, maximo, mensagem = 'Muitas tentativas. Aguarde alguns minutos e tente de novo.') =>
  rateLimit({
    windowMs: janelaMs,
    limit: maximo,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    // Conexão derrubada no meio do pedido chega sem IP: conta numa chave comum em vez de dar erro.
    keyGenerator: (req) => ipKeyGenerator(req.ip ?? req.socket?.remoteAddress ?? 'sem-ip'),
    handler: (req, res) => res.status(429).json({ codigo: 'MUITAS_TENTATIVAS', mensagem }),
  });

/**
 * Igual ao `limitar`, mas a conta é de CADA PESSOA logada (e-mail da sessão), não do endereço de internet. Serve para o que a equipe faz o
 * dia todo (ligações): vários atendentes no mesmo escritório saem pelo MESMO IP, e um limite por IP faria um atrapalhar o outro.
 * Sem sessão (não deveria acontecer aqui) cai no IP.
 */
export const limitarPorPessoa = (janelaMs, maximo, mensagem = 'Muitas tentativas. Aguarde um pouco e tente de novo.') =>
  rateLimit({
    windowMs: janelaMs,
    limit: maximo,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => (req.admin?.email ? `pessoa:${String(req.admin.email).toLowerCase()}` : ipKeyGenerator(req.ip ?? req.socket?.remoteAddress ?? 'sem-ip')),
    handler: (req, res) => res.status(429).json({ codigo: 'MUITAS_TENTATIVAS', mensagem }),
  });

/**
 * Cabeçalhos de um arquivo enviado pela equipe: nunca roda no navegador (sem "adivinhar" o tipo, CSP fechada, sem cache).
 * `disposicao`: 'attachment' (baixar) ou 'inline'.
 */
export const cabecalhosDeArquivo = (res, tipo, nome, tamanho, disposicao) =>
  res.set({
    'Content-Type': tipo,
    'Content-Disposition': `${disposicao}; filename="arquivo"; filename*=UTF-8''${encodeURIComponent(nome).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
    'Content-Length': String(tamanho),
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, no-store',
  });

export const MIN = 60_000;
export const HORA = 60 * MIN;

/** Exige que a pessoa logada (req.admin, já preenchido pela sessão) tenha acesso à área. O navegador esconde o menu, mas quem manda é isto. */
export const exigir = (secao) =>
  function exigirMw(req, res, next) {
    if (!podeAcessar(req.admin, secao)) return next(new ErroHttp(403, 'SEM_PERMISSAO', 'Você não tem acesso a esta área.'));
    next();
  };

/** Vale para quem tem acesso a PELO MENOS UMA das áreas (recursos usados por mais de uma aba, como as ligações). */
export const exigirUma = (...secoes) =>
  function exigirUmaMw(req, res, next) {
    if (!secoes.some((s) => podeAcessar(req.admin, s))) return next(new ErroHttp(403, 'SEM_PERMISSAO', 'Você não tem acesso a esta área.'));
    next();
  };

/** Só dono e quem tem acesso total (gerenciar equipe, conectar/desconectar o WhatsApp). */
/** Só o administrador principal (dono): usado no que mede outras pessoas. */
export function exigirDono(req, res, next) {
  if (req.admin?.papel !== 'dono') return next(new ErroHttp(403, 'SEM_PERMISSAO', 'Só o administrador principal pode ver isto.'));
  next();
}

export function exigirGestor(req, res, next) {
  if (!podeGerirEquipe(req.admin)) return next(new ErroHttp(403, 'SEM_PERMISSAO', 'Só quem tem acesso total pode fazer isto.'));
  next();
}
