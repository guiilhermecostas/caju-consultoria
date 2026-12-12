// Escolha do microfone e do alto-falante da ligação (ex.: microfone do headset e som pelo alto-falante do MacBook).
// A lista vem do navegador (enumerateDevices) depois de a pessoa liberar o microfone; a escolha vale na hora, mesmo no meio da
// ligação, e fica guardada neste navegador (localStorage). Os ids dos aparelhos NUNCA vão ao servidor. Rótulos vêm do sistema
// operacional: só entram na tela por textContent.
import { CHAVE_AUDIO, ROTULO_PADRAO, idDisponivel, lerPreferencia, separarDispositivos, textoPreferencia } from '../../shared/audio-dispositivos.js';
import { el } from './dom.js';
import { avisar } from './ui.js';

const saidaSuportada = () => typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype; // Chrome/Edge; Safari e Firefox usam a saída do sistema

function lerGuardada() {
  try {
    return lerPreferencia(localStorage.getItem(CHAVE_AUDIO));
  } catch {
    return lerPreferencia(null); // armazenamento bloqueado: segue com o padrão
  }
}

function temPreferencia() {
  try {
    return localStorage.getItem(CHAVE_AUDIO) !== null;
  } catch {
    return false;
  }
}

function guardar(escolha) {
  try {
    localStorage.setItem(CHAVE_AUDIO, textoPreferencia(escolha));
  } catch {
    /* sem armazenamento: vale só nesta ligação */
  }
}

