// Sala de reunião da Caju: vídeo, áudio, tela e chat direto no navegador (WebRTC em malha, até 4 pessoas).
// O servidor só faz a sinalização por WebSocket; áudio e vídeo vão de um navegador ao outro.
// Todo texto vindo de outras pessoas entra no DOM por textContent (nunca innerHTML): sem XSS.
import './reuniao.css';
import { ErroApi, chamar } from '../lib/http.js';
import { efeitoDeEntrada, tocarAbertura } from './abertura.js';
import { criarApresentacao } from './apresentacao.js';
import { criarAparelhos } from './aparelhos.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const sala = decodeURIComponent(location.pathname.split('/')[2] ?? '');

/* ── ícones (SVG estático escrito aqui, nunca montado com dados de fora) ─────────────────────────────────── */
const ICONES = {
  mic: '<path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  micOff: '<path d="M15 9.5V6a3 3 0 0 0-5.7-1.3M9 9v3a3 3 0 0 0 4.6 2.5"/><path d="M5 11a7 7 0 0 0 11 5.7M19 11a7 7 0 0 1-.6 2.8M12 18v3M3 3l18 18"/>',
  cam: '<rect x="3" y="6" width="13" height="12" rx="2.5"/><path d="M16 10.5l5-3v9l-5-3z"/>',
  camOff: '<path d="M9 6h5.5A2.5 2.5 0 0 1 17 8.5v1l4-2.5v9l-3-1.8M16 18H5.5A2.5 2.5 0 0 1 3 15.5v-7A2.5 2.5 0 0 1 4.6 6.2M3 3l18 18"/>',
  tela: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4M9.5 11.5L12 9l2.5 2.5M12 9v5"/>',
  chat: '<path d="M4 5h16v11H9.5L4 20z"/>',
  pessoas: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.4 2.7-6 6-6s6 2.6 6 6"/><circle cx="17" cy="9" r="2.5"/><path d="M17 14.2c2.4.3 4 2.3 4 4.8"/>',
  sair: '<path d="M3 14c5-5 13-5 18 0l-2.5 2.5-3-1.5v-2.5a10 10 0 0 0-7 0V15l-3 1.5z"/>',
  fechar: '<path d="M6 6l12 12M18 6L6 18"/>',
  apresentacao: '<rect x="3" y="3.5" width="18" height="13" rx="2"/><path d="M12 16.5V21M8 21h8M7.5 12.5l3-3.2 2.4 2 3.6-4"/>',
  vendeu: '<circle cx="12" cy="12" r="9"/><path d="M14.6 9.3c-.5-.8-1.4-1.3-2.6-1.3-1.5 0-2.6.8-2.6 2 0 3 5.200 1.500 5.200 4.300 0 1.200-1.100 2-2.600 2-1.200 0-2.100-.5-2.700-1.300M12 6.500V8m0 8v1.500"/>',
  enviar: '<path d="M4 12l16-8-6 16-3-7z"/>',
  aparelhos: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
};
const ic = (nome) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONES[nome]}</svg>`;

/* ── estado ──────────────────────────────────────────────────────────────────────────────────────────────── */
const midia = { audio: null, video: null, tela: null, micLigado: true, camLigada: true, erroAudio: '', erroVideo: '', micId: '', camId: '', saidaId: '' };
const S = { ws: null, id: '', papel: 'convidado', nome: '', convidado: '', aberturaVista: false, entrando: false, iceServers: [], turn: true, max: 4, alertas: new Map(), pares: new Map(), tentativas: 0, saindo: false, motivoFim: '', erroSala: '', naoLidas: 0, painel: '', tile: null, reiniciar: 0 };
let anfitriaoPeloServidor = false;
let temporizador = null;
let relogioTimer = null;
let wakeLock = null;

/* ── telas ───────────────────────────────────────────────────────────────────────────────────────────────── */
function mostrar(tela) {
  clearInterval(temporizador);
  $$('[data-tela]').forEach((s) => (s.hidden = s.dataset.tela !== tela));
  const escuro = tela === 'abertura' || tela === 'entrando';
  document.body.classList.toggle('na-sala', tela === 'sala');
  document.body.classList.toggle('na-escuro', escuro);
  document.querySelector('meta[name=theme-color]').content = escuro ? '#000000' : tela === 'sala' ? '#0a1426' : '#fcfbf8';
}

let toastTimer;
function toast(texto) {
  const t = $('[data-toast]');
  t.textContent = texto;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 3400);
}

const fDataHora = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const dois = (n) => String(n).padStart(2, '0');
const inicial = (nome) => ([...String(nome).trim()][0] ?? '?').toUpperCase();

function aviso(estado, info = {}) {
  const textos = {
    antes: ['A sala ainda não abriu', 'Ela abre 15 minutos antes do horário marcado. Pode deixar esta página aberta: entramos juntos assim que abrir.'],
    encerrada: ['Esta reunião já terminou', 'Quer conversar de novo? É só agendar outra reunião pelo site.'],
    cancelada: ['Esta reunião foi cancelada', 'Se foi um engano, agende uma nova reunião pelo site ou fale com a gente.'],
    'nao-encontrada': ['Não encontramos esta sala', 'Confira se o link está completo, do jeito que chegou no seu e-mail.'],
    rede: ['Sem conexão', info.mensagem ?? 'Confira a internet. Vamos tentar de novo em instantes.'],
  };
  const [titulo, texto] = textos[estado] ?? textos['nao-encontrada'];
  $('[data-aviso-titulo]').textContent = titulo;
  $('[data-aviso-texto]').textContent = texto;
  const contagem = $('[data-aviso-contagem]');
  contagem.hidden = true;
  mostrar('aviso');
  if (estado === 'antes') {
    const desvio = Date.parse(info.agora) - Date.now(); // relógio do servidor manda, não o do aparelho
    const alvo = Date.parse(info.abreEm);
    $('[data-aviso-texto]').textContent += ` Reunião marcada para ${fDataHora.format(new Date(info.inicio))}.`;
    const tique = () => {
      const falta = Math.max(0, Math.round((alvo - (Date.now() + desvio)) / 1000));
      if (falta === 0) return iniciar();
      const d = Math.floor(falta / 86400);
      contagem.textContent = `Abre em ${d ? `${d} d ` : ''}${dois(Math.floor((falta % 86400) / 3600))}:${dois(Math.floor((falta % 3600) / 60))}:${dois(falta % 60)}`;
      contagem.hidden = false;
    };
    tique();
    temporizador = setInterval(tique, 1000);
  } else if (estado === 'rede') {
    temporizador = setInterval(iniciar, 6000);
  }
}

/* ── início: pergunta ao servidor se a sala está aberta ──────────────────────────────────────────────────── */
async function iniciar() {
  clearInterval(temporizador);
  if (!$('[data-tela=carregando]').hidden === false) mostrar('carregando');
  let info;
  try {
    info = await chamar(`/reuniao/${encodeURIComponent(sala)}`);
  } catch (e) {
    if (e instanceof ErroApi && e.status === 404) return aviso('nao-encontrada');
    return aviso('rede', { mensagem: e.message });
  }
  anfitriaoPeloServidor = !!info.anfitriao;
  S.convidado = info.convidado ?? ''; // nome do cadastro: o cliente não precisa digitar nada
  if (info.estado === 'aberta') {
    // O cliente (nunca o anfitrião) ganha a abertura, uma vez por visita; "Entrar de novo" vai direto ao saguão.
    if (!anfitriaoPeloServidor && !S.aberturaVista) {
      S.aberturaVista = true;
      mostrar('abertura');
      await tocarAbertura();
    }
    return abrirSaguao();
  }
  aviso(info.estado, info);
}

/* ── mídia local ─────────────────────────────────────────────────────────────────────────────────────────── */
const restricaoAudio = () => ({ echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...(midia.micId ? { deviceId: { exact: midia.micId } } : {}) });
const restricaoVideo = () => ({ width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24, max: 30 }, ...(midia.camId ? { deviceId: { exact: midia.camId } } : { facingMode: 'user' }) });
const motivoErro = (e) => (e?.name === 'NotAllowedError' || e?.name === 'SecurityError' ? 'bloqueado' : e?.name === 'NotFoundError' ? 'ausente' : 'ocupado');

async function abrirMidia() {
  if (!navigator.mediaDevices?.getUserMedia) {
    midia.erroAudio = midia.erroVideo = 'indisponivel';
    return;
  }
  pararTrilha('audio');
  pararTrilha('video');
  midia.erroAudio = midia.erroVideo = '';
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: restricaoAudio(), video: restricaoVideo() });
    [midia.audio] = s.getAudioTracks();
    [midia.video] = s.getVideoTracks();
  } catch {
    // Uma das duas falhou (ou o usuário negou uma): tenta separado para aproveitar o que der.
    for (const tipo of ['audio', 'video']) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ [tipo]: tipo === 'audio' ? restricaoAudio() : restricaoVideo() });
        midia[tipo] = s.getTracks()[0];
      } catch (e) {
        midia[tipo === 'audio' ? 'erroAudio' : 'erroVideo'] = motivoErro(e);
      }
    }
  }
  if (midia.audio) {
    midia.audio.enabled = midia.micLigado;
    vigiarMicrofone(midia.audio);
  }
  midia.camLigada = !!midia.video;
  midia.micLigado = !!midia.audio && midia.micLigado;
  await listarDispositivos();
}

function pararTrilha(tipo) {
  midia[tipo]?.stop();
  midia[tipo] = null;
}

async function listarDispositivos() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  const lista = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  const preencher = (sel, tipo, atual) => {
    const itens = lista.filter((d) => d.kind === tipo && d.deviceId);
    sel.replaceChildren(...itens.map((d, i) => Object.assign(document.createElement('option'), { value: d.deviceId, textContent: d.label || `${tipo === 'audioinput' ? 'Microfone' : 'Câmera'} ${i + 1}`, selected: d.deviceId === atual })));
    return itens.length;
  };
  const nMic = preencher($('[data-sel-mic]'), 'audioinput', midia.audio?.getSettings().deviceId);
  const nCam = preencher($('[data-sel-cam]'), 'videoinput', midia.video?.getSettings().deviceId);
  const nSaida = aparelhos.pintarSaguao(lista); // saída de som: dá para escolher (e testar) antes de entrar
  $('[data-dispositivos]').hidden = nMic < 2 && nCam < 2 && nSaida < 1;
}

const trilhaDeVideoEnviada = () => midia.tela ?? midia.video;

// Trocar microfone/câmera/saída de som no meio da reunião (botão "Aparelhos" no topo da sala).
const aparelhos = criarAparelhos({ midia, restricaoAudio: () => restricaoAudio(), restricaoVideo: () => restricaoVideo(), aplicarEstado: () => aplicarEstado(), vigiarMicrofone: (t) => vigiarMicrofone(t), limparAlerta: (c) => limparAlerta(c), toast: (t) => toast(t) });

/* ── saguão ──────────────────────────────────────────────────────────────────────────────────────────────── */
let saguaoPronto = false;
async function abrirSaguao() {
  mostrar('lobby');
  S.saindo = false;
  const entrada = $('[data-form-entrar] input[name=nome]');
  const conhecido = !anfitriaoPeloServidor && !!S.convidado; // nome do cadastro: sem campo para digitar; o anfitrião pode corrigir
  pintarBoasVindas(conhecido);
  if (conhecido) entrada.value = S.convidado;
  else entrada.value ||= localStorage.getItem('caju_reuniao_nome') ?? '';
  pintarInicial();
  $('[data-lobby-papel]').hidden = !anfitriaoPeloServidor;
  $('[data-lobby-erro]').textContent = S.erroSala === 'cheia' ? `A sala está cheia (máximo de ${S.max} pessoas). Tente de novo em instantes.` : '';
  S.erroSala = '';
  // Ouvintes primeiro: um clique antes de a câmera abrir nunca pode recarregar a página.
  if (!saguaoPronto) {
    saguaoPronto = true;
    ligarSaguao();
  }
  const entrar = $('[data-btn-entrar]');
  const liberar = () => {
    entrar.disabled = false;
    entrar.textContent = 'Entrar agora';
  };
  entrar.disabled = true;
  entrar.textContent = 'Preparando…';
  const folga = setTimeout(liberar, 8000); // se a permissão ficar pendente, ainda dá para entrar só para ver e ouvir
  pintarPrevia();
  await abrirMidia();
  clearTimeout(folga);
  liberar();
  pintarPrevia();
  if (!$('[data-tela=sala]').hidden) aplicarEstado(); // a mídia chegou depois de a pessoa já ter entrado
  if (!entrada.value && !entrada.closest('[hidden]')) entrada.focus();
}

/** Cliente com nome já cadastrado: "Bem-vindo(a), Nome" e nada de campo de nome. Sem nome (sala avulsa) ou anfitrião: saguão de sempre. */
function pintarBoasVindas(conhecido) {
  const titulo = $('[data-lobby-titulo]');
  const sub = $('[data-lobby-sub]');
  $('[data-campo-nome]').hidden = conhecido;
  if (conhecido) {
    const nome = Object.assign(document.createElement('span'), { className: 'marca-texto', textContent: S.convidado });
    titulo.replaceChildren('Bem-vindo(a), ', nome);
    sub.textContent = 'Antes de entrar, confira sua câmera e seu microfone. A conversa acontece aqui mesmo, sem instalar nada.';
  } else {
    const marca = Object.assign(document.createElement('span'), { className: 'marca-texto', textContent: 'entrar?' });
    titulo.replaceChildren('Pronto para ', marca);
    sub.textContent = sub.dataset.padrao;
  }
}

/** Só a letra do avatar (sem câmera) muda quando a pessoa digita o nome: nada de mexer no vídeo a cada tecla. */
function pintarInicial() {
  $('[data-previa-avatar]').textContent = inicial($('[data-form-entrar] input[name=nome]').value || '?');
}

/** Barrinha do microfone no saguão: a pessoa vê que o som está sendo captado ANTES de entrar (e não descobre só na reunião). */
let nivel = { trilha: null, ctx: null, analisador: null, buf: null, timer: null };
function medirNivelDoSaguao() {
  const caixa = $('[data-nivel]');
  const trilha = midia.audio;
  caixa.hidden = !trilha;
  if (!trilha) return pararNivel();
  if (nivel.trilha === trilha && nivel.timer) return;
  pararNivel();
  try {
    nivel.ctx = new (window.AudioContext || window.webkitAudioContext)();
    nivel.analisador = nivel.ctx.createAnalyser();
    nivel.analisador.fftSize = 512;
    nivel.ctx.createMediaStreamSource(new MediaStream([trilha])).connect(nivel.analisador);
    nivel.buf = new Uint8Array(nivel.analisador.fftSize);
    nivel.trilha = trilha;
    nivel.timer = setInterval(() => {
      if ($('[data-tela=lobby]').hidden) return pararNivel();
      nivel.analisador.getByteTimeDomainData(nivel.buf);
      let soma = 0;
      for (const x of nivel.buf) soma += ((x - 128) / 128) ** 2;
      const pct = midia.micLigado ? Math.min(100, Math.round(Math.sqrt(soma / nivel.buf.length) * 400)) : 0;
      $('[data-nivel-barra]').style.width = `${pct}%`;
      $('.reu-nivel__barra').setAttribute('aria-valuenow', String(pct));
    }, 100);
  } catch {
    caixa.hidden = true; // sem WebAudio: só não mostra a barrinha
  }
}
function pararNivel() {
  clearInterval(nivel.timer);
  nivel.ctx?.close().catch(() => {});
  nivel = { trilha: null, ctx: null, analisador: null, buf: null, timer: null };
}

let trilhaDaPrevia = null; // trilha que o <video> do saguão já está mostrando
function pintarPrevia() {
  const v = $('[data-previa]');
  const comVideo = !!midia.video && midia.camLigada;
  // Reatribuir srcObject (mesmo com a mesma câmera) reinicia o vídeo e ele pisca: só troca quando a trilha muda de verdade.
  const trilha = comVideo ? midia.video : null;
  if (trilha !== trilhaDaPrevia) {
    trilhaDaPrevia = trilha;
    v.srcObject = trilha ? new MediaStream([trilha]) : null;
  }
  $('[data-previa-vazia]').hidden = comVideo;
  pintarInicial();
  const msgs = { bloqueado: 'Permita o acesso à câmera no navegador para aparecer aqui.', ausente: 'Nenhuma câmera encontrada.', ocupado: 'Não conseguimos abrir a câmera (outro app pode estar usando).', indisponivel: 'Este navegador não permite usar a câmera aqui. Use o endereço seguro (https).' };
  $('[data-previa-msg]').textContent = midia.erroVideo ? msgs[midia.erroVideo] : midia.video ? '' : 'Câmera desligada';
  botaoRedondo($('[data-lobby-mic]'), 'mic', midia.micLigado, midia.audio, midia.erroAudio);
  medirNivelDoSaguao();
  botaoRedondo($('[data-lobby-cam]'), 'cam', comVideo, midia.video || midia.camLigada === false, midia.erroVideo);
  const sub = $('[data-lobby-sub]');
  const faltas = [midia.erroAudio && 'o microfone', midia.erroVideo && 'a câmera'].filter(Boolean);
  sub.textContent = faltas.length ? `Sem acesso a ${faltas.join(' e ')}. Você ainda pode entrar para ver e ouvir (e conversar pelo chat).` : 'Confira como você aparece. A conversa acontece aqui mesmo, sem instalar nada.';
}

function botaoRedondo(btn, tipo, ligado, disponivel, erro) {
  btn.innerHTML = ic(ligado ? tipo : `${tipo}Off`);
  btn.setAttribute('aria-pressed', String(ligado));
  btn.disabled = !disponivel && !(tipo === 'cam' && !erro);
  const rotulo = tipo === 'mic' ? 'microfone' : 'câmera';
  btn.setAttribute('aria-label', erro ? `${rotulo}: sem acesso` : `${ligado ? 'Desligar' : 'Ligar'} ${rotulo}`);
  btn.title = btn.getAttribute('aria-label');
}

async function alternarMic() {
  if (!midia.audio) return toast('Sem acesso ao microfone. Permita nas configurações do navegador.');
  midia.micLigado = !midia.micLigado;
  midia.audio.enabled = midia.micLigado;
  aplicarEstado();
}

async function alternarCam() {
  if (midia.camLigada && midia.video) {
    pararTrilha('video'); // desliga mesmo a luz da câmera
    midia.camLigada = false;
  } else {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: restricaoVideo() });
      [midia.video] = s.getVideoTracks();
      midia.camLigada = true;
      midia.erroVideo = '';
    } catch (e) {
      midia.erroVideo = motivoErro(e);
      return toast('Não foi possível ligar a câmera. Confira a permissão do navegador.');
    }
  }
  aplicarEstado();
}

function ligarSaguao() {
  $('[data-lobby-mic]').addEventListener('click', () => (alternarMic(), pintarPrevia()));
  $('[data-lobby-cam]').addEventListener('click', async () => {
    await alternarCam();
    pintarPrevia();
  });
  aparelhos.ligarSaguao();
  $('[data-form-entrar] input[name=nome]').addEventListener('input', pintarInicial);
  $('[data-sel-mic]').addEventListener('change', async (e) => {
    midia.micId = e.target.value;
    await abrirMidia();
    pintarPrevia();
  });
  $('[data-sel-cam]').addEventListener('change', async (e) => {
    midia.camId = e.target.value;
    await abrirMidia();
    pintarPrevia();
  });
  $('[data-form-entrar]').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (S.entrando) return;
    const nome = e.currentTarget.nome.value.replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!nome) {
      $('[data-lobby-erro]').textContent = 'Digite seu nome para entrar.';
      return e.currentTarget.nome.focus();
    }
    const doCadastro = !anfitriaoPeloServidor && !!S.convidado;
    if (!doCadastro) localStorage.setItem('caju_reuniao_nome', nome); // nome do cadastro não vira "o nome que a pessoa digitou"
    if (!anfitriaoPeloServidor) {
      // Cliente: "Entrando… / Bons negócios!" antes de abrir a sala (a câmera já está pronta).
      S.entrando = true;
      mostrar('entrando');
      try {
        await efeitoDeEntrada();
      } finally {
        S.entrando = false;
      }
    }
    entrarNaSala(nome);
  });
  navigator.mediaDevices?.addEventListener?.('devicechange', listarDispositivos);
}

/* ── sala: conexão de sinalização ────────────────────────────────────────────────────────────────────────── */
function entrarNaSala(nome) {
  S.nome = nome;
  S.saindo = false;
  S.tentativas = 0;
  S.naoLidas = 0;
  S.motivoFim = '';
  $('[data-msgs]').replaceChildren(Object.assign(document.createElement('li'), { className: 'reu-msgs__vazio', textContent: 'As mensagens são vistas só por quem está na reunião agora.' }));
  mostrar('sala');
  montarBarra();
  criarTileLocal();
  ligarSala();
  conectarWs();
  relogio();
  relogioTimer = setInterval(relogio, 15_000);
  segurarTela();
}

const relogio = () => ($('[data-relogio]').textContent = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' }).format(new Date()));

async function segurarTela() {
  try {
    wakeLock = await navigator.wakeLock?.request('screen'); // celular não apaga a tela durante a reunião
  } catch {
    /* sem suporte ou negado: segue normal */
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !$('[data-tela=sala]').hidden && !S.saindo) segurarTela();
});

function conectarWs() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/reuniao/${encodeURIComponent(sala)}`);
  S.ws = ws;
  ws.onopen = () => enviar({ tipo: 'entrar', nome: S.nome });
  ws.onmessage = (e) => {
    if (ws !== S.ws) return;
    let m;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    tratar(m);
  };
  ws.onclose = (e) => ws === S.ws && aoFechar(e.code);
}

