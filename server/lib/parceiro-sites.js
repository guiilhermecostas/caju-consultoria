// Cliente da API de sites do parceiro (criar o site a partir do Instagram, acompanhar o job e publicar).
// Regras de segurança:
//  · a chave (PAINEL_SITES_API_KEY) só existe no servidor e só vai no cabeçalho Authorization; nunca em log, erro ou resposta da nossa API;
//  · nunca segue redirecionamento (a chave não pode ir parar em outro endereço);
//  · tudo que volta do parceiro é DADO não confiável: o identificador do site e do job passam por formato estrito e o endereço publicado
//    precisa ser https, sem usuário/senha, num domínio da lista permitida (o link que vai ao cliente não pode apontar para qualquer lugar);
//  · tempo máximo em cada chamada e no total; resposta com tamanho limitado.
import { ErroHttp } from './erros.js';

const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;
const JOB = /^[A-Za-z0-9_-]{3,80}$/;
const USUARIO_INSTAGRAM = /^[A-Za-z0-9._]{1,30}$/;
const NOME_LINK = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_RESPOSTA = 1_000_000;
const PRAZO_CHAMADA_MS = 45_000; // POST /publish pode levar cerca de 1 minuto no parceiro, mas a resposta de cada chamada não deve passar disto
const PRAZO_PUBLICAR_MS = 150_000;

/** Falha do parceiro. `tipo`: config | autenticacao | rede | recusou | invalido | prazo. Nunca carrega a chave. */
export class ErroSites extends Error {
  constructor(tipo, mensagem, status = 0) {
    super(mensagem);
    this.name = 'ErroSites';
    this.tipo = tipo;
    this.status = status;
  }
}

