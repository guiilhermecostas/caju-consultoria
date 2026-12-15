// Áudios na aba Suporte: o player das mensagens e o gravador da caixa de resposta.
// O áudio gravado vai ao servidor em base64; o servidor confere os bytes de verdade e converte para OGG/Opus (nota de voz do WhatsApp).
// Nada daqui usa texto de fora como HTML: rótulos entram por textContent.
import { AUDIO_SUPORTE, formatarSegundos } from '../../shared/audio-suporte.js';
import { CHAVE_AUDIO, lerPreferencia } from '../../shared/audio-dispositivos.js';
import { el } from './dom.js';

const TIPOS = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus']; // o que o servidor sabe converter (Chrome/Edge/Firefox; Safari grava outro formato)
const tipoGravavel = () => (typeof MediaRecorder === 'undefined' ? null : (TIPOS.find((t) => MediaRecorder.isTypeSupported(t)) ?? null));
export const suportaGravacao = () => !!(navigator.mediaDevices?.getUserMedia && tipoGravavel());

const ICONE_MIC = '<svg viewBox="0 0 24 24" aria-hidden="true" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';

/* ───────── player (dentro da bolha da mensagem) ───────── */
/** `m.audio` = { segundos, ok }. Sem `ok` o áudio não pôde ser baixado/guardado: só o rótulo, sem player. */
export function conteudoDoAudio(m, urlDoAudio) {
  const dur = m.audio.segundos ? ` ${formatarSegundos(m.audio.segundos)}` : '';
  if (!m.audio.ok) return el('p', { className: 'adm-sup__audio-off', textContent: `[Áudio]${dur} · não foi possível carregar para ouvir aqui (ouça no celular)` });
  const tocador = el('audio', { className: 'adm-sup__audio', controls: true, preload: 'none', 'aria-label': `Áudio${dur}` });
  tocador.src = urlDoAudio;
  const caixa = el('div', { className: 'adm-sup__audio-caixa' }, tocador, el('span', { className: 'adm-pequeno', textContent: dur.trim() }));
  tocador.addEventListener('error', () => {
    // formato que este navegador não toca (ex.: Safari não toca Ogg/Opus) ou áudio que sumiu
    caixa.replaceChildren(el('p', { className: 'adm-sup__audio-off', textContent: 'Este navegador não toca este áudio. Use Chrome, Edge ou Firefox no computador.' }));
  });
  return caixa;
}

/* ───────── gravador ───────── */
/**
 * `aoEnviar({ audio, ondas })` manda para o servidor (lança em caso de erro: a gravação fica na tela para tentar de novo).
 * `aoMudar(ativo)` avisa a tela quando o gravador toma o lugar da caixa de texto. `aviso(texto)` mostra mensagens curtas.
 */