/** Manda uma mensagem à sala. Devolve true se saiu (false: a conexão não está aberta). */
const enviar = (obj) => {
  if (S.ws?.readyState !== WebSocket.OPEN) return false;
  S.ws.send(JSON.stringify(obj));
  return true;
};

const apresentacao = criarApresentacao({ sala, enviar, toast, papel: () => S.papel, fecharPainel: () => abrirPainel('') }); // quadro grande com o PDF do anfitrião

function aoFechar(codigo) {
  if (S.saindo) return;
  limparPares();
  if (codigo === 4003) return finalizar('Você foi removido da reunião', 'O anfitrião removeu você desta sala.');
  if (codigo === 4004) return finalizar('A reunião foi encerrada', S.motivoFim === 'cancelada' ? 'O agendamento foi cancelado.' : S.motivoFim === 'encerrada' ? 'O horário da sala terminou.' : 'O anfitrião encerrou a reunião para todos.');
  if (codigo === 4001) {
    liberarMidia();
    return iniciar(); // mostra o aviso certo (antes/encerrada/cancelada…)
  }
  if (codigo === 4002 || S.erroSala === 'cheia') {
    S.erroSala = 'cheia';
    encerrarSalaUi();
    return iniciar();
  }
  if (codigo === 1008 || codigo === 4005 || codigo === 1009) return finalizar('A conexão foi interrompida', 'Houve um problema na comunicação. Entre de novo para continuar.');
  // queda de rede: tenta voltar sozinho, com espera crescente
  if (S.tentativas >= 8) return finalizar('Não conseguimos reconectar', 'Confira a internet e entre de novo.');
  $('[data-rede]').hidden = false;
  const espera = Math.min(1000 * 2 ** S.tentativas, 8000);
  S.tentativas++;
  setTimeout(() => !S.saindo && conectarWs(), espera);
}

