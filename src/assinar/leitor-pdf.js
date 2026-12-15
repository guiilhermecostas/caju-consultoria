// Leitura do contrato na própria página (pdf.js, carregado só aqui). Cada página vira um <canvas> desenhado quando se aproxima da tela
// (contrato de 100 páginas não pesa no celular). Se o navegador não conseguir desenhar, a página oferece o PDF para baixar e ler.
let pdfjs = null;

async function carregarPdfjs() {
  if (pdfjs) return pdfjs;
  const [lib, worker] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')]);
  lib.GlobalWorkerOptions.workerSrc = worker.default;
  pdfjs = lib;
  return lib;
}

/**
 * Desenha o PDF dentro de `contêiner` e devolve `{ fim, total }`: `fim` é o elemento no fim das páginas (para saber se a pessoa chegou até lá).
 * `buscar()` devolve os bytes do PDF (a rota pública, já com o link da pessoa).
 */
export async function lerContrato(conteiner, buscar) {
  const lib = await carregarPdfjs();
  const bytes = await buscar();
  const tarefa = lib.getDocument({ data: bytes, isEvalSupported: false, enableXfa: false, disableFontFace: false, verbosity: 0 });
  const doc = await tarefa.promise;
  const total = doc.numPages;
  const folhas = [];
  conteiner.replaceChildren();
  for (let n = 1; n <= total; n += 1) {
    const pagina = await doc.getPage(n);
    const base = pagina.getViewport({ scale: 1 });
    const folha = document.createElement('div');
    folha.className = 'as-folha';
    folha.style.aspectRatio = `${base.width} / ${base.height}`;
    folha.setAttribute('role', 'img');
    folha.setAttribute('aria-label', `Página ${n} de ${total} do contrato`);
    conteiner.append(folha);
    folhas.push({ n, pagina, folha, base, feito: false });
  }
  const fim = document.createElement('div');
  fim.className = 'as-fim';
  fim.setAttribute('aria-hidden', 'true');
  conteiner.append(fim);

  async function desenhar(item) {
    if (item.feito) return;
    item.feito = true;
    const { pagina, folha, base } = item;
    const largura = folha.clientWidth || 600;
    const escala = (largura / base.width) * Math.min(window.devicePixelRatio || 1, 2);
    const vp = pagina.getViewport({ scale: escala });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    try {
      await pagina.render({ canvas, canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      folha.append(canvas);
      folha.classList.add('as-folha--pronta');
    } catch {
      item.feito = false; // tenta de novo se a página voltar à tela
    }
  }
  const io = new IntersectionObserver(
    (entradas) => {
      for (const e of entradas) if (e.isIntersecting) desenhar(folhas.find((f) => f.folha === e.target));
    },
    { rootMargin: '900px 0px' },
  );
  for (const f of folhas) io.observe(f.folha);
  return {
    fim,
    total,
    destruir: () => {
      io.disconnect();
      tarefa.destroy?.(); // libera o documento e o worker
    },
  };
}