export function criarGravador({ aoEnviar, aoMudar, aviso }) {
  let fluxo = null;
  let gravador = null;
  let partes = [];
  let ctx = null;
  let amostras = [];
  let relogio = null;
  let inicio = 0;
  let pronto = null; // { blob, ondas, segundos, url }
  let enviando = false;

  const botao = el('button', { className: 'adm-btn adm-btn--fantasma adm-sup__mic', type: 'button', title: 'Gravar áudio', 'aria-label': 'Gravar áudio', 'data-rastro': 'Gravar áudio' });
  botao.innerHTML = ICONE_MIC; // SVG fixo escrito aqui, nunca dado de fora

  const tempo = el('span', { className: 'adm-sup__grav-tempo', textContent: '0:00' });
  const bolinha = el('span', { className: 'adm-sup__grav-ponto', 'aria-hidden': 'true' });
  const cancelarBtn = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Cancelar' });
  const pararBtn = el('button', { className: 'adm-btn adm-btn--laranja', type: 'button', textContent: 'Parar' });
  const enviarBtn = el('button', { className: 'adm-btn adm-btn--laranja', type: 'button', textContent: 'Enviar áudio' });
  const previa = el('audio', { className: 'adm-sup__audio', controls: true, preload: 'metadata', 'aria-label': 'Ouvir antes de enviar' });
  const estadoGravando = el('div', { className: 'adm-sup__grav-linha' }, bolinha, el('span', { textContent: 'Gravando' }), tempo, pararBtn);
  const estadoPronto = el('div', { className: 'adm-sup__grav-linha' }, previa, enviarBtn);
  const painel = el('div', { className: 'adm-sup__gravacao', hidden: true, role: 'group', 'aria-label': 'Gravação de áudio' }, estadoGravando, estadoPronto, cancelarBtn);

  const mostrar = (fase) => {
    painel.hidden = fase === 'nada';
    estadoGravando.hidden = fase !== 'gravando';
    estadoPronto.hidden = fase !== 'pronto';
    cancelarBtn.hidden = fase === 'nada';
    aoMudar(fase !== 'nada');
  };

  function soltarMicrofone() {
    clearInterval(relogio);
    relogio = null;
    fluxo?.getTracks().forEach((t) => t.stop());
    fluxo = null;
    ctx?.close().catch(() => {});
    ctx = null;
  }

  /** Descarta tudo (gravação em andamento ou pronta). Seguro de chamar a qualquer hora. */
  function cancelar() {
    if (gravador && gravador.state !== 'inactive') {
      gravador.onstop = null;
      gravador.ondataavailable = null;
      try {
        gravador.stop();
      } catch {
        /* já parado */
      }
    }
    gravador = null;
    partes = [];
    amostras = [];
    soltarMicrofone();
    if (pronto) URL.revokeObjectURL(pronto.url);
    pronto = null;
    previa.removeAttribute('src');
    enviando = false;
    enviarBtn.disabled = false;
    mostrar('nada');
  }

  /** Cada barra da "onda" do WhatsApp é o pico de um pedaço da gravação (0 a 100). */
  function ondasDe(lista) {
    if (!lista.length) return undefined;
    const n = AUDIO_SUPORTE.ondas;
    return Array.from({ length: n }, (_, i) => {
      const trecho = lista.slice(Math.floor((i * lista.length) / n), Math.max(Math.floor(((i + 1) * lista.length) / n), Math.floor((i * lista.length) / n) + 1));
      return Math.min(100, Math.round(Math.max(...trecho) * 400));
    });
  }

  function medirNivel(stream) {
    try {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      const an = ctx.createAnalyser();
      an.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(an); // só mede: nunca liga ao alto-falante
      const buf = new Uint8Array(an.fftSize);
      relogio = setInterval(() => {
        an.getByteTimeDomainData(buf);
        let soma = 0;
        for (const x of buf) soma += ((x - 128) / 128) ** 2;
        amostras.push(Math.sqrt(soma / buf.length));
      }, 100);
    } catch {
      relogio = setInterval(() => {}, 1000); // sem WebAudio: grava igual, sem as barras
    }
  }

  async function iniciar() {
    if (gravador || pronto) return;
    const tipo = tipoGravavel();
    if (!tipo || !navigator.mediaDevices?.getUserMedia) return aviso('Este navegador não grava áudio aqui. Use Chrome, Edge ou Firefox.');
    const preferido = lerPreferencia(localStorage.getItem(CHAVE_AUDIO)).entrada; // o microfone que a pessoa escolheu para as ligações
    try {
      fluxo = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, ...(preferido ? { deviceId: { ideal: preferido } } : {}) } });
    } catch (e) {
      return aviso(e?.name === 'NotAllowedError' || e?.name === 'SecurityError' ? 'O navegador bloqueou o microfone. Libere nas configurações do site e tente de novo.' : 'Não encontrei um microfone para gravar.');
    }
    partes = [];
    amostras = [];
    gravador = new MediaRecorder(fluxo, { mimeType: tipo, audioBitsPerSecond: 32_000 });
    gravador.ondataavailable = (e) => e.data?.size && partes.push(e.data);
    gravador.onstop = aoParar;
    gravador.start(1000);
    inicio = Date.now();
    tempo.textContent = '0:00';
    medirNivel(fluxo);
    mostrar('gravando');
    const bateRelogio = setInterval(() => {
      if (!gravador) return clearInterval(bateRelogio);
      const s = (Date.now() - inicio) / 1000;
      tempo.textContent = formatarSegundos(s);
      if (s >= AUDIO_SUPORTE.maxSegundos) {
        clearInterval(bateRelogio);
        parar(); // limite de 5 min: para sozinho e deixa enviar o que gravou
      }
    }, 250);
    pararBtn.focus();
  }

  function parar() {
    if (gravador?.state === 'recording') gravador.stop();
  }

  function aoParar() {
    const segundos = Math.round((Date.now() - inicio) / 1000);
    const ondas = ondasDe(amostras);
    const tipo = gravador?.mimeType || tipoGravavel();
    gravador = null;
    soltarMicrofone();
    const blob = new Blob(partes, { type: tipo });
    partes = [];
    if (segundos < 1 || blob.size < 200) {
      cancelar();
      return aviso('Gravação curta demais. Segure um pouco mais e tente de novo.');
    }
    const url = URL.createObjectURL(blob);
    pronto = { blob, ondas, segundos, url };
    previa.src = url;
    mostrar('pronto');
    enviarBtn.focus();
  }

  async function enviar() {
    if (!pronto || enviando) return;
    if (pronto.blob.size > AUDIO_SUPORTE.maxBytesEnvio) return aviso('O áudio ficou grande demais. Grave um recado mais curto.');
    enviando = true;
    enviarBtn.disabled = true;
    enviarBtn.textContent = 'Enviando…';
    try {
      const bytes = new Uint8Array(await pronto.blob.arrayBuffer());
      let texto = '';
      for (let i = 0; i < bytes.length; i += 0x8000) texto += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      await aoEnviar({ audio: btoa(texto), ondas: pronto.ondas });
      cancelar(); // enviou: limpa tudo e volta para a caixa de texto
    } catch (e) {
      aviso(e?.message || 'Não foi possível enviar o áudio.'); // a gravação continua na tela para tentar de novo
      enviando = false;
      enviarBtn.disabled = false;
    } finally {
      enviarBtn.textContent = 'Enviar áudio';
    }
  }

  botao.addEventListener('click', iniciar);
  pararBtn.addEventListener('click', parar);
  cancelarBtn.addEventListener('click', cancelar);
  enviarBtn.addEventListener('click', enviar);
  painel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !enviando) cancelar();
  });
  mostrar('nada');
  return { botao, painel, cancelar, ocupado: () => !painel.hidden };
}