function tratar(m) {
  switch (m.tipo) {
    case 'bemvindo':
      S.id = m.id;
      S.papel = m.papel;
      S.iceServers = m.iceServers;
      S.turn = m.turn !== false;
      if (!S.turn && S.papel === 'anfitriao') alerta('turn', 'Atenção: esta sala está sem o servidor de retransmissão (TURN). Quem estiver em rede restrita (4G, empresa) pode não ouvir nem ver.', 'Entendi', () => limparAlerta('turn'));
      S.max = m.max;
      S.tentativas = 0;
      $('[data-rede]').hidden = true;
      mostrarVendeu();
      limparPares();
      for (const p of m.pares) adicionarPar(p, true);
      aplicarEstado();
      desenharPessoas();
      apresentacao.aoBemvindo(m.apresentacao ?? null);
      break;
    case 'entrou':
      adicionarPar(m.par, false);
      toast(`${m.par.nome} entrou`);
      break;
    case 'saiu': {
      const p = S.pares.get(m.id);
      if (p) toast(`${p.nome} saiu`);
      removerPar(m.id);
      break;
    }
    case 'signal':
      tratarSinal(m.de, m.dados);
      break;
    case 'estado': {
      const p = S.pares.get(m.id);
      if (p) Object.assign(p, { mic: m.mic, cam: m.cam, tela: m.tela }), pintarTile(p), desenharPessoas();
      break;
    }
    case 'renomeado': {
      if (m.id === S.id) {
        S.nome = m.nome;
        const r = $('.reu-tile__nome', S.tile);
        if (r) r.textContent = `${m.nome} (você)`;
        $('.reu-avatar', S.tile).textContent = inicial(m.nome);
        toast(`O anfitrião ajustou seu nome para ${m.nome}.`);
      } else {
        const p = S.pares.get(m.id);
        if (p) {
          p.nome = m.nome;
          const r = $('.reu-tile__nome', p.tile);
          if (r) r.textContent = m.nome;
          $('.reu-avatar', p.tile).textContent = inicial(m.nome);
        }
      }
      desenharPessoas();
      break;
    }
    case 'chat':
      novaMensagem(m);
      break;
    case 'encerrada':
      S.motivoFim = m.motivo;
      break;
    case 'vendeu':
      celebrar();
      break;
    case 'apresentacao':
      apresentacao.aoEstado(m.estado ?? null);
      break;
    case 'erro':
      if (apresentacao.aoErro(m.codigo)) break;
      if (m.codigo === 'ritmo') toast('Você está enviando mensagens rápido demais.');
      else if (m.codigo === 'sem-permissao') toast('Só o anfitrião pode fazer isso.');
      else S.erroSala = m.codigo;
      break;
  }
}

