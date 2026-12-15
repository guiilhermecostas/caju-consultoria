// Cifra o texto das conversas do WhatsApp antes de ir para o banco (AES-256-GCM, chave derivada por HKDF do SESSION_SECRET).
// O banco do Supabase é compartilhado com outro sistema: quem enxergar a tabela vê só texto ilegível.
// O "rótulo" (conversa + mensagem) entra como dado autenticado: um texto copiado para outra linha não decifra.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const PREFIXO = 'v1.';
const VERSAO_BYTES = 1; // 1º byte do formato binário (áudios): deixa trocar o formato depois sem adivinhar

// `dominio` separa as chaves: o que se cifra para um fim (conversas, documentos do contrato) nunca decifra com a chave do outro.
export function criarCofre(segredo, dominio = 'caju-zap-mensagens-v1') {
  const chave = Buffer.from(hkdfSync('sha256', Buffer.from(segredo, 'utf8'), Buffer.from(dominio), Buffer.from('aes-256-gcm'), 32));

  return {
    cifrar(texto, rotulo) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', chave, iv);
      c.setAAD(Buffer.from(rotulo));
      const dados = Buffer.concat([c.update(String(texto), 'utf8'), c.final()]);
      return PREFIXO + Buffer.concat([iv, c.getAuthTag(), dados]).toString('base64url');
    },
    /** Mesma cifra para BYTES (áudios das conversas): devolve um Buffer `versão | iv | tag | dados`, pronto para uma coluna bytea. */
    cifrarBytes(bytes, rotulo) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', chave, iv);
      c.setAAD(Buffer.from(rotulo));
      const dados = Buffer.concat([c.update(bytes), c.final()]);
      return Buffer.concat([Buffer.from([VERSAO_BYTES]), iv, c.getAuthTag(), dados]);
    },
    /** Devolve os bytes, ou null se não forem legíveis (segredo trocado, linha adulterada ou copiada para outra mensagem). */
    decifrarBytes(valor, rotulo) {
      try {
        const bytes = Buffer.from(valor);
        if (bytes.length < 30 || bytes[0] !== VERSAO_BYTES) return null;
        const d = createDecipheriv('aes-256-gcm', chave, bytes.subarray(1, 13));
        d.setAAD(Buffer.from(rotulo));
        d.setAuthTag(bytes.subarray(13, 29));
        return Buffer.concat([d.update(bytes.subarray(29)), d.final()]);
      } catch {
        return null;
      }
    },
    /** Devolve o texto, ou null se o valor não for legível (segredo trocado, linha adulterada ou copiada). */
    decifrar(valor, rotulo) {
      try {
        if (typeof valor !== 'string' || !valor.startsWith(PREFIXO)) return null;
        const bytes = Buffer.from(valor.slice(PREFIXO.length), 'base64url');
        if (bytes.length < 29) return null;
        const d = createDecipheriv('aes-256-gcm', chave, bytes.subarray(0, 12));
        d.setAAD(Buffer.from(rotulo));
        d.setAuthTag(bytes.subarray(12, 28));
        return Buffer.concat([d.update(bytes.subarray(28)), d.final()]).toString('utf8');
      } catch {
        return null;
      }
    },
  };
}