const limpar = (t, max = 160) => String(t ?? '').replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** Endereço do site publicado aceito (https, sem credenciais, domínio permitido) ou null. */
export function urlDoSite(bruto, dominios = ['vercel.app']) {
  let u;
  try {
    u = new URL(String(bruto ?? ''));
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  if (!dominios.some((d) => host === d || host.endsWith(`.${d}`))) return null;
  if (!/^[a-z0-9.-]+$/.test(host)) return null;
  const href = `https://${host}${u.pathname === '/' ? '' : u.pathname}`;
  return href.length <= 300 ? href : null;
}

/** "Studio Bela Ação" → "studio-bela-acao" (só o que o parceiro aceita no nome do link). */
export function nomeDoLink(nome, sufixo) {
  const base = String(nome ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
    .replace(/-+$/g, '');
  const s = String(sufixo ?? '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10);
  const junto = [base || 'site', s].filter(Boolean).join('-');
  return NOME_LINK.test(junto) ? junto : `site-${s || 'novo'}`;
}

/**
 * @param baseUrl  ex.: https://sinaiscertos-sistema.vercel.app/api/v1 (em produção precisa ser https)
 * @param chave    a chave do parceiro
 * @param dominios domínios em que o site publicado pode estar
 * @param esperar  (ms) => Promise: troca do setTimeout, para os testes não esperarem de verdade
 */
export function criarClienteSites({ baseUrl, chave, dominios = ['vercel.app'], fetchFn = fetch, esperar = (ms) => new Promise((ok) => setTimeout(ok, ms)), relogio = () => Date.now() }) {
  const base = String(baseUrl ?? '').replace(/\/+$/, '');
  const configurado = !!chave && /^https?:\/\//.test(base);

  async function chamar(metodo, caminho, corpo, prazoMs = PRAZO_CHAMADA_MS) {
    if (!configurado) throw new ErroSites('config', 'O gerador de sites do parceiro não está configurado.');
    let r;
    try {
      r = await fetchFn(`${base}${caminho}`, {
        method: metodo,
        headers: { Authorization: `Bearer ${chave}`, Accept: 'application/json', ...(corpo !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(prazoMs),
      });
    } catch (e) {
      throw new ErroSites(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'prazo' : 'rede', 'Não consegui falar com o gerador de sites.');
    }
    let texto = '';
    try {
      texto = (await r.text()).slice(0, MAX_RESPOSTA);
    } catch {
      throw new ErroSites('rede', 'A resposta do gerador de sites foi interrompida.', r.status);
    }
    let json = null;
    try {
      json = JSON.parse(texto);
    } catch {
      /* resposta que não é JSON: tratada abaixo */
    }
    if (r.status === 401 || r.status === 403) throw new ErroSites('autenticacao', 'O gerador de sites recusou a chave de acesso.', r.status);
    if (!r.ok) {
      const detalhe = limpar(typeof json?.error === 'string' ? json.error : json?.error?.message).split(chave).join('***'); // se o parceiro repetir a chave na mensagem, ela não vaza
      throw new ErroSites(r.status >= 500 ? 'rede' : 'recusou', detalhe || `O gerador de sites respondeu ${r.status}.`, r.status);
    }
    if (json === null || typeof json !== 'object') throw new ErroSites('invalido', 'O gerador de sites respondeu algo que não entendi.', r.status);
    return json;
  }

  /** Inicia a criação do site a partir do perfil do Instagram. Devolve o identificador do job. */
  async function criarPorLink({ usuario, whatsapp, bio }) {
    if (!USUARIO_INSTAGRAM.test(String(usuario ?? ''))) throw new ErroSites('invalido', 'Usuário de Instagram inválido.');
    const corpo = { url: `https://www.instagram.com/${usuario}/`, template: 'auto' };
    if (whatsapp) corpo.whatsapp = limpar(whatsapp, 30);
    if (bio) corpo.bio = limpar(bio, 600);
    const j = await chamar('POST', '/sites/from-link', corpo);
    if (!JOB.test(String(j.job ?? ''))) throw new ErroSites('invalido', 'O gerador de sites não devolveu o número do pedido.');
    return j.job;
  }

  async function consultarJob(id) {
    if (!JOB.test(String(id ?? ''))) throw new ErroSites('invalido', 'Número de pedido inválido.');
    const j = await chamar('GET', `/jobs/${encodeURIComponent(id)}`);
    const slug = j.result?.slug;
    return { pronto: j.done === true, erro: j.error ? limpar(j.error) : null, slug: SLUG.test(String(slug ?? '')) ? slug : null };
  }

  /** Espera o job terminar (consulta a cada `intervaloMs`, até `prazoMs`) e devolve o slug do site. */
  async function aguardarSite(id, { intervaloMs = 4_000, prazoMs = 420_000 } = {}) {
    const limite = relogio() + prazoMs;
    let falhasSeguidas = 0;
    for (;;) {
      await esperar(intervaloMs);
      try {
        const s = await consultarJob(id);
        falhasSeguidas = 0;
        if (s.pronto) {
          if (s.erro) throw new ErroSites('recusou', `O gerador não conseguiu montar o site: ${s.erro}`);
          if (!s.slug) throw new ErroSites('invalido', 'O gerador terminou, mas não informou o site criado.');
          return s.slug;
        }
      } catch (e) {
        if (!(e instanceof ErroSites) || ['autenticacao', 'config', 'recusou', 'invalido'].includes(e.tipo) || (falhasSeguidas += 1) >= 3) throw e; // falha passageira de rede: tenta de novo
      }
      if (relogio() >= limite) throw new ErroSites('prazo', 'O gerador de sites demorou demais.');
    }
  }

  /** Publica e devolve o endereço público (validado). */
  async function publicar(slug, nome) {
    if (!SLUG.test(String(slug ?? ''))) throw new ErroSites('invalido', 'Identificador de site inválido.');
    if (!NOME_LINK.test(String(nome ?? '')) || nome.length > 60) throw new ErroSites('invalido', 'Nome de link inválido.');
    const j = await chamar('POST', `/sites/${encodeURIComponent(slug)}/publish`, { name: nome }, PRAZO_PUBLICAR_MS);
    const url = urlDoSite(j.url, dominios);
    if (!url) throw new ErroSites('invalido', 'O endereço do site publicado não é um endereço aceito.');
    return url;
  }

  return { configurado, criarPorLink, consultarJob, aguardarSite, publicar };
}

/** Traduz a falha do parceiro para o que a tela pode mostrar (sem detalhe técnico e sem a chave). */
export function erroSitesParaHttp(e) {
  if (!(e instanceof ErroSites)) return e;
  if (e.tipo === 'config') return new ErroHttp(503, 'SITES_NAO_CONFIGURADO', 'O gerador de sites do parceiro ainda não está configurado no servidor (PAINEL_SITES_API_KEY).');
  if (e.tipo === 'autenticacao') return new ErroHttp(502, 'SITES_CHAVE_RECUSADA', 'O gerador de sites recusou a chave de acesso. Confira a PAINEL_SITES_API_KEY no servidor.');
  return new ErroHttp(502, 'SITES_FALHOU', 'O gerador de sites não respondeu como esperado.');
}