/* ── pares (outras pessoas) e WebRTC ─────────────────────────────────────────────────────────────────────── */
function adicionarPar(info, ofertar) {
  const par = { ...info, pc: null, stream: new MediaStream(), pendentes: [], tAudio: null, tVideo: null, tile: null, ofertante: false };
  par.tile = criarTile(par);
  S.pares.set(par.id, par);
  pintarTile(par);
  atualizarGrade();
  desenharPessoas();
  par.vigia = setTimeout(() => par.pc?.connectionState !== 'connected' && avisarSemConexao(par), 15_000); // 15 s sem conectar: avisa, em vez de ficar mudo sem explicar
  if (ofertar) ofertarPara(par);
}

/* ── avisos de problema (som, conexão) ──────────────────────────────────────────────────────────────────── */
/** Um aviso fixo com botão. Vários podem existir; aparece o primeiro até ser resolvido. */
function alerta(chave, texto, rotuloBotao, acao) {
  S.alertas.set(chave, { texto, rotuloBotao, acao });
  pintarAlerta();
}
function limparAlerta(chave) {
  if (S.alertas.delete(chave)) pintarAlerta();
}
function pintarAlerta() {
  const caixa = $('[data-alerta]');
  const primeiro = S.alertas.values().next().value;
  caixa.hidden = !primeiro;
  if (!primeiro) return;
  $('[data-alerta-texto]', caixa).textContent = primeiro.texto;
  const b = $('[data-alerta-acao]', caixa);
  b.textContent = primeiro.rotuloBotao;
  b.onclick = primeiro.acao;
}

