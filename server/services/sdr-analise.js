// SDR: transforma o que a IA devolve (e o HTML dos sites) em sinais comerciais: Instagram, site próprio, WhatsApp.
// Funções puras (sem rede, sem relógio): fáceis de testar. Nada daqui confia no texto de terceiros:
// só passam adiante usuários/números que casam com formatos estritos, e os links são montados por nós.
import { createHash } from 'node:crypto';
import { normalizarHorarios } from '../../shared/funcionamento.js';
import { normalizarCnpj } from '../../shared/sdr.js';
import { emailValido, limpar } from '../lib/validacao.js';
import { formatarTelefone, numeroParaLigar } from '../../shared/ligacao.js';

const LISTAS = {
  'rede-social': ['instagram.com', 'facebook.com', 'fb.com', 'fb.me', 'twitter.com', 'x.com', 'tiktok.com', 'youtube.com', 'youtu.be', 'linkedin.com', 'pinterest.com', 'kwai.com', 'threads.net'],
  agregador: ['linktr.ee', 'beacons.ai', 'bio.site', 'taplink.cc', 'campsite.bio', 'linkin.bio', 'lnk.bio', 'solo.to', 'allmylinks.com', 'abre.ai', 'wa.me', 'whatsapp.com'],
  terceiro: ['ifood.com.br', 'rappi.com.br', 'tripadvisor.com', 'tripadvisor.com.br', 'booking.com', 'airbnb.com', 'doctoralia.com.br', 'google.com', 'goo.gl', 'g.page', 'business.site', 'olx.com.br', 'mercadolivre.com.br', 'shopee.com.br', 'guiamais.com.br', 'apontador.com.br', 'anota.ai', 'cardapioweb.com', 'yelp.com', 'telelistas.net', 'trinks.com', 'booksy.com'],
};
const doDominio = (host, dominio) => host === dominio || host.endsWith(`.${dominio}`);

// Caminhos do Instagram que NÃO são perfis.
const RESERVADOS_IG = new Set(['p', 'reel', 'reels', 'tv', 'stories', 'explore', 'accounts', 'direct', 'about', 'share', 'web', 'legal', 'privacy', 'developer', 'directory', 'challenge', 'oauth', 'embed', 'static', 'press', 'api', 'ads', 'business', 'download', 'locations', 'tags']);
const USUARIO_IG = /^(?!\.)[A-Za-z0-9._]{1,30}$/;

const usuarioDoCaminho = (caminho) => {
  const [primeiro] = caminho.split('/').filter(Boolean);
  const u = (primeiro ?? '').replace(/^@/, '');
  return USUARIO_IG.test(u) && !RESERVADOS_IG.has(u.toLowerCase()) && !/\.(php|html?|js|css|png|jpe?g|svg|ico)$/i.test(u) ? u : null;
};

/** Normaliza para dígitos com DDI. Aceita só 10 a 15 dígitos; número brasileiro sem 55 ganha 55. */
export function numeroWhatsapp(bruto) {
  let d = String(bruto ?? '').replace(/\D/g, '');
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  return /^\d{12,15}$/.test(d) ? d : null;
}
const linkWhatsapp = (digitos) => `https://wa.me/${digitos}`;

/** Telefone do Google → { texto, digitos, celular }. Celular brasileiro = 11 dígitos com 9 depois do DDD. */
export function analisarTelefone(place) {
  const internacional = String(place.internationalPhoneNumber ?? '');
  const digitos = internacional.replace(/\D/g, '');
  const texto = limpar(String(place.nationalPhoneNumber ?? internacional)).slice(0, 30);
  if (!digitos && !texto) return null;
  const br = digitos.startsWith('55') ? digitos.slice(2) : '';
  const celular = br.length === 11 && br[2] === '9';
  return { texto, digitos: digitos.slice(0, 15), celular };
}