export function criarAudio() {
  let escolha = lerGuardada(); // o que vale agora (só aparelhos que existem); a preferência guardada só muda quando a pessoa escolhe (relida a cada ligação)
  let lista = { entradas: [], saidas: [] };
  let dispositivo = null; // Device do SDK da Twilio (existe depois que o servidor entrega o token)
  let fila = Promise.resolve(); // trocas de aparelho uma de cada vez, na ordem
  let ouvindo = false;
  let testando = false;

  const selEntrada = el('select', { className: 'adm-select adm-lig__sel', id: 'lig-entrada' });
  const selSaida = el('select', { className: 'adm-select adm-lig__sel', id: 'lig-saida' });
  const nivel = el('span', { className: 'adm-lig__nivel' });
  const medidor = el('div', { className: 'adm-lig__medidor' }, nivel);
  medidor.setAttribute('aria-hidden', 'true'); // o nível em tempo real não precisa ser lido por leitor de tela
  const aviso = el('p', { className: 'adm-pequeno adm-lig__aviso-audio', textContent: 'Este navegador não deixa escolher a saída de som. Ela segue o padrão do sistema (no Mac: Ajustes do Sistema → Som). Para escolher aqui, use o Chrome ou o Edge.' });
  const testar = el('button', { type: 'button', className: 'adm-btn adm-btn--mini adm-btn--fantasma', textContent: 'Testar som' });
  const campoSaida = el('label', { className: 'adm-campo adm-lig__campo', htmlFor: 'lig-saida' }, el('span', { textContent: 'Saída de som (alto-falante)' }), selSaida);

  const raiz = el(
    'details',
    { className: 'adm-lig__audio', hidden: true },
    el('summary', { textContent: 'Microfone e som' }),
    el(
      'div',
      { className: 'adm-lig__audio-corpo' },
      el('label', { className: 'adm-campo adm-lig__campo', htmlFor: 'lig-entrada' }, el('span', { textContent: 'Microfone' }), selEntrada),
      medidor,
      campoSaida,
      aviso,
      testar,
    ),
  );

  const opcao = (valor, rotulo) => el('option', { value: valor, textContent: rotulo });

  function pintar() {
    selEntrada.replaceChildren(opcao('', ROTULO_PADRAO), ...lista.entradas.map((d) => opcao(d.id, d.rotulo)));
    selSaida.replaceChildren(opcao('', ROTULO_PADRAO), ...lista.saidas.map((d) => opcao(d.id, d.rotulo)));
    selEntrada.value = escolha.entrada;
    selSaida.value = escolha.saida;
    const podeSaida = saidaSuportada();
    campoSaida.hidden = !podeSaida;
    testar.hidden = !(window.AudioContext ?? window.webkitAudioContext);
    aviso.hidden = podeSaida;
  }

  /** Relê os aparelhos. Devolve quais escolhas deixaram de existir (headset desligado, por exemplo). */
  async function listar() {
    lista = separarDispositivos(await navigator.mediaDevices.enumerateDevices());
    const perdeu = { entrada: !!escolha.entrada && !idDisponivel(escolha.entrada, lista.entradas), saida: !!escolha.saida && !idDisponivel(escolha.saida, lista.saidas) };
    escolha = { entrada: idDisponivel(escolha.entrada, lista.entradas), saida: idDisponivel(escolha.saida, lista.saidas) };
    pintar();
    return perdeu;
  }

  const emFila = (tarefa) => {
    fila = fila.then(tarefa).catch(() => {});
    return fila;
  };

  /** O SDK monta a própria lista de aparelhos um instante depois de criar o Device: espera o id aparecer (até 2 s) antes de pedir. */
  async function esperarNoSdk(d, mapa, id) {
    for (let i = 0; i < 20 && dispositivo === d && !d.audio[mapa]?.has(id); i++) await new Promise((ok) => setTimeout(ok, 100));
  }

  async function usarEntrada(id) {
    const d = dispositivo;
    if (!d) return;
    try {
      if (id) {
        await esperarNoSdk(d, 'availableInputDevices', id);
        await d.audio.setInputDevice(id);
      } else {
        await d.audio.unsetInputDevice();
      }
    } catch {
      if (dispositivo !== d) return; // a ligação já acabou: não há o que avisar
      escolha.entrada = '';
      selEntrada.value = '';
      avisar('Não consegui usar esse microfone. Voltei para o padrão do sistema.', 'erro');
      try {
        await d.audio.unsetInputDevice();
      } catch {
        /* o padrão já era o que estava valendo */
      }
    }
  }

  async function usarSaida(id) {
    const d = dispositivo;
    if (!d?.audio?.isOutputSelectionSupported) return;
    try {
      if (id) await esperarNoSdk(d, 'availableOutputDevices', id);
      await d.audio.speakerDevices.set(id || 'default');
    } catch {
      if (dispositivo !== d) return;
      escolha.saida = '';
      selSaida.value = '';
      avisar('Não consegui usar essa saída de som. Voltei para o padrão do sistema.', 'erro');
    }
  }

  const quandoMudaOSistema = async () => {
    try {
      const perdeu = await listar();
      if (perdeu.entrada || perdeu.saida) {
        avisar('O aparelho escolhido foi desconectado. Voltei para o padrão do sistema.', 'erro');
        if (perdeu.entrada) emFila(() => usarEntrada(''));
        if (perdeu.saida) emFila(() => usarSaida(''));
      }
    } catch {
      /* a lista antiga continua valendo */
    }
  };

  selEntrada.addEventListener('change', () => {
    escolha.entrada = idDisponivel(selEntrada.value, lista.entradas);
    guardar(escolha);
    emFila(() => usarEntrada(escolha.entrada));
  });
  selSaida.addEventListener('change', () => {
    escolha.saida = idDisponivel(selSaida.value, lista.saidas);
    guardar(escolha);
    emFila(() => usarSaida(escolha.saida));
  });

  /** Toca dois tons curtos na saída escolhida (não depende de nenhum arquivo externo). */
  async function tocarTeste() {
    if (testando) return;
    const Contexto = window.AudioContext ?? window.webkitAudioContext;
    if (!Contexto) return;
    testando = true;
    testar.disabled = true;
    const ctx = new Contexto();
    let tocador = null;
    try {
      const osc = ctx.createOscillator();
      const ganho = ctx.createGain();
      osc.connect(ganho);
      if (saidaSuportada() && escolha.saida) {
        const destino = ctx.createMediaStreamDestination();
        ganho.connect(destino);
        tocador = new Audio();
        tocador.srcObject = destino.stream;
        await tocador.setSinkId(escolha.saida);
        await tocador.play();
      } else {
        ganho.connect(ctx.destination);
      }
      const t = ctx.currentTime;
      osc.frequency.setValueAtTime(660, t);
      osc.frequency.setValueAtTime(880, t + 0.25);
      ganho.gain.setValueAtTime(0, t);
      ganho.gain.linearRampToValueAtTime(0.2, t + 0.03);
      ganho.gain.setValueAtTime(0.2, t + 0.45);
      ganho.gain.linearRampToValueAtTime(0, t + 0.5);
      await ctx.resume?.(); // alguns navegadores deixam o contexto pausado até o primeiro clique
      osc.start(t);
      osc.stop(t + 0.55);
      await Promise.race([new Promise((ok) => (osc.onended = ok)), new Promise((ok) => setTimeout(ok, 2000))]); // nunca deixa o botão preso
    } catch {
      avisar('Não consegui tocar o som de teste nessa saída.', 'erro');
    } finally {
      tocador?.pause();
      if (tocador) tocador.srcObject = null;
      ctx.close().catch(() => {});
      testando = false;
      testar.disabled = false;
    }
  }
  testar.addEventListener('click', tocarTeste);

  return {
    raiz,
    /** Chame depois de a pessoa liberar o microfone (só então o navegador mostra o nome dos aparelhos). */
    async preparar() {
      escolha = lerGuardada();
      let perdeu = { entrada: false, saida: false };
      try {
        perdeu = await listar();
      } catch {
        lista = { entradas: [], saidas: [] };
        escolha = { entrada: '', saida: '' };
        pintar();
      }
      raiz.open = !temPreferencia() || perdeu.entrada || perdeu.saida; // aberta na 1ª vez e quando o aparelho de sempre não está aqui; senão recolhida
      raiz.hidden = false;
      if (!ouvindo && navigator.mediaDevices?.addEventListener) {
        navigator.mediaDevices.addEventListener('devicechange', quandoMudaOSistema);
        ouvindo = true;
      }
    },
    /** O Device do SDK acabou de ser criado: aplica a escolha ANTES de a chamada começar. */
    async aplicar(d) {
      dispositivo = d;
      await emFila(async () => {
        if (escolha.entrada) await usarEntrada(escolha.entrada); // sem escolha, o SDK já usa o padrão do sistema
        if (escolha.saida) await usarSaida(escolha.saida);
      });
    },
    /** Medidor do microfone durante a chamada (o SDK avisa o volume a cada 50 ms). */
    acompanhar(chamada) {
      let ultimo = -1;
      chamada.on('volume', (entrada) => {
        const v = Math.round(Math.min(1, Math.max(0, Number(entrada) || 0)) * 40) / 40; // degraus de 2,5%: poucas escritas no DOM
        if (v !== ultimo) {
          ultimo = v;
          nivel.style.transform = `scaleX(${v})`;
        }
      });
    },
    /** Fim da ligação: solta os ouvintes e esconde a seção. */
    parar() {
      if (ouvindo) navigator.mediaDevices.removeEventListener('devicechange', quandoMudaOSistema);
      ouvindo = false;
      dispositivo = null;
      nivel.style.transform = 'scaleX(0)';
      raiz.hidden = true;
    },
  };
}
