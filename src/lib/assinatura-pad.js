// Quadro para desenhar a assinatura (mouse, dedo ou caneta). Usado pelo painel (assinatura da Caju) e pela página pública do cliente.
// Resolução interna fixa (900 × 300): o PNG sai pequeno e dentro do limite do servidor, qualquer que seja o tamanho da tela.
// O fundo é transparente, para a assinatura ficar limpa sobre a folha do contrato. O servidor confere o PNG de novo.
const LARGURA = 900;
const ALTURA = 300;
const TRACO = 5;
const COR = '#0b1a33';
const MARGEM = 18;
const COMPRIMENTO_MINIMO = 90; // soma dos traços (em pixels internos): evita aceitar um pontinho ou um risco acidental
const PNG_MINIMO = 1300; // o servidor recusa PNG menor que isso; nesse caso envia o quadro inteiro (sem recorte)

/** Cria o quadro. `aoMudar(vazio)` avisa quando passa de vazio para desenhado (e de volta). */
export function criarPadAssinatura({ rotulo = 'Quadro para desenhar a assinatura', aoMudar = () => {} } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = LARGURA;
  canvas.height = ALTURA;
  canvas.className = 'pad-assinatura';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', rotulo);
  canvas.style.touchAction = 'none'; // o dedo desenha em vez de rolar a página
  const g = canvas.getContext('2d', { willReadFrequently: false });
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.lineWidth = TRACO;
  g.strokeStyle = COR;

  let desenhando = false;
  let ultimo = null;
  let comprimento = 0;
  const caixa = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };

  const ponto = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * LARGURA, y: ((e.clientY - r.top) / r.height) * ALTURA };
  };
  const marcar = (p) => {
    caixa.x0 = Math.min(caixa.x0, p.x);
    caixa.y0 = Math.min(caixa.y0, p.y);
    caixa.x1 = Math.max(caixa.x1, p.x);
    caixa.y1 = Math.max(caixa.y1, p.y);
  };
  const vazio = () => comprimento < COMPRIMENTO_MINIMO;

  function aoPressionar(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    canvas.setPointerCapture?.(e.pointerId);
    desenhando = true;
    ultimo = ponto(e);
    marcar(ultimo);
    g.beginPath(); // um toque simples vira um ponto
    g.arc(ultimo.x, ultimo.y, TRACO / 2, 0, Math.PI * 2);
    g.fillStyle = COR;
    g.fill();
  }
  function aoMover(e) {
    if (!desenhando) return;
    e.preventDefault();
    const eventos = e.getCoalescedEvents?.() ?? [e]; // todos os pontos entre dois quadros: traço liso
    const eraVazio = vazio();
    for (const ev of eventos.length ? eventos : [e]) {
      const p = ponto(ev);
      g.beginPath();
      g.moveTo(ultimo.x, ultimo.y);
      g.lineTo(p.x, p.y);
      g.stroke();
      comprimento += Math.hypot(p.x - ultimo.x, p.y - ultimo.y);
      marcar(p);
      ultimo = p;
    }
    if (eraVazio && !vazio()) aoMudar(false);
  }
  function aoSoltar() {
    desenhando = false;
    ultimo = null;
  }
  canvas.addEventListener('pointerdown', aoPressionar);
  canvas.addEventListener('pointermove', aoMover);
  canvas.addEventListener('pointerup', aoSoltar);
  canvas.addEventListener('pointercancel', aoSoltar);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  function limpar() {
    g.clearRect(0, 0, LARGURA, ALTURA);
    const tinha = !vazio();
    comprimento = 0;
    Object.assign(caixa, { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
    desenhando = false;
    if (tinha) aoMudar(true);
  }

  const paraBlob = (c) => new Promise((ok) => c.toBlob(ok, 'image/png'));
  const paraBase64 = (blob) =>
    new Promise((ok, falhou) => {
      const r = new FileReader();
      r.onload = () => ok(String(r.result).split(',')[1] ?? '');
      r.onerror = () => falhou(r.error);
      r.readAsDataURL(blob);
    });

  /** PNG (base64, sem o prefixo) recortado ao redor do traço, ou null se ainda não há assinatura. */
  async function png() {
    if (vazio()) return null;
    const x = Math.max(0, Math.floor(caixa.x0 - MARGEM));
    const y = Math.max(0, Math.floor(caixa.y0 - MARGEM));
    const w = Math.min(LARGURA, Math.ceil(caixa.x1 + MARGEM)) - x;
    const h = Math.min(ALTURA, Math.ceil(caixa.y1 + MARGEM)) - y;
    const recorte = document.createElement('canvas');
    recorte.width = Math.max(w, 120);
    recorte.height = Math.max(h, 60);
    recorte.getContext('2d').drawImage(canvas, x, y, w, h, Math.floor((recorte.width - w) / 2), Math.floor((recorte.height - h) / 2), w, h);
    let blob = await paraBlob(recorte);
    if (!blob || blob.size < PNG_MINIMO) blob = await paraBlob(canvas);
    return blob ? paraBase64(blob) : null;
  }

  return { canvas, limpar, png, vazio };
}
