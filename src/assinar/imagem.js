// Fotos do RG e do rosto: o navegador reduz e converte para JPEG antes de enviar (celular tira foto de 12 MP; o servidor aceita até ~1,3 MB).
// Nada sai daqui sem passar por este redimensionamento, e a pré-visualização usa data: (a política de segurança do site não libera blob:).
const MAX_LADO = 1600;
const ALVO_BYTES = 1_100_000; // folga abaixo do limite de 1,3 MB do servidor
const BYTES_MIN = 3000;

const blobParaBase64 = (blob) =>
  new Promise((ok, falhou) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => falhou(r.error);
    r.readAsDataURL(blob);
  });
const paraBlob = (canvas, qualidade) => new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', qualidade));

async function abrir(arquivo) {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(arquivo, { imageOrientation: 'from-image' }); // respeita a rotação da foto do celular
    } catch {
      /* cai no <img> */
    }
  }
  return new Promise((ok, falhou) => {
    const url = URL.createObjectURL(arquivo);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      ok(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      falhou(new Error('imagem ilegível'));
    };
    img.src = url;
  });
}

/** Desenha a fonte (imagem ou vídeo) num canvas reduzido e devolve `{ dataUrl, base64, bytes }` em JPEG. */
export async function fonteParaJpeg(fonte, largura, altura, { espelhar = false } = {}) {
  const escala = Math.min(1, MAX_LADO / Math.max(largura, altura));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(largura * escala));
  canvas.height = Math.max(1, Math.round(altura * escala));
  const g = canvas.getContext('2d');
  if (espelhar) {
    g.translate(canvas.width, 0);
    g.scale(-1, 1);
  }
  g.fillStyle = '#fff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(fonte, 0, 0, canvas.width, canvas.height);
  for (const q of [0.85, 0.75, 0.65, 0.55, 0.45]) {
    const blob = await paraBlob(canvas, q);
    if (!blob) break;
    if (blob.size <= ALVO_BYTES || q === 0.45) {
      if (blob.size < BYTES_MIN || blob.size > 1_300_000) break;
      const dataUrl = await blobParaBase64(blob);
      return { dataUrl, base64: dataUrl.split(',')[1] ?? '', bytes: blob.size };
    }
  }
  throw new Error('Não consegui preparar essa foto. Tente tirar outra.');
}

/** Foto escolhida/tirada no aparelho → JPEG reduzido. */
export async function arquivoParaJpeg(arquivo) {
  if (!arquivo || !/^image\//.test(arquivo.type || 'image/')) throw new Error('Escolha uma foto (imagem).');
  let origem;
  try {
    origem = await abrir(arquivo);
  } catch {
    throw new Error('Não consegui ler essa foto. Tire outra ou escolha uma imagem JPG ou PNG.');
  }
  const largura = origem.width ?? origem.naturalWidth;
  const altura = origem.height ?? origem.naturalHeight;
  try {
    return await fonteParaJpeg(origem, largura, altura);
  } finally {
    origem.close?.();
  }
}
