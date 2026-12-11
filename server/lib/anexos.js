// Confere o arquivo que a equipe anexa a um cliente. Nunca confia no nome nem no tipo que o navegador diz:
// só extensões da lista, o CONTEÚDO precisa começar como aquele formato, e o tipo servido é sempre o da lista
// (HTML, SVG, scripts e executáveis ficam de fora). O download sai como anexo, com nosniff e CSP restritiva.
import { ErroHttp } from './erros.js';

export const LIMITE_ARQUIVO = 5 * 1024 * 1024; // 5 MB
export const LIMITE_ARQUIVOS_POR_LEAD = 15;
export const LIMITE_TOTAL_POR_LEAD = 40 * 1024 * 1024;

const comeca = (b, bytes, desde = 0) => bytes.every((v, i) => b[desde + i] === v);
const ascii = (b, texto, desde = 0) => comeca(b, [...texto].map((c) => c.charCodeAt(0)), desde);
const zip = (b) => comeca(b, [0x50, 0x4b, 0x03, 0x04]) && b.includes('[Content_Types].xml'); // docx/xlsx/pptx: o nome vem sem compressão no cabeçalho
const ole = (b) => comeca(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const textoPuro = (b) => {
  const amostra = b.subarray(0, 65_536);
  if (amostra.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(amostra.length < b.length ? amostra.subarray(0, amostra.length - 3) : amostra); // corta 3 bytes: o limite da amostra pode partir um caractere ao meio
    return true;
  } catch {
    return false;
  }
};

export const TIPOS = Object.freeze({
  pdf: { mime: 'application/pdf', confere: (b) => b.subarray(0, 1024).includes('%PDF-') },
  png: { mime: 'image/png', imagem: true, confere: (b) => comeca(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  jpg: { mime: 'image/jpeg', imagem: true, confere: (b) => comeca(b, [0xff, 0xd8, 0xff]) },
  jpeg: { mime: 'image/jpeg', imagem: true, confere: (b) => comeca(b, [0xff, 0xd8, 0xff]) },
  gif: { mime: 'image/gif', imagem: true, confere: (b) => ascii(b, 'GIF87a') || ascii(b, 'GIF89a') },
  webp: { mime: 'image/webp', imagem: true, confere: (b) => ascii(b, 'RIFF') && ascii(b, 'WEBP', 8) },
  txt: { mime: 'text/plain; charset=utf-8', confere: textoPuro },
  csv: { mime: 'text/csv; charset=utf-8', confere: textoPuro },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', confere: zip },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', confere: zip },
  pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', confere: zip },
  doc: { mime: 'application/msword', confere: ole },
  xls: { mime: 'application/vnd.ms-excel', confere: ole },
  ppt: { mime: 'application/vnd.ms-powerpoint', confere: ole },
});
export const EXTENSOES_ACEITAS = Object.freeze(Object.keys(TIPOS));
export const TIPOS_IMAGEM = Object.freeze(Object.values(TIPOS).filter((t) => t.imagem).map((t) => t.mime));

const recusar = (mensagem) => new ErroHttp(422, 'ARQUIVO_INVALIDO', mensagem, { arquivo: mensagem });

/** Nome seguro para guardar e mostrar: sem pasta, sem caractere de controle, sem ponto no começo, até 120 letras. */
export function nomeSeguro(bruto) {
  const base = String(bruto ?? '')
    .normalize('NFC')
    .split(/[\\/]/)
    .pop()
    .replace(/[\u0000-\u001F\u007F​-‏‪-‮⁦-⁩﻿<>:"|?*]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '');
  const ponto = base.lastIndexOf('.');
  if (ponto < 1) return null;
  const ext = base.slice(ponto + 1).toLowerCase();
  const miolo = base.slice(0, ponto).slice(0, 120 - ext.length - 1).trim();
  return miolo ? `${miolo}.${ext}` : null;
}

/** Devolve `{ nome, tipo, conteudo }` pronto para gravar, ou lança ErroHttp 422 com o motivo em português. */
export function inspecionarArquivo(nomeBruto, conteudoBase64) {
  const nome = nomeSeguro(nomeBruto);
  if (!nome) throw recusar('Nome de arquivo inválido. Use um nome com extensão, como proposta.pdf.');
  const ext = nome.slice(nome.lastIndexOf('.') + 1).toLowerCase();
  const tipo = Object.hasOwn(TIPOS, ext) ? TIPOS[ext] : null;
  if (!tipo) throw recusar(`Tipo de arquivo não aceito (.${ext}). Aceitamos: ${EXTENSOES_ACEITAS.join(', ')}.`);
  if (conteudoBase64.length > Math.ceil((LIMITE_ARQUIVO * 4) / 3) + 4) throw recusar('Arquivo grande demais (máximo de 5 MB).');
  const conteudo = Buffer.from(conteudoBase64, 'base64');
  if (conteudo.length === 0) throw recusar('Arquivo vazio.');
  if (conteudo.length > LIMITE_ARQUIVO) throw recusar('Arquivo grande demais (máximo de 5 MB).');
  if (!tipo.confere(conteudo)) throw recusar(`O conteúdo não parece um arquivo .${ext} de verdade.`);
  return { nome, tipo: tipo.mime, conteudo };
}
