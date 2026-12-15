// pdf.js (leitor de PDF): carregado só quando alguém precisa (contrato, apresentação), nunca no site. Um carregador para todo mundo.
// Configuração fechada: sem eval, sem XFA, sem scripts do PDF. O worker vem do próprio site (a CSP não libera outro lugar).
let pdfjs = null;

export async function carregarPdfjs() {
  if (pdfjs) return pdfjs;
  const [lib, worker] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')]);
  lib.GlobalWorkerOptions.workerSrc = worker.default;
  pdfjs = lib;
  return lib;
}

/** Abre um PDF a partir dos bytes. Devolve `{ doc, total, destruir }`. */
export async function abrirDocumento(bytes) {
  const lib = await carregarPdfjs();
  const tarefa = lib.getDocument({ data: bytes, isEvalSupported: false, enableXfa: false, disableFontFace: false, verbosity: 0 });
  const doc = await tarefa.promise;
  return { doc, total: doc.numPages, destruir: () => tarefa.destroy?.() };
}

const PIXELS_MAX = 12_000_000; // teto de pixels por página desenhada (celular não aguenta mais que isso sem travar)

/**
 * Desenha a página `n` dentro de `canvas`, inteira e centralizada na `caixa` ({ largura, altura } em pixels de tela).
 * Devolve a tarefa do pdf.js (`.promise` e `.cancel()`): quem chama cancela a anterior quando a pessoa já passou para outra página.
 */
export async function desenharPagina(doc, n, canvas, caixa) {
  const pagina = await doc.getPage(n);
  const base = pagina.getViewport({ scale: 1 });
  const ajuste = Math.min(Math.max(caixa.largura, 40) / base.width, Math.max(caixa.altura, 40) / base.height);
  let escala = ajuste * Math.min(window.devicePixelRatio || 1, 2);
  if (base.width * escala * base.height * escala > PIXELS_MAX) escala = Math.sqrt(PIXELS_MAX / (base.width * base.height));
  const vp = pagina.getViewport({ scale: escala });
  canvas.width = Math.floor(vp.width);
  canvas.height = Math.floor(vp.height);
  canvas.style.width = `${Math.floor(base.width * ajuste)}px`;
  canvas.style.height = `${Math.floor(base.height * ajuste)}px`;
  return pagina.render({ canvas, canvasContext: canvas.getContext('2d'), viewport: vp });
}
