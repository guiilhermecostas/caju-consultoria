// Peças de teste do contrato digital: PDF, PNG (assinatura) e JPEG (fotos) fabricados na hora. Nada de arquivo no repositório.
import { crc32, deflateSync } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { PDFDocument, StandardFonts } from 'pdf-lib';

/** Um PDF de verdade, com `paginas` páginas e um texto em cada. */
export async function pdfDeTeste(paginas = 2, titulo = 'Contrato de prestação de serviços') {
  const doc = await PDFDocument.create();
  const fonte = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= paginas; i += 1) doc.addPage([595, 842]).drawText(`${titulo} — página ${i}`, { x: 60, y: 760, size: 18, font: fonte });
  return Buffer.from(await doc.save());
}

const chunk = (tipo, dados) => {
  const t = Buffer.from(tipo, 'latin1');
  const tamanho = Buffer.alloc(4);
  tamanho.writeUInt32BE(dados.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, dados])) >>> 0);
  return Buffer.concat([tamanho, t, dados, crc]);
};

/** PNG RGBA 8 bits com um "rabisco" (para ser maior que o mínimo aceito e abrir de verdade no pdf-lib). */
export function pngDeTeste(largura = 300, altura = 100) {
  const cabecalho = Buffer.alloc(13);
  cabecalho.writeUInt32BE(largura, 0);
  cabecalho.writeUInt32BE(altura, 4);
  cabecalho.set([8, 6, 0, 0, 0], 8);
  const linhas = [];
  for (let y = 0; y < altura; y += 1) {
    const linha = Buffer.alloc(1 + largura * 4); // filtro 0 + pixels transparentes
    for (let x = 0; x < largura; x += 1) {
      const sobre = Math.abs(y - (altura / 2 + 28 * Math.sin(x / 14))) < 3;
      if (sobre) linha.set([randomBytes(1)[0] % 40, 20, 90, 255], 1 + x * 4);
    }
    linhas.push(linha);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', cabecalho), chunk('IDAT', deflateSync(Buffer.concat(linhas))), chunk('IEND', Buffer.alloc(0))]);
}

/** "Foto": o servidor só confere que começa como JPEG e o tamanho. */
export const jpegDeTeste = (bytes = 6000) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(bytes), Buffer.from([0xff, 0xd9])]);

export const b64 = (b) => Buffer.from(b).toString('base64');

/** Corpo válido da assinatura (o que a página pública manda). `extra` sobrescreve campos. */
export const dadosDeAssinatura = (extra = {}) => ({
  nome: 'Maria Aparecida da Silva',
  cpf: '529.982.247-25', // CPF de teste válido (dígitos verificadores corretos)
  cargo: 'socio-administrador',
  aceite: true,
  consentimento: true,
  rgFrente: b64(jpegDeTeste()),
  rgVerso: b64(jpegDeTeste()),
  selfie: b64(jpegDeTeste()),
  assinatura: b64(pngDeTeste()),
  ...extra,
});

/** Pega o link do contrato no e-mail enviado ao cliente. */
export const linkDoEmail = (mailer, para) => {
  const m = mailer.enviados.filter((x) => x.para === para && /Contrato para assinatura/.test(x.assunto)).at(-1);
  return m?.texto.match(/https?:\/\/\S+\/assinar\/[\w-]{43}/)?.[0] ?? null;
};
export const tokenDoLink = (link) => link?.split('/assinar/')[1] ?? null;
