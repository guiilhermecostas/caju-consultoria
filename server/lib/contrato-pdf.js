// PDF do contrato: confere o arquivo que a equipe anexa e monta a "Folha de assinaturas" que vai no fim do documento.
//  · antes de o cliente assinar: a folha já traz a assinatura da Caju e um espaço "aguardando";
//  · depois: traz também os dados do representante legal, a assinatura desenhada, data/hora, IP e a trilha de eventos.
// O PDF original nunca é alterado nas páginas dele (a folha é uma página a mais) e o hash SHA-256 do arquivo enviado vai impresso.
// Só texto e imagem que o servidor conhece entram na folha; tudo que veio de fora passa por `seguro()` (a fonte padrão do PDF só tem Latin-1).
import { readFileSync } from 'node:fs';
import { EncryptedPDFError, PDFDict, PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import { EMPRESA_CAJU, LIMITES_CONTRATO, codigoDoContrato, formatarCpf } from '../../shared/contrato.js';
import { ErroHttp } from './erros.js';
import { formatarSP } from './tempo.js';

const A4 = [595.28, 841.89];
const MARGEM = 46;
const TINTA = rgb(0.043, 0.102, 0.2);
const CINZA = rgb(0.35, 0.39, 0.46);
const LINHA = rgb(0.82, 0.84, 0.88);
const LARANJA = rgb(1, 0.416, 0.102);
const FUNDO = rgb(1, 0.969, 0.933);

let logoBytes = null;
try {
  logoBytes = readFileSync(new URL('../../public/logo.png', import.meta.url));
} catch {
  logoBytes = null; // sem logo a folha sai igual, só sem o desenho
}

const invalido = (mensagem) => new ErroHttp(422, 'PDF_INVALIDO', mensagem, { conteudo: mensagem });

/**
 * Confere que é um PDF que dá para abrir, sem senha e de tamanho razoável. Devolve `{ paginas }` ou lança 422 em português.
 * `limites` ({ pdfBytes, paginas }) é o do contrato por padrão; a apresentação da reunião usa o dela.
 */
export async function lerPdf(bytes, limites = LIMITES_CONTRATO) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 16 || !bytes.subarray(0, 1024).includes('%PDF-')) throw invalido('Este arquivo não parece um PDF.');
  if (bytes.length > limites.pdfBytes) throw invalido(`O PDF passou do limite de ${Math.round(limites.pdfBytes / 1024 / 1024)} MB.`);
  let paginas;
  try {
    // um arquivo corrompido às vezes "abre" e só falha ao percorrer as páginas: por isso a contagem fica dentro do try
    paginas = (await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false })).getPageCount();
  } catch (erro) {
    if (erro instanceof EncryptedPDFError) throw invalido('Este PDF tem senha ou proteção. Salve uma cópia sem proteção e anexe de novo.');
    throw invalido('Não consegui ler este PDF. Abra-o no computador, use "Salvar como PDF" e anexe de novo.');
  }
  if (paginas < 1) throw invalido('O PDF está vazio.');
  if (paginas > limites.paginas) throw invalido(`O PDF tem ${paginas} páginas; o limite é ${limites.paginas}.`);
  return { paginas };
}

/** Tira do PDF o que executa sozinho ao abrir (ação de abertura e JavaScript). O conteúdo e a aparência das páginas não mudam. */
function neutralizar(doc) {
  const raiz = doc.catalog;
  raiz.delete(PDFName.of('OpenAction'));
  raiz.delete(PDFName.of('AA'));
  const nomes = raiz.lookupMaybe(PDFName.of('Names'), PDFDict);
  nomes?.delete(PDFName.of('JavaScript'));
}

const dataHora = (instante) => `${formatarSP(instante, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })} (horário de Brasília)`;

/** Pincel de texto com quebra de linha, medindo com a fonte de verdade. */
function pincel(page, fontes) {
  const { normal, negrito } = fontes;
  const permitidos = new WeakMap();
  const seguro = (fonte, t) => {
    let set = permitidos.get(fonte);
    if (!set) permitidos.set(fonte, (set = new Set(fonte.getCharacterSet())));
    return [...String(t ?? '').normalize('NFC').replace(/[\u0000-\u001F\u007F]/g, ' ')].map((c) => (set.has(c.codePointAt(0)) ? c : '?')).join('');
  };
  const quebrar = (fonte, tamanho, texto, larguraMax) => {
    const linhas = [];
    let atual = '';
    for (const palavra of seguro(fonte, texto).split(/\s+/).filter(Boolean)) {
      const teste = atual ? `${atual} ${palavra}` : palavra;
      if (fonte.widthOfTextAtSize(teste, tamanho) <= larguraMax) atual = teste;
      else {
        if (atual) linhas.push(atual);
        // palavra maior que a linha (um hash, por exemplo): corta por caractere
        let resto = palavra;
        while (fonte.widthOfTextAtSize(resto, tamanho) > larguraMax) {
          let n = resto.length - 1;
          while (n > 1 && fonte.widthOfTextAtSize(resto.slice(0, n), tamanho) > larguraMax) n -= 1;
          linhas.push(resto.slice(0, n));
          resto = resto.slice(n);
        }
        atual = resto;
      }
    }
    if (atual) linhas.push(atual);
    return linhas;
  };
  /** Escreve e devolve o próximo y livre. */
  const escrever = (texto, { x = MARGEM, y, tamanho = 10, negritar = false, cor = TINTA, largura = A4[0] - 2 * MARGEM, entre = 1.35 }) => {
    const fonte = negritar ? negrito : normal;
    for (const linha of quebrar(fonte, tamanho, texto, largura)) {
      page.drawText(linha, { x, y: y - tamanho, size: tamanho, font: fonte, color: cor });
      y -= tamanho * entre;
    }
    return y;
  };
  return { escrever, seguro, quebrar };
}