/** Toca o áudio/vídeo de quem chegou. Se o navegador bloquear o som (política de autoplay), pede um toque em vez de ficar mudo. */
function tocar(v) {
  v.play().then(
    () => {
      if ([...document.querySelectorAll('.reu-tile:not(.eu) video')].every((x) => !x.paused)) limparAlerta('som');
    },
    (e) => {
      if (e?.name === 'AbortError') return; // a trilha mudou no meio: o próximo tocar() resolve
      alerta('som', 'O navegador bloqueou o som da reunião. Toque para ouvir.', 'Ativar o som', () => {
        ctxAudio?.resume?.();
        for (const x of document.querySelectorAll('.reu-tile:not(.eu) video')) x.play().catch(() => {});
        limparAlerta('som');
      });
    },
  );
}

function avisarSemConexao(par) {
  if (!S.pares.has(par.id)) return;
  alerta(`con:${par.id}`, `Não conseguimos conectar o som e a imagem com ${par.nome}. A rede de um de vocês pode estar bloqueando a chamada.`, 'Tentar de novo', () => {
    limparAlerta(`con:${par.id}`);
    S.ws?.close(); // sai e entra de novo na sala (reconecta sozinho, com ofertas novas para todos)
  });
}

/** O microfone parou de mandar som (outro app tomou o aparelho, fone desconectado, permissão do sistema). */
function vigiarMicrofone(trilha) {
  const parou = () => alerta('mic', 'Seu microfone parou de enviar som. Confira se outro programa está usando ou se o fone foi desconectado.', 'Reativar microfone', async () => {
    limparAlerta('mic');
    await abrirMidia();
    aplicarEstado();
    if (!midia.audio) toast('Sem acesso ao microfone. Permita nas configurações do navegador.');
  });
  trilha.addEventListener('mute', parou);
  trilha.addEventListener('ended', parou);
  trilha.addEventListener('unmute', () => limparAlerta('mic'));
}

function criarPc(par) {
  const pc = new RTCPeerConnection({ iceServers: S.iceServers, bundlePolicy: 'max-bundle' });
  par.pc = pc;
  pc.onicecandidate = (e) => e.candidate && enviar({ tipo: 'signal', para: par.id, dados: { candidato: e.candidate.toJSON() } });
  pc.ontrack = (e) => {
    par.stream.addTrack(e.track);
    const v = $('video', par.tile);
    if (v.srcObject !== par.stream) v.srcObject = par.stream;
    tocar(v);
    if (e.track.kind === 'audio') medirFala(par.id, par.stream, par.tile);
    e.track.onunmute = () => tocar(v);
  };
  pc.onconnectionstatechange = () => {
    const ok = pc.connectionState === 'connected';
    par.tile.classList.toggle('conectando', !ok && pc.connectionState !== 'failed');
    if (ok) limparAlerta(`con:${par.id}`);
    else if (pc.connectionState === 'failed') avisarSemConexao(par);
    if (pc.connectionState === 'failed' && par.ofertante && Date.now() - S.reiniciar > 8000) {
      S.reiniciar = Date.now();
      reiniciarIce(par);
    }
  };
  return pc;
}

function trilhaDe(tipo) {
  return tipo === 'audio' ? midia.audio : trilhaDeVideoEnviada();
}

function aplicarTrilhas(par) {
  par.tAudio?.sender.replaceTrack(trilhaDe('audio')).catch(() => {});
  par.tVideo?.sender.replaceTrack(trilhaDe('video')).catch(() => {});
}

async function ofertarPara(par) {
  try {
    par.ofertante = true;
    const pc = criarPc(par);
    par.tAudio = pc.addTransceiver('audio', { direction: 'sendrecv' });
    par.tVideo = pc.addTransceiver('video', { direction: 'sendrecv' });
    aplicarTrilhas(par);
    await pc.setLocalDescription(await pc.createOffer());
    enviarDescricao(par);
  } catch (e) {
    console.error('oferta falhou', e);
  }
}

async function reiniciarIce(par) {
  try {
    par.pc.restartIce();
    await par.pc.setLocalDescription(await par.pc.createOffer({ iceRestart: true }));
    enviarDescricao(par);
  } catch (e) {
    console.error('reinício de ICE falhou', e);
  }
}

const enviarDescricao = (par) => {
  const { type, sdp } = par.pc.localDescription;
  enviar({ tipo: 'signal', para: par.id, dados: { descricao: { type, sdp } } });
};

async function tratarSinal(de, dados) {
  const par = S.pares.get(de);
  if (!par) return;
  try {
    if (dados.descricao) {
      if (dados.descricao.type === 'offer' && !par.pc) criarPc(par);
      if (!par.pc) return;
      await par.pc.setRemoteDescription(dados.descricao);
      for (const c of par.pendentes.splice(0)) await par.pc.addIceCandidate(c).catch(() => {});
      if (dados.descricao.type === 'offer') {
        for (const t of par.pc.getTransceivers()) {
          t.direction = 'sendrecv';
          if (t.receiver.track.kind === 'audio') par.tAudio = t;
          else par.tVideo = t;
        }
        aplicarTrilhas(par);
        await par.pc.setLocalDescription(await par.pc.createAnswer());
        enviarDescricao(par);
      }
    } else if (dados.candidato) {
      if (par.pc?.remoteDescription) await par.pc.addIceCandidate(dados.candidato).catch(() => {});
      else par.pendentes.push(dados.candidato);
    }
  } catch (e) {
    console.error('sinalização falhou', e);
  }
}

function removerPar(id) {
  const par = S.pares.get(id);
  if (!par) return;
  clearTimeout(par.vigia);
  limparAlerta(`con:${par.id}`);
  par.pc?.close();
  par.tile.remove();
  pararMedidor(id);
  S.pares.delete(id);
  atualizarGrade();
  desenharPessoas();
}

function limparPares() {
  for (const id of [...S.pares.keys()]) removerPar(id);
}

