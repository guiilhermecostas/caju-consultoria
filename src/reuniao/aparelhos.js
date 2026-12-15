// Troca de microfone, câmera e saída de som COM A REUNIÃO ROLANDO (botão "Aparelhos" no topo da sala).
// Microfone e câmera: abre o aparelho novo ANTES de largar o antigo e troca a trilha em todas as conexões (replaceTrack),
// então ninguém cai e, se o aparelho novo falhar, o antigo continua valendo. Saída de som: setSinkId nos vídeos dos outros
// (Chrome, Edge, Firefox; Safari não deixa). A escolha vale só nesta visita e nunca vai ao servidor.
import { idDisponivel, separarCameras, separarDispositivos } from '../../shared/audio-dispositivos.js';

const $ = (s, r = document) => r.querySelector(s);
const PADRAO = 'Padrão do sistema';
const temSaida = () => typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
const videosDosOutros = () => [...document.querySelectorAll('.reu-tile:not(.eu) video')];

/**
 * `ctx` traz o que vive em reuniao.js: `midia` (estado dos aparelhos), `restricaoAudio/Video`, `aplicarEstado`,
 * `vigiarMicrofone`, `limparAlerta` e `toast`.
 */
export function criarAparelhos(ctx) {
  const { midia } = ctx;
  let ligado = false;
  let ocupado = false;
  let medidor = null;
  let lista = { entradas: [], cameras: [], saidas: [] };

  const dialogo = () => $('[data-dialogo-aparelhos]');

  async function ler() {
    const infos = await navigator.mediaDevices?.enumerateDevices?.().catch(() => []);
    const { entradas, saidas } = separarDispositivos(infos);
    lista = { entradas, saidas, cameras: separarCameras(infos) };
    return lista;
  }

  /** Aplica a saída escolhida num vídeo (os dos outros; o seu está sempre mudo). Falhar só deixa no padrão. */
  function aplicarSaida(video) {
    if (!temSaida() || !video || video.muted) return;
    video.setSinkId(midia.saidaId || '').catch(() => {});
  }

  function preencher(sel, itens, atual, rotuloPadrao = PADRAO) {
    const opcoes = [{ id: '', rotulo: rotuloPadrao }, ...itens].map((d) => Object.assign(document.createElement('option'), { value: d.id, textContent: d.rotulo }));
    sel.replaceChildren(...opcoes);
    sel.value = idDisponivel(atual, itens);
  }

  async function pintar() {
    const { entradas, cameras, saidas } = await ler();
    preencher($('[data-ap-mic]'), entradas, midia.audio?.getSettings().deviceId ?? midia.micId);
    preencher($('[data-ap-cam]'), cameras, midia.video?.getSettings().deviceId ?? midia.camId, 'Câmera padrão');
    const saidaOk = temSaida();
    $('[data-ap-saida-campo]').hidden = !saidaOk;
    $('[data-ap-saida-nao]').hidden = saidaOk;
    if (saidaOk) preencher($('[data-ap-saida]'), saidas, midia.saidaId);
    const sem = !midia.audio ? 'Sem acesso ao microfone: libere nas configurações do navegador.' : !midia.micLigado ? 'Seu microfone está desligado (botão vermelho). Ligue para ver o nível.' : '';
    $('[data-ap-dica]').textContent = sem;
  }

  /* ── medidor do microfone (só enquanto a janela está aberta) ─────────────────────────────────────────── */
  function iniciarMedidor() {
    pararMedidor();
    const barra = $('[data-ap-nivel]');
    barra.style.transform = 'scaleX(0)';
    if (!midia.audio) return;
    try {
      const ac = new (window.AudioContext || window.webkitAudioContext)();
      const an = ac.createAnalyser();
      an.fftSize = 512;
      const fonte = ac.createMediaStreamSource(new MediaStream([midia.audio]));
      fonte.connect(an); // só mede: nunca liga ao alto-falante (evita eco)
      const buf = new Uint8Array(an.fftSize);
      medidor = { ac, fonte, quadro: 0 };
      const volta = () => {
        an.getByteTimeDomainData(buf);
        let soma = 0;
        for (const x of buf) soma += ((x - 128) / 128) ** 2;
        barra.style.transform = `scaleX(${midia.micLigado ? Math.min(1, Math.sqrt(soma / buf.length) * 4.5) : 0})`;
        medidor.quadro = requestAnimationFrame(volta);
      };
      volta();
    } catch {
      /* sem WebAudio: a janela funciona sem o medidor */
    }
  }
  function pararMedidor() {
    if (!medidor) return;
    cancelAnimationFrame(medidor.quadro);
    medidor.fonte.disconnect();
    medidor.ac.close().catch(() => {});
    medidor = null;
  }

  /* ── troca de microfone / câmera ─────────────────────────────────────────────────────────────────────── */
  async function pedir(tipo) {
    const restricao = tipo === 'audio' ? ctx.restricaoAudio() : ctx.restricaoVideo();
    const s = await navigator.mediaDevices.getUserMedia({ [tipo]: restricao });
    return s.getTracks()[0];
  }

  /** Abre o aparelho novo e só então larga o antigo. Devolve true se trocou. */
  async function trocar(tipo, id) {
    const chave = tipo === 'audio' ? 'micId' : 'camId';
    const antes = midia[chave];
    const velha = midia[tipo];
    if (tipo === 'video' && !(velha && midia.camLigada)) {
      midia[chave] = id; // câmera desligada: só guarda a escolha para quando ligar
      ctx.toast('Câmera escolhida. Ela será usada quando você ligar a câmera.');
      return true;
    }
    midia[chave] = id;
    let nova = null;
    try {
      nova = await pedir(tipo);
    } catch (e) {
      // Alguns celulares só abrem um aparelho de cada vez: larga o antigo e tenta de novo.
      if (velha && e?.name === 'NotReadableError') {
        velha.stop();
        try {
          nova = await pedir(tipo);
        } catch {
          nova = null;
        }
      }
    }
    if (!nova) {
      midia[chave] = antes;
      if (velha?.readyState === 'ended') {
        // o antigo já tinha sido largado: volta para ele
        try {
          nova = await pedir(tipo);
        } catch {
          midia[tipo] = null;
        }
      }
      if (nova) instalar(tipo, nova, velha);
      ctx.toast(tipo === 'audio' ? 'Não foi possível usar esse microfone. Continuamos com o anterior.' : 'Não foi possível usar essa câmera. Continuamos com a anterior.');
      ctx.aplicarEstado();
      return false;
    }
    instalar(tipo, nova, velha);
    ctx.aplicarEstado(); // troca a trilha em todas as conexões e avisa os outros
    return true;
  }

  function instalar(tipo, nova, velha) {
    if (velha && velha !== nova) velha.stop();
    midia[tipo] = nova;
    if (tipo === 'audio') {
      nova.enabled = midia.micLigado;
      ctx.vigiarMicrofone(nova);
      ctx.limparAlerta('mic');
      midia.erroAudio = '';
    } else {
      midia.camLigada = true;
      midia.erroVideo = '';
    }
  }

  async function aoMudar(tipo, valor) {
    if (ocupado) return;
    ocupado = true;
    $('[data-dialogo-aparelhos]').setAttribute('aria-busy', 'true');
    try {
      await trocar(tipo, valor);
    } finally {
      ocupado = false;
      $('[data-dialogo-aparelhos]').removeAttribute('aria-busy');
      await pintar();
      if (tipo === 'audio') iniciarMedidor();
    }
  }

  function aoMudarSaida(valor) {
    midia.saidaId = valor;
    for (const v of videosDosOutros()) aplicarSaida(v);
  }

  /** Dois toques curtos na saída escolhida, para a pessoa ouvir onde o som sai. */
  async function testarSom(botao) {
    botao.disabled = true;
    let ac = null;
    try {
      ac = new (window.AudioContext || window.webkitAudioContext)();
      const destino = ac.createMediaStreamDestination();
      const tom = (freq, ini) => {
        const o = ac.createOscillator();
        const g = ac.createGain();
        o.frequency.value = freq;
        g.gain.setValueAtTime(0.0001, ac.currentTime + ini);
        g.gain.exponentialRampToValueAtTime(0.25, ac.currentTime + ini + 0.03);
        g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + ini + 0.35);
        o.connect(g).connect(destino);
        o.start(ac.currentTime + ini);
        o.stop(ac.currentTime + ini + 0.4);
      };
      tom(660, 0);
      tom(880, 0.4);
      const saida = new Audio();
      saida.srcObject = destino.stream;
      if (temSaida() && midia.saidaId) await saida.setSinkId(midia.saidaId).catch(() => {});
      await saida.play();
      await new Promise((r) => setTimeout(r, 1000));
      saida.pause();
      saida.srcObject = null;
    } catch {
      ctx.toast('Não foi possível tocar o som de teste.');
    } finally {
      ac?.close().catch(() => {});
      botao.disabled = false;
    }
  }

  /** Aparelho que sumiu (fone desplugado): o que estava escolhido volta para o padrão, para "Reativar microfone" funcionar. */
  async function aoMudarAparelhos() {
    const { entradas, cameras, saidas } = await ler();
    if (midia.micId && !entradas.some((d) => d.id === midia.micId)) midia.micId = '';
    if (midia.camId && !cameras.some((d) => d.id === midia.camId)) midia.camId = '';
    if (midia.saidaId && !saidas.some((d) => d.id === midia.saidaId)) {
      midia.saidaId = '';
      for (const v of videosDosOutros()) aplicarSaida(v);
      ctx.toast('O alto-falante escolhido foi desconectado. O som voltou para o padrão.');
    }
    if (dialogo()?.open) pintar();
  }

  async function abrir() {
    const d = dialogo();
    if (!d || d.open) return;
    await pintar();
    d.showModal();
    iniciarMedidor();
  }

  function ligar() {
    if (ligado) return;
    ligado = true;
    $('[data-aparelhos]').addEventListener('click', abrir);
    $('[data-ap-mic]').addEventListener('change', (e) => aoMudar('audio', e.target.value));
    $('[data-ap-cam]').addEventListener('change', (e) => aoMudar('video', e.target.value));
    $('[data-ap-saida]').addEventListener('change', (e) => aoMudarSaida(e.target.value));
    $('[data-ap-testar]').addEventListener('click', (e) => testarSom(e.currentTarget));
    $('[data-ap-fechar]').addEventListener('click', () => dialogo().close());
    dialogo().addEventListener('close', pararMedidor);
  }

  /** Antes de entrar (saguão): preenche a saída de som. Devolve quantas saídas existem além do padrão (0 se o navegador não deixa escolher). */
  function pintarSaguao(infos) {
    const { saidas } = separarDispositivos(infos);
    const suporta = temSaida();
    $('[data-sel-saida-campo]').hidden = !suporta;
    $('[data-sel-saida-nao]').hidden = suporta;
    if (!suporta) return 0;
    preencher($('[data-sel-saida]'), saidas, midia.saidaId);
    return saidas.length;
  }

  /** Ouvintes do saguão (uma vez só). A escolha vale também para dentro da sala. */
  let saguaoLigado = false;
  function ligarSaguao() {
    if (saguaoLigado) return;
    saguaoLigado = true;
    $('[data-sel-saida]').addEventListener('change', (e) => aoMudarSaida(e.target.value));
    $('[data-lobby-testar]').addEventListener('click', (e) => testarSom(e.currentTarget));
    navigator.mediaDevices?.addEventListener?.('devicechange', aoMudarAparelhos); // vale no saguão e na sala (um aparelho que sumiu volta ao padrão)
  }

  return { ligar, ligarSaguao, pintarSaguao, aplicarSaida, fechar: () => dialogo()?.open && dialogo().close() };
}
