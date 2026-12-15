// PDF da apresentação: tira UMA página de dentro do arquivo. É assim que o cliente só recebe a página que está na tela:
// o PDF inteiro nunca sai do servidor para quem não é anfitrião (o anfitrião, que já é da equipe, baixa o arquivo todo).
// A página extraída é um PDF novo de uma página só (sem ação de abertura, sem JavaScript, sem as outras páginas).
import { PDFDocument } from 'pdf-lib';
import { ErroHttp } from './erros.js';

/** Abre o PDF uma vez (a leitura é a parte cara); dele saem quantas páginas forem pedidas. */
export async function abrirPdf(bytes) {
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  } catch {
    throw new ErroHttp(422, 'PDF_INVALIDO', 'Não consegui ler este PDF.');
  }
}

/** Devolve o PDF de uma página só (`n` começa em 1) como Buffer. */
export async function extrairPagina(fonte, n) {
  if (!Number.isInteger(n) || n < 1 || n > fonte.getPageCount()) throw new ErroHttp(404, 'PAGINA_NAO_EXISTE', 'Essa página não existe.');
  const destino = await PDFDocument.create();
  const [pagina] = await destino.copyPages(fonte, [n - 1]);
  destino.addPage(pagina);
  return Buffer.from(await destino.save({ useObjectStreams: false }));
}