/* ── tiles (vídeo de cada pessoa) ────────────────────────────────────────────────────────────────────────── */
function criarTile({ id, nome, papel }, eu = false) {
  const tile = document.createElement('div');
  tile.className = `reu-tile${eu ? ' eu' : ' conectando'}`;
  tile.dataset.id = id;
  const v = document.createElement('video');
  v.playsInline = true;
  v.autoplay = true;
  v.muted = eu; // a própria voz nunca volta pelo alto-falante
  aparelhos.aplicarSaida(v); // saída de som escolhida em "Aparelhos" (só vale para quem não é você)
  const av = document.createElement('div');
  av.className = 'reu-tile__avatar';
  const bola = document.createElement('span');
  bola.className = 'reu-avatar';
  bola.textContent = inicial(nome);
  av.append(bola);
  const rot = document.createElement('div');
  rot.className = 'reu-tile__rotulo';
  rot.insertAdjacentHTML('beforeend', `<span class="ic-mudo">${ic('micOff')}</span>`);
  const n = document.createElement('span');
  n.className = 'reu-tile__nome';
  n.textContent = eu ? `${nome} (você)` : nome;
  rot.append(n);
  if (papel === 'anfitriao') rot.append(Object.assign(document.createElement('b'), { className: 'reu-tile__anf', textContent: 'Anfitrião' }));
  tile.append(v, av, rot);
  $('[data-grade]').append(tile);
  return tile;
}

function pintarTile(p) {
  p.tile.classList.toggle('sem-video', !p.cam && !p.tela);
  p.tile.classList.toggle('mudo', !p.mic);
  p.tile.classList.toggle('tela', !!p.tela);
}

function criarTileLocal() {
  $$('.reu-tile.eu').forEach((t) => t.remove());
  S.tile = criarTile({ id: 'eu', nome: S.nome, papel: S.papel }, true);
  pintarLocal();
  atualizarGrade();
}

function pintarLocal() {
  const t = S.tile;
  if (!t) return;
  const v = $('video', t);
  const faixa = trilhaDeVideoEnviada();
  if ((v.srcObject?.getVideoTracks()[0] ?? null) !== (faixa ?? null)) v.srcObject = faixa ? new MediaStream([faixa]) : null; // mesma trilha: não reinicia o vídeo
  v.classList.toggle('espelho', !midia.tela);
  t.classList.toggle('sem-video', !faixa);
  t.classList.toggle('mudo', !midia.micLigado);
  t.classList.toggle('tela', !!midia.tela);
  const anf = $('.reu-tile__anf', t);
  if (S.papel === 'anfitriao' && !anf) $('.reu-tile__rotulo', t).append(Object.assign(document.createElement('b'), { className: 'reu-tile__anf', textContent: 'Anfitrião' }));
}

function atualizarGrade() {
  const n = Math.min(4, 1 + S.pares.size);
  $('[data-grade]').dataset.n = String(n);
  $('[data-qtd]').textContent = String(1 + S.pares.size);
}

/* ── quem está falando (anel laranja no vídeo) ───────────────────────────────────────────────────────────── */
let ctxAudio = null;
const medidores = new Map();
function medirFala(chave, stream, tile) {
  try {
    ctxAudio ??= new (window.AudioContext || window.webkitAudioContext)();
    ctxAudio.resume?.();
    pararMedidor(chave);
    const analisador = ctxAudio.createAnalyser();
    analisador.fftSize = 512;
    const fonte = ctxAudio.createMediaStreamSource(stream);
    fonte.connect(analisador); // sem ligar ao destino: só mede, não duplica o som
    medidores.set(chave, { analisador, fonte, tile, buf: new Uint8Array(analisador.fftSize), seguidos: 0 });
  } catch {
    /* sem WebAudio: só não mostra o anel */
  }
}
function pararMedidor(chave) {
  const m = medidores.get(chave);
  if (!m) return;
  m.fonte.disconnect();
  medidores.delete(chave);
}
setInterval(() => {
  for (const [chave, m] of medidores) {
    if (chave === 'eu' && !midia.micLigado) {
      m.tile.classList.remove('fala');
      continue;
    }
    m.analisador.getByteTimeDomainData(m.buf);
    let soma = 0;
    for (const x of m.buf) soma += ((x - 128) / 128) ** 2;
    const falando = Math.sqrt(soma / m.buf.length) > 0.03;
    m.seguidos = falando ? Math.min(m.seguidos + 1, 3) : Math.max(m.seguidos - 1, 0);
    m.tile.classList.toggle('fala', m.seguidos >= 2);
  }
}, 150);

/* ── barra de controles ──────────────────────────────────────────────────────────────────────────────────── */
let barraPronta = false;
function montarBarra() {
  $$('[data-ctl]').forEach((b) => {
    const nome = { mic: 'mic', cam: 'cam', tela: 'tela', chat: 'chat', pessoas: 'pessoas', apresentacao: 'apresentacao', vendeu: 'vendeu', sair: 'sair' }[b.dataset.ctl];
    $('.reu-ctl__ic', b).innerHTML = ic(nome);
  });
  $('[data-fechar-painel]').innerHTML = ic('fechar');
  $('.reu-aparelhos__ic').innerHTML = ic('aparelhos');
  $('[data-enviar]').innerHTML = ic('enviar');
  const telaOk = !!navigator.mediaDevices?.getDisplayMedia;
  const bt = $('[data-ctl=tela]');
  bt.disabled = !telaOk;
  bt.title = telaOk ? '' : 'Compartilhar tela não está disponível neste aparelho';
  if (barraPronta) return;
  barraPronta = true;
  $('[data-ctl=mic]').addEventListener('click', alternarMic);
  $('[data-ctl=cam]').addEventListener('click', alternarCam);
  bt.addEventListener('click', alternarTela);
  $('[data-ctl=chat]').addEventListener('click', () => abrirPainel(S.painel === 'chat' ? '' : 'chat'));
  $('[data-ctl=pessoas]').addEventListener('click', () => abrirPainel(S.painel === 'pessoas' ? '' : 'pessoas'));
  $('[data-ctl=sair]').addEventListener('click', pedirSaida);
  $('[data-ctl=vendeu]').addEventListener('click', disparaVendeu);
  $('[data-fechar-painel]').addEventListener('click', () => abrirPainel(''));
  $$('[data-aba]').forEach((b) => b.addEventListener('click', () => abrirPainel(b.dataset.aba)));
}