/** O campo "site" do Google, classificado. Muita empresa pequena coloca ali o Instagram ou um Linktree. */
export function analisarSite(websiteUri) {
  let u;
  try {
    u = new URL(String(websiteUri ?? '').trim());
  } catch {
    return { tipo: 'nenhum', url: null };
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return { tipo: 'nenhum', url: null };
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const resultado = { tipo: 'proprio', url: u.href.length <= 300 ? u.href : u.origin };
  for (const [tipo, dominios] of Object.entries(LISTAS)) {
    if (!dominios.some((d) => doDominio(host, d))) continue;
    resultado.tipo = tipo;
    resultado.url = null; // não é o site da empresa: não oferecemos como tal
    if (doDominio(host, 'instagram.com')) resultado.instagram = usuarioDoCaminho(u.pathname);
    if (doDominio(host, 'wa.me') || doDominio(host, 'whatsapp.com')) {
      resultado.whatsapp = numeroWhatsapp(u.pathname.split('/').filter(Boolean)[0]) ?? numeroWhatsapp(u.searchParams.get('phone'));
    }
    break;
  }
  return resultado;
}

const RE_INSTAGRAM = /(?:https?:)?\/\/(?:www\.)?instagram\.com\/(@?[A-Za-z0-9._]{1,30})(?![A-Za-z0-9._])/gi;
const RE_WHATSAPP = /(?:wa\.me\/\+?|(?:api|web)\.whatsapp\.com\/send\/?\?(?:[^"'\s<>]*?&(?:amp;)?)?phone=\+?|whatsapp:\/\/send\?(?:[^"'\s<>]*?&(?:amp;)?)?phone=\+?)(\d{10,15})/gi;

/** Procura links de Instagram e WhatsApp dentro do HTML de um site. */
export function contatosDoHtml(html) {
  const texto = String(html ?? '');
  let instagram = null;
  for (const m of texto.matchAll(RE_INSTAGRAM)) {
    instagram = usuarioDoCaminho(m[1]);
    if (instagram) break;
  }
  let whatsapp = null;
  for (const m of texto.matchAll(RE_WHATSAPP)) {
    whatsapp = numeroWhatsapp(m[1]);
    if (whatsapp) break;
  }
  return { instagram, whatsapp, cnpj: cnpjDoHtml(texto), telefone: telefoneDoHtml(texto), email: emailDoHtml(texto) };
}

const RE_MAILTO = /href\s*=\s*["']mailto:([^"'?#\s]{5,254})/gi;
const RE_EMAIL_VISIVEL = /(?<![\w.+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}(?![\w-])/g;
// Endereços que aparecem em páginas mas não são o contato da empresa (modelos de site, imagens "foto@2x.png", rastreadores, exemplos, sistemas).
const EMAIL_LIXO = /(@(example|exemplo|domain|dominio|email|seuemail|seudominio|sentry|wixpress|sentry-next\.wixpress|godaddy|squarespace|wordpress)\.|@[^@]*\.(png|jpe?g|gif|webp|svg|css|js)$|^(no-?reply|nao-?responda|donotreply|usuario|user|nome|name|seu-?nome|email|test|teste)@)/i;

/**
 * E-mail que o próprio site divulga: link `mailto:` primeiro, depois endereço escrito no texto da página. Só devolve endereço de formato
 * válido e que não seja de modelo/exemplo/rastreador (lixo vira null). Resultado em minúsculas.
 */
export function emailDoHtml(html) {
  const texto = String(html ?? '');
  const candidatos = [];
  for (const m of texto.matchAll(RE_MAILTO)) {
    try {
      candidatos.push(decodeURIComponent(m[1]));
    } catch {
      /* mailto malformado: ignora */
    }
  }
  candidatos.push(...(texto.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ').match(RE_EMAIL_VISIVEL) ?? []));
  for (const c of candidatos) {
    if (EMAIL_LIXO.test(c)) continue;
    const ok = emailValido(c);
    if (ok) return ok;
  }
  return null;
}

const RE_TEL_LINK = /href\s*=\s*["']tel:([^"']{8,30})["']/gi;
const RE_TEL_ROTULADO = /(?:telefone|fone|tel|whats(?:app)?|celular|cel|contato|ligue)\b[^0-9]{0,20}((?:\+?55[\s.-]?)?\(?\d{2}\)?[\s.-]?9?\d{4}[\s.-]?\d{4})(?!\d)/gi;
const RE_TEL_FORMATADO = /(?<![\d])\(\d{2}\)\s?9?\d{4}-\d{4}(?!\d)/g;

/**
 * Telefone brasileiro que o próprio site divulga: link `tel:` primeiro, depois número escrito junto de "Telefone/WhatsApp/Contato…",
 * depois qualquer "(11) 3333-4444". Só devolve número que dá para ligar (DDD existente, celular ou fixo): lixo vira null.
 * Resultado: dígitos com 55 (ex.: "551133334444") ou null.
 */
export function telefoneDoHtml(html) {
  const texto = String(html ?? '');
  for (const m of texto.matchAll(RE_TEL_LINK)) {
    const n = numeroParaLigar(m[1].replace(/%20|%2B/gi, (x) => (x === '%2B' || x === '%2b' ? '+' : ' ')));
    if (n) return n.digitos;
  }
  const visivel = texto.replace(/<[^>]*>/g, ' ');
  for (const re of [RE_TEL_ROTULADO, RE_TEL_FORMATADO]) {
    for (const m of visivel.matchAll(re)) {
      const n = numeroParaLigar(m[1] ?? m[0]);
      if (n) return n.digitos;
    }
  }
  return null;
}

const RE_LINK = /<a\b[^>]*?\shref\s*=\s*["']([^"'\s][^"']*)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi;
const PAGINA_COM_CNPJ = /(privacidade|politica|termos|contato|fale-?conosco|sobre|quem-?somos|institucional|trocas|lgpd|atendimento|empresa)/i;
const ARQUIVO = /\.(pdf|jpe?g|png|gif|webp|svg|zip|mp4|css|js|xml|ico)(\?|$)/i;

/**
 * Links do próprio site onde costuma estar o CNPJ no rodapé/institucional (política de privacidade, termos, contato, sobre…).
 * Só o MESMO site (sem www), só http(s), sem arquivos, sem a própria página; no máximo `max`. A ordem do HTML é mantida.
 */
export function paginasParaCnpj(html, baseUrl, max = 3) {
  let base;
  try {
    base = new URL(baseUrl);
  } catch {
    return [];
  }
  const host = (u) => u.hostname.toLowerCase().replace(/^www\./, '');
  const achadas = [];
  const vistas = new Set([`${host(base)}${base.pathname.replace(/\/+$/, '')}`]);
  for (const m of String(html ?? '').matchAll(RE_LINK)) {
    let u;
    try {
      u = new URL(m[1].trim(), base);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || host(u) !== host(base) || ARQUIVO.test(u.pathname)) continue;
    const alvo = `${u.pathname} ${m[2].replace(/<[^>]*>/g, ' ')}`;
    if (!PAGINA_COM_CNPJ.test(alvo)) continue;
    const chave = `${host(u)}${u.pathname.replace(/\/+$/, '')}`;
    if (vistas.has(chave)) continue;
    vistas.add(chave);
    u.hash = '';
    achadas.push(u.href);
    if (achadas.length >= max) break;
  }
  return achadas;
}

const RE_CNPJ_FORMATADO = /(?<![\d./-])\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}(?![\d])/g;
const RE_CNPJ_ROTULADO = /cnpj[^0-9]{0,25}(\d{14})(?!\d)/gi;

/** Primeiro CNPJ válido (dígitos verificadores conferem) escrito no HTML, formatado ou logo depois da palavra "CNPJ". */
export function cnpjDoHtml(html) {
  const texto = String(html ?? '').replace(/<[^>]*>/g, ' '); // só o texto visível: não confunde com atributos
  for (const re of [RE_CNPJ_FORMATADO, RE_CNPJ_ROTULADO]) {
    for (const m of texto.matchAll(re)) {
      const ok = normalizarCnpj(m[1] ?? m[0]);
      if (ok) return ok;
    }
  }
  return null;
}

const SEM_VALOR = new Set(['ltda', 'eireli', 'epp', 'mei', 'sociedade', 'comercio', 'servicos', 'industria', 'empresa', 'grupo', 'brasil', 'para', 'dos', 'das', 'barbearia', 'barber', 'salao', 'clinica', 'studio', 'estudio', 'loja', 'restaurante', 'padaria', 'academia', 'oficina', 'mecanica', 'pet', 'shop', 'estetica', 'odontologica', 'odontologia', 'beleza', 'cabelo', 'cabeleireiro', 'center', 'centro', 'consultorio', 'imobiliaria', 'advocacia', 'escritorio', 'cafe', 'bar', 'pizzaria', 'lanchonete', 'hamburgueria']);
const palavras = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !SEM_VALOR.has(t));

/** O nome da empresa e a razão social/nome fantasia dividem alguma palavra "de verdade" (sem Ltda, ME, "barbearia" etc.)? */
export function nomesCompativeis(nome, ...outros) {
  const base = new Set(palavras(nome));
  return outros.some((o) => palavras(o).some((t) => base.has(t)));
}

const urlGoogleFicha = (v) => {
  try {
    const u = new URL(String(v ?? '').trim());
    const h = u.hostname.toLowerCase().replace(/^www\./, '');
    const ok = u.protocol === 'https:' && !u.username && !u.password && ((h === 'google.com' || h.endsWith('.google.com') || h === 'google.com.br') && /^\/maps/.test(u.pathname) || h === 'maps.app.goo.gl' || h === 'g.page' || h === 'goo.gl' && /^\/maps/.test(u.pathname));
    return ok ? u.href.slice(0, 500) : null;
  } catch {
    return null;
  }
};

const txt = (v, max) => limpar(String(v ?? '')).slice(0, max);
const numero = (v, min, max) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null);

/** Junta o que foi achado dentro do site (Instagram / WhatsApp confirmado) ao que já se sabia. */
export function aplicarContatosDoSite(empresa, { instagram, whatsapp, telefone = null, email = null }) {
  if (email && !empresa.email) empresa.email = email; // o e-mail que o próprio site da empresa divulga
  if (instagram && !empresa.instagram.tem) empresa.instagram = { tem: true, usuario: instagram, url: `https://www.instagram.com/${instagram}/`, fonte: 'site', seguidores: null };
  if (whatsapp && empresa.whatsapp.nivel !== 'confirmado') empresa.whatsapp = { tem: true, nivel: 'confirmado', link: linkWhatsapp(whatsapp), fonte: 'site' };
  if (telefone && !empresa.telefone) {
    // A IA não achou telefone, mas o site da empresa divulga um: vale (veio do próprio site, formato validado).
    empresa.telefone = analisarTelefone({ nationalPhoneNumber: formatarTelefone(telefone), internationalPhoneNumber: `+${telefone}` });
    if (empresa.telefone?.celular && empresa.whatsapp.nivel === 'nenhum') empresa.whatsapp = { tem: true, nivel: 'provavel', link: linkWhatsapp(telefone), fonte: 'telefone' };
  }
  empresa.verificacao = 'completa';
}

/* ───────── busca inteligente (Claude): o texto vem de uma IA lendo a web, então passa pelos MESMOS formatos estritos ───────── */

const ehEndereco = (v) => /^(https?:\/\/|(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+\/)/i.test(v);
const comEsquema = (v) => (/^https?:\/\//i.test(v) ? v : `https://${v}`);

/** "@usuario", "usuario" ou URL do Instagram → usuário válido, ou null. */
function instagramDaIa(valor) {
  const s = String(valor ?? '').trim();
  if (!s) return null;
  if (ehEndereco(s)) return analisarSite(comEsquema(s)).instagram ?? null;
  return usuarioDoCaminho(s);
}

/** Link seguro vindo da IA: só http(s), sem usuário/senha. */
const urlDaIa = (v) => analisarSite(comEsquema(String(v ?? '').trim())).tipo === 'nenhum' ? null : comEsquema(String(v).trim()).slice(0, 500);

/**
 * Google Meu Negócio: ON só com a ficha provada (link do Google Maps / g.page que a própria pesquisa na web viu);
 * OFF quando a IA procurou o nome com a cidade e não achou; sem isso, "desconhecido" (nunca chutamos ON).
 */
function statusGoogle(item, urlVista) {
  const url = urlGoogleFicha(item.google_url);
  if (item.google_perfil === true && url && urlVista(url)) return { status: 'on', url };
  if (item.google_perfil === false) return { status: 'off', url: null };
  return { status: 'desconhecido', url: null };
}

/** CNPJ que a IA disse ter visto (só vale se os dígitos verificadores conferem). */
export const cnpjDaIa = (item) => normalizarCnpj(item.cnpj);

/** Item da IA → empresa pronta para a tela (todos os campos higienizados). */
export function montarEmpresaIa(item, { urlVista = () => true } = {}) {
  const site = item.site ? analisarSite(comEsquema(item.site)) : { tipo: 'nenhum', url: null };
  const usuario = instagramDaIa(item.instagram) ?? site.instagram ?? null;

  const digitosTel = String(item.telefone ?? '').replace(/\D/g, '');
  const numeroTel = numeroWhatsapp(digitosTel);
  const telefone = item.telefone ? analisarTelefone({ nationalPhoneNumber: item.telefone, internationalPhoneNumber: numeroTel ? `+${numeroTel}` : '' }) : null;

  const brutoZap = String(item.whatsapp ?? '').trim();
  const numeroZap = ehEndereco(brutoZap) ? analisarSite(comEsquema(brutoZap)).whatsapp : numeroWhatsapp(brutoZap);

  const nome = txt(item.nome, 120);
  const endereco = txt(item.endereco, 200) || null;
  const empresa = {
    id: `ia-${createHash('sha1').update(`${nome.toLowerCase()}|${(endereco ?? '').toLowerCase()}`).digest('hex').slice(0, 16)}`,
    nome,
    categoria: txt(item.categoria, 60) || null,
    endereco,
    telefone,
    nota: null,
    avaliacoes: null,
    site: { tipo: site.tipo, url: site.url },
    instagram: usuario ? { tem: true, usuario, url: `https://www.instagram.com/${usuario}/`, fonte: 'ia', seguidores: item.seguidores ?? null } : { tem: false, usuario: null, url: null, fonte: null, seguidores: null },
    whatsapp: { tem: false, nivel: 'nenhum', link: null, fonte: null },
    verificacao: site.tipo === 'proprio' ? 'pendente' : 'completa',
    origem: 'ia',
    horarios: normalizarHorarios(item.horarios), // dias da semana no formato estrito, ou null se a pesquisa não achou
    registro: null, // preenchido depois, com a consulta ao CNPJ (sdr.js)
    google: statusGoogle(item, urlVista),
    observacao: txt(item.observacao, 240) || null,
    evidencias: (item.fontes ?? []).map(urlDaIa).filter(Boolean).slice(0, 3),
  };
  if (empresa.google.status === 'on') {
    empresa.nota = item.nota ?? null;
    empresa.avaliacoes = item.avaliacoes ?? null;
  }
  if (numeroZap) empresa.whatsapp = { tem: true, nivel: 'confirmado', link: linkWhatsapp(numeroZap), fonte: 'ia' };
  else if (telefone?.celular) empresa.whatsapp = { tem: true, nivel: 'provavel', link: linkWhatsapp(telefone.digitos), fonte: 'telefone' };
  return empresa;
}

/* ───────── Google Maps (Apify): dados estruturados de um fornecedor, mas ainda assim passam pelos mesmos formatos estritos ───────── */

const DIA_MAPS = { segunda: 'seg', terca: 'ter', quarta: 'qua', quinta: 'qui', sexta: 'sex', sabado: 'sab', domingo: 'dom', monday: 'seg', tuesday: 'ter', wednesday: 'qua', thursday: 'qui', friday: 'sex', saturday: 'sab', sunday: 'dom' };
const semAcento = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** "9", "9:30", "9 AM", "6 PM" → minutos desde a meia-noite (ou null). `meridiano` herdado quando só o outro lado o traz. */
function minutosDoMaps(texto, meridianoPadrao = null) {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(texto.trim());
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  const mer = m[3] ?? meridianoPadrao;
  if (min > 59 || h > 24) return null;
  if (mer) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (mer === 'pm' ? 12 : 0);
  }
  return h * 60 + min;
}

/** Um dia do Maps ("10:00 to 20:00", "9 AM to 6 PM", "Fechado", "Open 24 hours") → "HH:MM-HH:MM[,…]" | "fechado" | "24h" | null. */
function diaDoMaps(bruto) {
  const t = semAcento(bruto).replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!t) return null;
  if (/fechad|closed/.test(t)) return 'fechado';
  if (/24\s*(horas|hours|h)\b/.test(t)) return '24h';
  const faixas = [];
  for (const parte of t.split(',')) {
    const m = /^\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*(?:to|a|as|ate|-|–|—)\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*$/.exec(parte);
    if (!m) return null; // formato que não conhecemos: melhor "não sei" do que chutar
    const merFim = /(am|pm)$/.exec(m[2])?.[1] ?? null;
    let ini = minutosDoMaps(m[1], /(am|pm)$/.exec(m[1])?.[1] ?? merFim);
    let fim = minutosDoMaps(m[2]);
    if (ini == null || fim == null) return null;
    if (!/(am|pm)$/.test(m[1]) && merFim === 'pm' && ini > fim) ini -= 12 * 60; // "9 to 6 PM": 9h da manhã
    if (fim === 0 && ini > 0) fim = 24 * 60; // fecha à meia-noite
    if (ini === fim || ini < 0 || fim > 24 * 60) return null;
    const hh = (n) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
    faixas.push(`${hh(ini)}-${hh(fim)}`);
  }
  return faixas.length && faixas.length <= 4 ? faixas.join(',') : null;
}

/** `openingHours` do Maps (lista de { day, hours } em português ou inglês) → semana no formato estrito do SDR, ou null. */
export function horariosDoMaps(lista) {
  if (!Array.isArray(lista)) return null;
  const semana = {};
  for (const item of lista.slice(0, 14)) {
    const dia = DIA_MAPS[semAcento(item?.day).split(/[-\s]/)[0]];
    if (dia) semana[dia] = diaDoMaps(item.hours);
  }
  return normalizarHorarios(semana);
}

/** Por que um lugar do Maps não serve para prospectar: 'fechada' | 'anuncio' | null. */
export const motivoDeDescarteMaps = (item) => (item.permanentlyClosed === true || item.temporarilyClosed === true ? 'fechada' : item.isAdvertisement === true ? 'anuncio' : null);

/** Lugar do Maps → empresa pronta para a tela (mesmo formato da busca do Claude). null se faltar o nome. */
export function montarEmpresaMaps(item) {
  const nome = txt(item.title, 120);
  if (!nome) return null;
  const endereco = txt(item.address, 200) || null;
  const site = item.website ? analisarSite(item.website) : { tipo: 'nenhum', url: null };
  const usuario = site.instagram ?? null; // o Maps só tem o que a empresa pôs no campo "site"; o resto vem do site dela ou do Claude

  const ligavel = numeroParaLigar(item.phoneUnformatted ?? item.phone);
  const telefone = ligavel
    ? analisarTelefone({ nationalPhoneNumber: formatarTelefone(ligavel.digitos), internationalPhoneNumber: `+${ligavel.digitos}` })
    : item.phone || item.phoneUnformatted
      ? analisarTelefone({ nationalPhoneNumber: String(item.phone ?? ''), internationalPhoneNumber: String(item.phoneUnformatted ?? '') })
      : null;
  const numeroZap = site.whatsapp ?? null;

  const empresa = {
    id: `maps-${createHash('sha1').update(String(item.placeId || `${nome.toLowerCase()}|${(endereco ?? '').toLowerCase()}`)).digest('hex').slice(0, 16)}`,
    nome,
    categoria: txt(item.categoryName ?? item.categories?.[0], 60) || null,
    endereco,
    telefone,
    nota: numero(item.totalScore, 0, 5),
    avaliacoes: Number.isInteger(item.reviewsCount) ? numero(item.reviewsCount, 0, 10_000_000) : null,
    site: { tipo: site.tipo, url: site.url },
    instagram: usuario ? { tem: true, usuario, url: `https://www.instagram.com/${usuario}/`, fonte: 'maps', seguidores: null } : { tem: false, usuario: null, url: null, fonte: null, seguidores: null },
    whatsapp: { tem: false, nivel: 'nenhum', link: null, fonte: null },
    verificacao: site.tipo === 'proprio' ? 'pendente' : 'completa',
    origem: 'maps',
    horarios: horariosDoMaps(item.openingHours),
    registro: null,
    google: { status: 'on', url: urlGoogleFicha(item.url) }, // está no Maps: a ficha existe
    observacao: null,
    evidencias: [urlGoogleFicha(item.url)].filter(Boolean),
  };
  if (numeroZap) empresa.whatsapp = { tem: true, nivel: 'confirmado', link: linkWhatsapp(numeroZap), fonte: 'maps' };
  else if (telefone?.celular) empresa.whatsapp = { tem: true, nivel: 'provavel', link: linkWhatsapp(telefone.digitos), fonte: 'telefone' };
  return empresa;
}

/* ───────── duas fontes juntas: a mesma empresa vinda do Maps e do Claude vira UMA ficha com o melhor de cada ───────── */

const chaveNome = (n) => semAcento(n).replace(/[^a-z0-9]+/g, '');
const digitosTelefone = (e) => {
  const d = String(e.telefone?.digitos ?? '');
  return d.length >= 10 ? d.slice(-10) : null; // compara os 10 últimos dígitos (ignora o 55 do país)
};

/** Duas fichas são a mesma empresa? Conservador (juntar errado é pior que repetir): telefone igual, Instagram igual ou nome igual. */
export function mesmaEmpresa(a, b) {
  const ta = digitosTelefone(a);
  if (ta && ta === digitosTelefone(b)) return true;
  if (a.instagram?.tem && b.instagram?.tem && a.instagram.usuario.toLowerCase() === b.instagram.usuario.toLowerCase()) return true;
  const na = chaveNome(a.nome);
  return na.length >= 4 && na === chaveNome(b.nome);
}

const NIVEL_ZAP = { nenhum: 0, provavel: 1, confirmado: 2 };
const PESO_SITE = { proprio: 4, terceiro: 3, agregador: 2, 'rede-social': 1, nenhum: 0 };

/**
 * Funde a ficha do Maps (`m`: dado estruturado: telefone, nota, avaliações, horário) com a do Claude (`c`: Instagram, seguidores, WhatsApp).
 * Cada campo fica com o valor mais completo; nenhum campo é inventado. Devolve uma ficha nova (as originais não mudam).
 */
export function mesclarEmpresas(m, c) {
  const site = (PESO_SITE[c.site.tipo] ?? 0) > (PESO_SITE[m.site.tipo] ?? 0) ? c.site : m.site;
  const instagram = !m.instagram.tem ? c.instagram : m.instagram.usuario.toLowerCase() === c.instagram.usuario?.toLowerCase() && c.instagram.seguidores != null && m.instagram.seguidores == null ? { ...m.instagram, seguidores: c.instagram.seguidores } : m.instagram;
  const whatsapp = (NIVEL_ZAP[c.whatsapp.nivel] ?? 0) > (NIVEL_ZAP[m.whatsapp.nivel] ?? 0) ? c.whatsapp : m.whatsapp;
  return {
    ...m,
    categoria: m.categoria ?? c.categoria,
    endereco: m.endereco ?? c.endereco,
    telefone: m.telefone ?? c.telefone,
    email: m.email ?? c.email,
    nota: m.nota ?? c.nota,
    avaliacoes: m.avaliacoes ?? c.avaliacoes,
    site,
    instagram,
    whatsapp,
    verificacao: site.tipo === 'proprio' ? 'pendente' : 'completa',
    origem: 'ia+maps',
    horarios: m.horarios ?? c.horarios,
    google: m.google.status === 'on' ? m.google : c.google,
    observacao: c.observacao ?? m.observacao,
    evidencias: [...new Set([...m.evidencias, ...c.evidencias])].slice(0, 5),
  };
}
