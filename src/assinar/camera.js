// Verificação facial: a foto do rosto é tirada AO VIVO pela câmera frontal (não dá para escolher da galeria).
// A câmera só liga quando a pessoa pede e é desligada ao tirar a foto, ao sair da etapa ou ao esconder a página.
import { fonteParaJpeg } from './imagem.js';

export const MOTIVOS = {
  NotAllowedError: 'O navegador bloqueou a câmera. Toque no cadeado ao lado do endereço, permita a câmera e tente de novo.',
  SecurityError: 'O navegador bloqueou a câmera. Toque no cadeado ao lado do endereço, permita a câmera e tente de novo.',
  NotFoundError: 'Não encontramos uma câmera neste aparelho. Abra o link no celular para fazer a verificação facial.',
  OverconstrainedError: 'Não encontramos uma câmera neste aparelho. Abra o link no celular para fazer a verificação facial.',
  NotReadableError: 'A câmera está sendo usada por outro aplicativo. Feche os outros apps e tente de novo.',
};

export const cameraDisponivel = () => Boolean(navigator.mediaDevices?.getUserMedia);

/** Liga a câmera frontal e mostra no <video>. Lança Error com mensagem pronta para a pessoa. */
export async function ligarCamera(video) {
  if (!cameraDisponivel()) throw new Error('Este navegador não consegue abrir a câmera. Abra o link no Chrome ou no Safari do celular.');
  let fluxo;
  try {
    fluxo = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 960 } } });
  } catch (erro) {
    throw new Error(MOTIVOS[erro?.name] ?? 'Não consegui abrir a câmera. Tente de novo.');
  }
  video.srcObject = fluxo;
  video.muted = true;
  video.playsInline = true;
  try {
    await video.play();
  } catch {
    /* o autoplay já cobre; se o navegador negar, o vídeo começa no primeiro toque */
  }
  return fluxo;
}

export function desligarCamera(video) {
  const fluxo = video.srcObject;
  if (fluxo?.getTracks) for (const t of fluxo.getTracks()) t.stop();
  video.srcObject = null;
}

/** Foto do quadro atual do vídeo (sem espelho: a imagem guardada é a real; o espelho é só da pré-visualização). */
export async function tirarFoto(video) {
  const l = video.videoWidth;
  const a = video.videoHeight;
  if (!l || !a) throw new Error('A câmera ainda está abrindo. Espere um instante e tente de novo.');
  return fonteParaJpeg(video, l, a);
}