/** Reflete mic/câmera/tela nos botões, no tile próprio, nos pares (trilhas) e avisa os outros. */
function aplicarEstado() {
  const mic = $('[data-ctl=mic]');
  const cam = $('[data-ctl=cam]');
  const tela = $('[data-ctl=tela]');
  const camOn = !!midia.video && midia.camLigada;
  mic.setAttribute('aria-pressed', String(midia.micLigado));
  $('.reu-ctl__ic', mic).innerHTML = ic(midia.micLigado ? 'mic' : 'micOff');
  cam.setAttribute('aria-pressed', String(camOn));
  $('.reu-ctl__ic', cam).innerHTML = ic(camOn ? 'cam' : 'camOff');
  tela.setAttribute('aria-pressed', String(!!midia.tela));
  mic.setAttribute('aria-label', midia.micLigado ? 'Desligar microfone' : 'Ligar microfone');
  cam.setAttribute('aria-label', camOn ? 'Desligar câmera' : 'Ligar câmera');
  tela.setAttribute('aria-label', midia.tela ? 'Parar de compartilhar' : 'Compartilhar tela');
  $('.reu-ctl__rot', tela).textContent = midia.tela ? 'Parar' : 'Compartilhar';
  for (const par of S.pares.values()) aplicarTrilhas(par);
  pintarLocal();
  if (S.tile && midia.audio) medirFala('eu', new MediaStream([midia.audio]), S.tile);
  else pararMedidor('eu');
  enviar({ tipo: 'estado', mic: midia.micLigado, cam: camOn, tela: !!midia.tela });
  desenharPessoas();
}

async function alternarTela() {
  if (midia.tela) return pararTela();
  try {
    const s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: false });
    [midia.tela] = s.getVideoTracks();
    midia.tela.onended = pararTela; // o usuário clicou em "parar compartilhamento" na barra do navegador
    aplicarEstado();
  } catch (e) {
    if (e?.name !== 'NotAllowedError') toast('Não foi possível compartilhar a tela.');
  }
}
function pararTela() {
  if (!midia.tela) return;
  midia.tela.onended = null;
  midia.tela.stop();
  midia.tela = null;
  aplicarEstado();
}

/* ── painel: chat e pessoas ──────────────────────────────────────────────────────────────────────────────── */
function abrirPainel(aba) {
  S.painel = aba;
  $('[data-painel]').hidden = !aba;
  $$('[data-aba]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.aba === aba)));
  $$('[data-aba-conteudo]').forEach((c) => (c.hidden = c.dataset.abaConteudo !== aba));
  $('[data-ctl=chat]').setAttribute('aria-pressed', String(aba === 'chat'));
  $('[data-ctl=pessoas]').setAttribute('aria-pressed', String(aba === 'pessoas'));
  if (aba === 'chat') {
    S.naoLidas = 0;
    pintarNaoLidas();
    const msgs = $('[data-msgs]');
    msgs.scrollTop = msgs.scrollHeight;
    if (matchMedia('(min-width: 761px)').matches) $('[data-form-chat] input').focus();
  }
  if (aba === 'pessoas') desenharPessoas();
}

function pintarNaoLidas() {
  const b = $('[data-nao-lidas]');
  b.hidden = S.naoLidas === 0;
  b.textContent = S.naoLidas > 9 ? '9+' : String(S.naoLidas);
}

const fHora = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' });
function novaMensagem(m) {
  const lista = $('[data-msgs]');
  $('.reu-msgs__vazio', lista)?.remove();
  const minha = m.de === S.id;
  const perto = lista.scrollHeight - lista.scrollTop - lista.clientHeight < 80;
  const li = document.createElement('li');
  li.className = `reu-msg${minha ? ' minha' : ''}`;
  const quem = document.createElement('span');
  quem.className = 'reu-msg__quem';
  quem.textContent = `${minha ? 'Você' : String(m.nome)} · ${fHora.format(new Date(m.em))}`;
  const texto = document.createElement('p');
  texto.className = 'reu-msg__texto';
  texto.textContent = String(m.texto);
  li.append(quem, texto);
  lista.append(li);
  if (minha || perto) lista.scrollTop = lista.scrollHeight;
  if (!minha && S.painel !== 'chat') {
    S.naoLidas++;
    pintarNaoLidas();
  }
}

let removerPendente = null;
let renomeando = null; // id de quem o anfitrião está renomeando agora
function desenharPessoas() {
  const ul = $('[data-pessoas]');
  if (!ul || $('[data-tela=sala]').hidden) return;
  const digitado = $('.reu-renomear input', ul)?.value; // a lista se redesenha quando alguém liga o microfone: não perde o que se digitou
  const linha = ({ id, nome, papel, mic, eu }) => {
    const li = document.createElement('li');
    const av = Object.assign(document.createElement('span'), { className: 'reu-avatar', textContent: inicial(nome) });
    const n = document.createElement('span');
    n.className = 'reu-pessoas__nome';
    n.append(nome);
    if (eu) n.append(' ', Object.assign(document.createElement('small'), { textContent: '(você)' }));
    li.append(av, n);
    if (papel === 'anfitriao') li.append(Object.assign(document.createElement('b'), { className: 'reu-tile__anf', textContent: 'Anfitrião' }));
    if (!mic) li.insertAdjacentHTML('beforeend', ic('micOff'));
    if (!eu && S.papel === 'anfitriao' && renomeando === id) {
      n.replaceChildren(); // some o nome: entra o formulário no lugar
      const campo = Object.assign(document.createElement('input'), { type: 'text', maxLength: 40, value: digitado ?? nome, autocomplete: 'off' });
      campo.setAttribute('aria-label', `Novo nome para ${nome}`);
      const salvar = Object.assign(document.createElement('button'), { type: 'submit', textContent: 'Salvar' });
      const cancelar = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Cancelar' });
      cancelar.addEventListener('click', () => ((renomeando = null), desenharPessoas()));
      const f = Object.assign(document.createElement('form'), { className: 'reu-renomear' });
      f.append(campo, salvar, cancelar);
      f.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const novo = campo.value.replace(/\s+/g, ' ').trim().slice(0, 40);
        renomeando = null;
        if (novo && novo !== nome) enviar({ tipo: 'renomear', id, nome: novo });
        desenharPessoas();
      });
      li.replaceChildren(av, f);
      setTimeout(() => campo.isConnected && (campo.focus(), campo.setSelectionRange(campo.value.length, campo.value.length)), 0);
      return li;
    }
    if (!eu && S.papel === 'anfitriao') {
      const ren = Object.assign(document.createElement('button'), { type: 'button', className: 'reu-renomear-abrir', textContent: 'Renomear' });
      ren.addEventListener('click', () => ((renomeando = id), desenharPessoas()));
      li.append(ren);
      const b = Object.assign(document.createElement('button'), { type: 'button', className: 'reu-remover', textContent: removerPendente === id ? 'Confirmar' : 'Remover' });
      b.classList.toggle('confirma', removerPendente === id);
      b.addEventListener('click', () => {
        if (removerPendente === id) {
          removerPendente = null;
          enviar({ tipo: 'remover', id });
        } else {
          removerPendente = id;
          setTimeout(() => removerPendente === id && ((removerPendente = null), desenharPessoas()), 3500);
          desenharPessoas();
        }
      });
      li.append(b);
    }
    return li;
  };
  ul.replaceChildren(linha({ id: 'eu', nome: S.nome, papel: S.papel, mic: midia.micLigado, eu: true }), ...[...S.pares.values()].map(linha));
}

