// Lê uma página da web (HTML) e devolve só texto: título, descrição e o corpo sem scripts, estilos nem marcações.
// Função pura. O que sai daqui é tratado como dado NÃO confiável por quem usa (vai ao Claude delimitado, nunca como ordem).

const ENTIDADES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&nbsp;': ' ', '&ndash;': '–', '&mdash;': '—', '&hellip;': '…' };
const decodificar = (t) => t.replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp|ndash|mdash|hellip);/g, (m) => ENTIDADES[m]).replace(/&#(\d{2,5});/g, (m, n) => (+n >= 32 && +n < 65_536 ? String.fromCodePoint(+n) : ' '));
const controle = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const compacto = (t) => decodificar(t).replace(controle, ' ').replace(/\s+/g, ' ').trim();

const meta = (html, chave) => {
  const m = new RegExp(`<meta[^>]+(?:property|name)=["']${chave}["'][^>]*>`, 'i').exec(html);
  if (!m) return '';
  const c = /content=(?:"([^"]*)"|'([^']*)')/i.exec(m[0]);
  return compacto(c?.[1] ?? c?.[2] ?? '');
};

/** @returns { titulo, descricao, texto } (texto limitado a `maxChars`) */
export function lerPagina(html, { maxChars = 12_000 } = {}) {
  const bruto = String(html ?? '');
  const titulo = meta(bruto, 'og:title') || compacto(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(bruto)?.[1] ?? '');
  const descricao = meta(bruto, 'og:description') || meta(bruto, 'description');
  const corpo = bruto
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg|iframe|head)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|br|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const texto = compacto(corpo.replace(/\n+/g, ' ')).slice(0, maxChars);
  return { titulo: titulo.slice(0, 200), descricao: descricao.slice(0, 600), texto };
}
