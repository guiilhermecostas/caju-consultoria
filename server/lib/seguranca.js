import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export const sha256 = (valor) => createHash('sha256').update(valor).digest('hex');

// HMAC com segredo do servidor: quem vazar o banco não consegue testar códigos offline.
export const hmac = (segredo, valor) => createHmac('sha256', segredo).update(valor).digest('hex');

// Token da sessão do admin (vai no cookie). 256 bits. No banco só fica o SHA-256 dele.
export const novoToken = () => randomBytes(32).toString('base64url');

// Código de 6 dígitos, sorteado com gerador criptográfico.
export const novoCodigo = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

export function iguais(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

export function lerCookie(cabecalho, nome) {
  if (!cabecalho) return null;
  for (const parte of cabecalho.split(';')) {
    const i = parte.indexOf('=');
    if (i > 0 && parte.slice(0, i).trim() === nome) {
      try {
        return decodeURIComponent(parte.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

// Escapa texto para uso dentro de HTML de e-mail.
export const escaparHtml = (v) =>
  String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