function ligarSala() {
  if (ligarSala.feito) return;
  ligarSala.feito = true;
  apresentacao.ligar();
  aparelhos.ligar();
  $('[data-form-chat]').addEventListener('submit', (e) => {
    e.preventDefault();
    const campo = e.currentTarget.texto;
    const texto = campo.value.trim();
    if (!texto) return;
    enviar({ tipo: 'chat', texto });
    campo.value = '';
  });
  $('[data-dialogo-sair]').addEventListener('close', (e) => {
    const v = e.currentTarget.returnValue;
    if (v === 'encerrar') {
      enviar({ tipo: 'encerrar' });
      setTimeout(() => finalizar('Reunião encerrada', 'Você encerrou a reunião para todos.'), 300);
    } else if (v === 'sair') finalizar();
  });
  $('[data-voltar-entrar]').addEventListener('click', iniciar);
  addEventListener('pagehide', () => S.ws?.close());
}

/* ── "Vendeu": celebração para todos na ligação ───────────────────────────────────────────────────────────── */
// Só o anfitrião vê o botão (e o servidor confere de novo). Quem clica manda `vendeu`; o servidor devolve para TODOS,
// inclusive para quem clicou, e cada navegador toca a animação por conta própria.
const mostrarVendeu = () => {
  const anfitriao = S.papel === 'anfitriao';
  $('[data-ctl=vendeu]').hidden = !anfitriao;
  $('[data-ctl=apresentacao]').hidden = !anfitriao;
  $('.reu-barra').classList.toggle('com-vendeu', anfitriao);
  $('.reu-barra').classList.toggle('com-apres', anfitriao);
};

function disparaVendeu() {
  const b = $('[data-ctl=vendeu]');
  b.disabled = true; // o servidor também segura repetições (6 s)
  setTimeout(() => (b.disabled = false), 6000);
  enviar({ tipo: 'vendeu' });
}

const CORES_FESTA = ['#ff6a1a', '#ffc83d', '#ffffff', '#0b1a33', '#ff9a57', '#2f6bdf'];
let festaTimer = null;
let festaQuadro = 0;
function celebrar() {
  const festa = $('[data-festa]');
  if ($('[data-tela=sala]').hidden) return;
  clearTimeout(festaTimer);
  cancelAnimationFrame(festaQuadro);
  festa.hidden = false;
  festa.classList.remove('rodando');
  void festa.offsetWidth; // reinicia as animações CSS se for a segunda vez
  festa.classList.add('rodando');
  const fim = () => {
    festa.hidden = true;
    festa.classList.remove('rodando');
    cancelAnimationFrame(festaQuadro);
  };
  festa.onclick = fim; // toque para dispensar
  festaTimer = setTimeout(fim, 6500);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return; // sem confete: só a mensagem

  const cv = $('[data-festa-canvas]');
  const ctx = cv.getContext('2d');
  const dpr = Math.min(devicePixelRatio || 1, 2);
  cv.width = innerWidth * dpr;
  cv.height = innerHeight * dpr;
  ctx.scale(dpr, dpr);
  const W = innerWidth;
  const H = innerHeight;
  const peca = (x, y, vx, vy) => ({ x, y, vx, vy, r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.4, w: 6 + Math.random() * 7, h: 4 + Math.random() * 6, cor: CORES_FESTA[(Math.random() * CORES_FESTA.length) | 0], redonda: Math.random() < 0.25 });
  const pecas = [];
  const rajada = (x, ang) => {
    for (let i = 0; i < 46; i++) {
      const a = ang + (Math.random() - 0.5) * 0.9;
      const v = 9 + Math.random() * 11;
      pecas.push(peca(x, H + 10, Math.cos(a) * v, Math.sin(a) * v));
    }
  };
  rajada(0, -Math.PI / 3); // canhões nos dois cantos de baixo
  rajada(W, (-2 * Math.PI) / 3);
  const inicio = performance.now();
  let chuva = 0;
  const quadro = (t) => {
    const dt = t - inicio;
    if (dt < 2600 && pecas.length < 220 && chuva++ % 3 === 0) for (let i = 0; i < 3; i++) pecas.push(peca(Math.random() * W, -12, (Math.random() - 0.5) * 3, 2 + Math.random() * 3)); // chuva do topo
    if (dt > 700 && dt < 900 && pecas.length < 200) {
      rajada(0, -Math.PI / 2.6);
      rajada(W, (-1.6 * Math.PI) / 2.6 - 0.6);
    }
    ctx.clearRect(0, 0, W, H);
    for (let i = pecas.length - 1; i >= 0; i--) {
      const p = pecas[i];
      p.vy += 0.32;
      p.vx *= 0.992;
      p.vy *= 0.992;
      p.x += p.vx;
      p.y += p.vy;
      p.r += p.vr;
      if (p.y > H + 30) {
        pecas.splice(i, 1);
        continue;
      }
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.r);
      ctx.globalAlpha = Math.min(1, (H + 30 - p.y) / 120);
      ctx.fillStyle = p.cor;
      if (p.redonda) {
        ctx.beginPath();
        ctx.arc(0, 0, p.w / 2, 0, 7);
        ctx.fill();
      } else ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }
    if (pecas.length || dt < 2600) festaQuadro = requestAnimationFrame(quadro);
  };
  festaQuadro = requestAnimationFrame(quadro);
}

/* ── sair ────────────────────────────────────────────────────────────────────────────────────────────────── */
function pedirSaida() {
  const d = $('[data-dialogo-sair]');
  if (S.papel === 'anfitriao' && S.pares.size > 0 && d.showModal) {
    d.returnValue = 'cancelar';
    return d.showModal();
  }
  finalizar();
}

function liberarMidia() {
  aparelhos.fechar();
  pararTela();
  pararTrilha('audio');
  pararTrilha('video');
  midia.micLigado = true;
  midia.camLigada = true;
}

function encerrarSalaUi() {
  apresentacao.limpar();
  clearInterval(relogioTimer);
  wakeLock?.release?.().catch(() => {});
  wakeLock = null;
  $$('[data-grade] .reu-tile').forEach((t) => t.remove());
  S.tile = null;
  abrirPainel('');
}

function finalizar(titulo = 'Você saiu da reunião', texto = 'Obrigado por conversar com a gente.') {
  S.saindo = true;
  const ws = S.ws;
  S.ws = null;
  ws?.close(1000);
  limparPares();
  for (const chave of [...medidores.keys()]) pararMedidor(chave);
  liberarMidia();
  encerrarSalaUi();
  $('[data-rede]').hidden = true;
  $('[data-saiu-titulo]').textContent = titulo;
  $('[data-saiu-texto]').textContent = texto;
  mostrar('saiu');
}

iniciar();