/** Encaixa a imagem (PNG) dentro de um retângulo, mantendo a proporção e centralizada. */
function desenharImagem(page, imagem, { x, y, largura, altura }) {
  const escala = Math.min(largura / imagem.width, altura / imagem.height, 1);
  const w = imagem.width * escala;
  const h = imagem.height * escala;
  page.drawImage(imagem, { x: x + (largura - w) / 2, y: y + (altura - h) / 2, width: w, height: h });
}

/**
 * Monta o PDF: o original + a folha de assinaturas.
 * `contrato`: { id, nome, pdf_sha256, caju_nome, caju_cargo, caju_assinatura (Buffer PNG), caju_assinou_em, empresa }
 * `cliente`: null (ainda não assinou) ou { nome, cpf, cargo (rótulo), email, assinadoEm, ip, assinatura (Buffer PNG) }
 * `eventos`: [{ tipo: 'enviado' | 'aberto' | 'assinado', em, por? }] (só os que entram na trilha impressa)
 */
export async function montarPdf({ original, contrato, cliente = null, eventos = [], emitidoEm = new Date() }) {
  let doc;
  try {
    doc = await PDFDocument.load(original, { updateMetadata: false, throwOnInvalidObject: false });
  } catch {
    throw invalido('Não consegui ler o PDF do contrato.');
  }
  neutralizar(doc);
  const paginasDoContrato = doc.getPageCount();
  const normal = await doc.embedFont(StandardFonts.Helvetica);
  const negrito = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage(A4);
  const p = pincel(page, { normal, negrito });
  const largura = A4[0] - 2 * MARGEM;

  // faixa de cima
  page.drawRectangle({ x: 0, y: A4[1] - 62, width: A4[0], height: 62, color: LARANJA });
  let xTitulo = MARGEM;
  if (logoBytes) {
    try {
      const logo = await doc.embedPng(logoBytes);
      page.drawImage(logo, { x: MARGEM, y: A4[1] - 50, width: 38, height: 38 });
      xTitulo = MARGEM + 48;
    } catch {
      /* logo ilegível: segue sem */
    }
  }
  page.drawText('Caju Consultoria', { x: xTitulo, y: A4[1] - 38, size: 17, font: negrito, color: rgb(1, 1, 1) });
  const rotuloFolha = 'Folha de assinaturas';
  page.drawText(rotuloFolha, { x: A4[0] - MARGEM - negrito.widthOfTextAtSize(rotuloFolha, 12), y: A4[1] - 36, size: 12, font: negrito, color: rgb(1, 1, 1) });

  let y = A4[1] - 92;
  y = p.escrever('Assinatura eletrônica do contrato', { y, tamanho: 18, negritar: true });
  y = p.escrever(contrato.nome, { y: y - 2, tamanho: 10, cor: CINZA });
  y -= 12;

  // documento
  const codigo = codigoDoContrato(contrato.id);
  const alturaDoc = 78;
  page.drawRectangle({ x: MARGEM, y: y - alturaDoc, width: largura, height: alturaDoc, color: FUNDO });
  let yy = y - 10;
  yy = p.escrever(`Documento ${codigo}`, { x: MARGEM + 12, y: yy, tamanho: 10.5, negritar: true, largura: largura - 24 });
  yy = p.escrever(`Páginas do contrato: ${paginasDoContrato} · Emitido em ${dataHora(emitidoEm)}`, { x: MARGEM + 12, y: yy - 1, tamanho: 9, cor: CINZA, largura: largura - 24 });
  yy = p.escrever('SHA-256 do arquivo enviado (qualquer alteração no PDF muda este código):', { x: MARGEM + 12, y: yy - 3, tamanho: 8.5, cor: CINZA, largura: largura - 24 });
  p.escrever(contrato.pdf_sha256, { x: MARGEM + 12, y: yy, tamanho: 8.5, negritar: true, largura: largura - 24, entre: 1.25 });
  y -= alturaDoc + 18;

  // blocos de assinatura (dois lado a lado)
  const gap = 16;
  const col = (largura - gap) / 2;
  const alturaBloco = 214;
  const bloco = async (x, titulo, linhas, { assinatura, rodape, aguardando }) => {
    page.drawRectangle({ x, y: y - alturaBloco, width: col, height: alturaBloco, borderColor: LINHA, borderWidth: 1 });
    let cy = y - 10;
    cy = p.escrever(titulo, { x: x + 12, y: cy, tamanho: 8.5, negritar: true, cor: LARANJA, largura: col - 24 });
    for (const [rotulo, valor, destaque] of linhas) {
      cy = p.escrever(rotulo, { x: x + 12, y: cy - 2, tamanho: 7.5, cor: CINZA, largura: col - 24 });
      cy = p.escrever(valor || '—', { x: x + 12, y: cy, tamanho: destaque ? 10.5 : 9, negritar: !!destaque, largura: col - 24 });
    }
    const caixaY = y - alturaBloco + 38;
    if (assinatura) {
      const img = await doc.embedPng(assinatura);
      desenharImagem(page, img, { x: x + 12, y: caixaY, largura: col - 24, altura: 62 });
      page.drawLine({ start: { x: x + 12, y: caixaY - 1 }, end: { x: x + col - 12, y: caixaY - 1 }, thickness: 0.8, color: TINTA });
    } else if (aguardando) {
      page.drawRectangle({ x: x + 12, y: caixaY, width: col - 24, height: 62, borderColor: LINHA, borderWidth: 1, borderDashArray: [4, 3] });
      const t = 'Aguardando assinatura';
      page.drawText(t, { x: x + (col - normal.widthOfTextAtSize(t, 9.5)) / 2, y: caixaY + 27, size: 9.5, font: normal, color: CINZA });
    }
    p.escrever(rodape, { x: x + 12, y: caixaY - 6, tamanho: 7.5, cor: CINZA, largura: col - 24 });
  };

  await bloco(
    MARGEM,
    'CONTRATADA',
    [
      ['Empresa', `${EMPRESA_CAJU.nome} · CNPJ ${EMPRESA_CAJU.cnpj}`, true],
      ['Assinou pela empresa', contrato.caju_nome],
      ['Cargo', contrato.caju_cargo],
    ],
    { assinatura: contrato.caju_assinatura, rodape: `Assinado em ${dataHora(contrato.caju_assinou_em)}` },
  );
  await bloco(
    MARGEM + col + gap,
    'CONTRATANTE',
    [
      ['Empresa', contrato.empresa, true],
      ['Representante legal', cliente?.nome ?? 'A informar na assinatura'],
      ['CPF · qualidade', cliente ? `${formatarCpf(cliente.cpf)} · ${cliente.cargo}` : 'A informar na assinatura'],
    ],
    cliente ? { assinatura: cliente.assinatura, rodape: `Assinado em ${dataHora(cliente.assinadoEm)}` } : { aguardando: true, rodape: 'A assinatura do representante legal será registrada aqui.' },
  );
  y -= alturaBloco + 20;

  // registro de autoria e integridade
  y = p.escrever('Registro de autoria e integridade', { y, tamanho: 11, negritar: true });
  y -= 3;
  const registros = [];
  if (cliente) {
    registros.push(`Representante legal identificado pelo CPF informado, por foto do documento de identidade (frente e verso) e por verificação facial feita ao vivo na câmera, guardadas de forma criptografada junto ao registro deste contrato.`);
    registros.push(`E-mail que recebeu o link: ${cliente.email} · Endereço IP da assinatura: ${cliente.ip || 'não informado'}.`);
  } else {
    registros.push('A Caju já assinou. O representante legal da empresa contratante assina em seguida, identificando-se com CPF, documento de identidade e verificação facial.');
  }
  for (const evento of eventos.slice(-8)) {
    const nome = { enviado: 'Enviado para assinatura', aberto: 'Aberto pelo representante legal', assinado: 'Assinado pelo representante legal' }[evento.tipo];
    if (nome) registros.push(`${nome}: ${dataHora(evento.em)}.`);
  }
  for (const r of registros) y = p.escrever(`• ${r}`, { y, tamanho: 9, largura, entre: 1.4 }) - 2;
  y -= 8;
  p.escrever(
    'Documento assinado eletronicamente por meio do sistema da Caju Consultoria. As partes reconhecem este meio de comprovação da autoria e da integridade do documento, nos termos do art. 10, § 2º, da Medida Provisória 2.200-2/2001. Este documento não usa certificado ICP-Brasil.',
    { y, tamanho: 8, cor: CINZA, largura, entre: 1.4 },
  );

  page.drawLine({ start: { x: MARGEM, y: 40 }, end: { x: A4[0] - MARGEM, y: 40 }, thickness: 0.6, color: LINHA });
  p.escrever(`Documento ${codigo} · folha de assinaturas`, { y: 36, tamanho: 7.5, cor: CINZA });

  doc.setTitle(`${contrato.nome} · folha de assinaturas`);
  doc.setProducer('Caju Consultoria');
  doc.setCreator('Caju Consultoria');
  doc.setCreationDate(new Date(emitidoEm));
  doc.setModificationDate(new Date(emitidoEm));
  return Buffer.from(await doc.save());
}
