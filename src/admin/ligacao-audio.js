// Escolha do microfone e do alto-falante da ligação (ex.: microfone do headset e som pelo alto-falante do MacBook).
// A lista vem do navegador (enumerateDevices) depois de a pessoa liberar o microfone; a escolha vale na hora, mesmo no meio da
// ligação, e fica guardada neste navegador (localStorage). Os ids dos aparelhos NUNCA vão ao servidor. Rótulos vêm do sistema
// operacional: só entram na tela por textContent.
import { CHAVE_AUDIO, ROTULO_PADRAO, idDisponivel, lerPreferencia, separarDispositivos, textoPreferencia } from '../../shared/audio-dispositivos.js';
import { ARQUIVO_SOM, CHAVE_SOM, CHAVE_SOM_ARQUIVO, SOM_ARQUIVO, SOM_PADRAO, SONS, conferirArquivoDeSom, conferirDuracaoDoSom, duracaoDoSom, lerArquivoGuardado, lerSom, receitaDoSom, textoArquivoGuardado } from '../../shared/som-ligacao.js';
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

function lerSomGuardado() {
  try {
    return lerSom(localStorage.getItem(CHAVE_SOM));
  } catch {
    return SOM_PADRAO;
  }
}

function lerArquivoDeSom() {
  try {
    return lerArquivoGuardado(localStorage.getItem(CHAVE_SOM_ARQUIVO));
  } catch {
    return null;
  }
}

const paraBase64 = (bytes) => {
  let texto = '';
  for (let i = 0; i < bytes.length; i += 0x8000) texto += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(texto);
};
const deBase64 = (texto) => Uint8Array.from(atob(texto), (c) => c.charCodeAt(0)).buffer;

export function criarAudio() {
  let escolha = lerGuardada(); // o que vale agora (só aparelhos que existem); a preferência guardada só muda quando a pessoa escolhe (relida a cada ligação)
  let lista = { entradas: [], saidas: [] };
  let dispositivo = null; // Device do SDK da Twilio (existe depois que o servidor entrega o token)
  let fila = Promise.resolve(); // trocas de aparelho uma de cada vez, na ordem
  let ouvindo = false;
  let testando = false;
  let som = lerSomGuardado(); // som curto ao ligar ('padrao' = o original da Twilio, 'nenhum' = mudo, 'arquivo' = o enviado pela pessoa)
  let arquivoDeSom = lerArquivoDeSom();
  if (som === SOM_ARQUIVO && !arquivoDeSom) som = SOM_PADRAO;

  const selEntrada = el('select', { className: 'adm-select adm-lig__sel', id: 'lig-entrada' });
  const selSaida = el('select', { className: 'adm-select adm-lig__sel', id: 'lig-saida' });
  const nivel = el('span', { className: 'adm-lig__nivel' });
  const medidor = el('div', { className: 'adm-lig__medidor' }, nivel);
  medidor.setAttribute('aria-hidden', 'true'); // o nível em tempo real não precisa ser lido por leitor de tela
  const aviso = el('p', { className: 'adm-pequeno adm-lig__aviso-audio', textContent: 'Este navegador não deixa escolher a saída de som. Ela segue o padrão do sistema (no Mac: Ajustes do Sistema → Som). Para escolher aqui, use o Chrome ou o Edge.' });
  const testar = el('button', { type: 'button', className: 'adm-btn adm-btn--mini adm-btn--fantasma', textContent: 'Testar som' });
  const campoSaida = el('label', { className: 'adm-campo adm-lig__campo', htmlFor: 'lig-saida' }, el('span', { textContent: 'Saída de som (alto-falante)' }), selSaida);

  const selSom = el('select', { className: 'adm-select adm-lig__sel', id: 'lig-som' });
  const ouvirSom = el('button', { type: 'button', className: 'adm-btn adm-btn--mini adm-btn--fantasma', textContent: 'Ouvir' });
  const escolherSom = el('button', { type: 'button', className: 'adm-btn adm-btn--mini adm-btn--fantasma', textContent: 'Usar meu próprio som' });
  const removerSom = el('button', { type: 'button', className: 'adm-btn adm-btn--mini adm-btn--fantasma', textContent: 'Remover meu som', hidden: true });
  const arquivoSom = el('input', { type: 'file', accept: 'audio/*', hidden: true });
  arquivoSom.setAttribute('aria-label', 'Escolher um arquivo de som curto');
  const notaSom = el('p', { className: 'adm-pequeno', textContent: `Toca no seu fone quando a ligação começa. Seu próprio som: até ${ARQUIVO_SOM.maxSegundos} s e ${Math.round(ARQUIVO_SOM.maxBytes / 1024)} KB; fica só neste navegador. O toque de chamando que você ouve vem da operadora e não dá para trocar.` });
  const blocoSom = el(
    'div',
    { className: 'adm-lig__som' },
    el('label', { className: 'adm-campo adm-lig__campo', htmlFor: 'lig-som' }, el('span', { textContent: 'Som ao ligar' }), selSom),
    el('div', { className: 'adm-lig__som-acoes' }, ouvirSom, escolherSom, removerSom),
    arquivoSom,
    notaSom,
  );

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
      blocoSom,
    ),
  );

  const opcao = (valor, rotulo) => el('option', { value: valor, textContent: rotulo });

  function pintar() {
    selEntrada.replaceChildren(opcao('', ROTULO_PADRAO), ...lista.entradas.map((d) => opcao(d.id, d.rotulo)));
    selSaida.replaceChildren(opcao('', ROTULO_PADRAO), ...lista.saidas.map((d) => opcao(d.id, d.rotulo)));
    selEntrada.value = escolha.entrada;
    selSaida.value = escolha.saida;
    pintarSom();
    const podeSaida = saidaSuportada();
    campoSaida.hidden = !podeSaida;
    testar.hidden = !(window.AudioContext ?? window.webkitAudioContext);
    aviso.hidden = podeSaida;
  }

  function pintarSom() {
    const opcoes = SONS.map((x) => opcao(x.id, x.rotulo));
    if (arquivoDeSom) opcoes.splice(opcoes.length - 1, 0, opcao(SOM_ARQUIVO, `Meu som: ${arquivoDeSom.nome}`)); // antes de "Sem som"
    selSom.replaceChildren(...opcoes);
    selSom.value = som;
    removerSom.hidden = !arquivoDeSom;
    ouvirSom.disabled = som === 'padrao' || som === 'nenhum';
    ouvirSom.title = som === 'padrao' ? 'O som padrão é tocado pela Twilio quando a ligação começa' : '';
    const temAudio = !!(window.AudioContext ?? window.webkitAudioContext);
    blocoSom.hidden = !temAudio;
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

  /**
   * Toca um som curto na saída escolhida (ou no padrão do sistema). `agendar(ctx, destino)` programa as notas e devolve
   * quantos segundos elas duram. Não depende de nenhum arquivo externo; o contexto de áudio é fechado no fim.
   */
  async function tocarNaSaida(agendar) {
    const Contexto = window.AudioContext ?? window.webkitAudioContext;
    if (!Contexto) return;
    const ctx = new Contexto();
    let tocador = null;
    try {
      let destino = ctx.destination;
      if (saidaSuportada() && escolha.saida) {
        destino = ctx.createMediaStreamDestination();
        tocador = new Audio();
        tocador.srcObject = destino.stream;
        await tocador.setSinkId(escolha.saida);
        await tocador.play();
      }
      await ctx.resume?.(); // alguns navegadores deixam o contexto pausado até o primeiro clique
      const segundos = await agendar(ctx, destino);
      await new Promise((ok) => setTimeout(ok, Math.min(6000, segundos * 1000 + 150))); // nunca deixa o contexto preso
    } finally {
      tocador?.pause();
      if (tocador) tocador.srcObject = null;
      ctx.close().catch(() => {});
    }
  }

  /** Dois tons curtos para conferir a saída de som. */
  async function tocarTeste() {
    if (testando) return;
    testando = true;
    testar.disabled = true;
    try {
      await tocarNaSaida((ctx, destino) => {
        const osc = ctx.createOscillator();
        const ganho = ctx.createGain();
        osc.connect(ganho);
        ganho.connect(destino);
        const t = ctx.currentTime;
        osc.frequency.setValueAtTime(660, t);
        osc.frequency.setValueAtTime(880, t + 0.25);
        ganho.gain.setValueAtTime(0, t);
        ganho.gain.linearRampToValueAtTime(0.2, t + 0.03);
        ganho.gain.setValueAtTime(0.2, t + 0.45);
        ganho.gain.linearRampToValueAtTime(0, t + 0.5);
        osc.start(t);
        osc.stop(t + 0.55);
        return 0.55;
      });
    } catch {
      avisar('Não consegui tocar o som de teste nessa saída.', 'erro');
    } finally {
      testando = false;
      testar.disabled = false;
    }
  }

  /** Programa as notas da receita escolhida (ataque rápido, queda suave: sem estalo no começo nem no fim). */
  function agendarReceita(receita, ctx, destino) {
    const t0 = ctx.currentTime + 0.02;
    for (const p of receita.passos) {
      const osc = ctx.createOscillator();
      const ganho = ctx.createGain();
      osc.type = p.onda;
      osc.frequency.setValueAtTime(p.freq, t0 + p.inicio);
      if (p.freqFim) osc.frequency.exponentialRampToValueAtTime(p.freqFim, t0 + p.inicio + p.duracao);
      ganho.gain.setValueAtTime(0.0001, t0 + p.inicio);
      ganho.gain.exponentialRampToValueAtTime(p.ganho, t0 + p.inicio + 0.012);
      ganho.gain.exponentialRampToValueAtTime(0.0001, t0 + p.inicio + p.duracao);
      osc.connect(ganho);
      ganho.connect(destino);
      osc.start(t0 + p.inicio);
      osc.stop(t0 + p.inicio + p.duracao + 0.02);
    }
    return duracaoDoSom(receita) + 0.04;
  }

  /** Toca o arquivo que a pessoa guardou (só decodificado pelo Web Audio, nunca usado como endereço). */
  async function agendarArquivo(ctx, destino) {
    const buffer = await ctx.decodeAudioData(deBase64(arquivoDeSom.dados));
    const fonte = ctx.createBufferSource();
    const ganho = ctx.createGain();
    ganho.gain.value = 0.9;
    fonte.buffer = buffer;
    fonte.connect(ganho);
    ganho.connect(destino);
    fonte.start();
    return Math.min(buffer.duration, ARQUIVO_SOM.maxSegundos);
  }

  /** Toca o som escolhido (usado ao ouvir e no começo de cada ligação). Falha em silêncio: o som é enfeite, nunca atrapalha a ligação. */
  async function tocarSom() {
    try {
      if (som === SOM_ARQUIVO && arquivoDeSom) return await tocarNaSaida(agendarArquivo);
      const receita = receitaDoSom(som);
      if (!receita?.passos.length) return;
      await tocarNaSaida((ctx, destino) => agendarReceita(receita, ctx, destino));
    } catch {
      /* sem som: segue a ligação */
    }
  }

  selSom.addEventListener('change', () => {
    som = lerSom(selSom.value);
    if (som === SOM_ARQUIVO && !arquivoDeSom) som = SOM_PADRAO;
    try {
      localStorage.setItem(CHAVE_SOM, som);
    } catch {
      /* sem armazenamento: vale só nesta ligação */
    }
    pintarSom();
    tocarSom(); // já deixa ouvir a escolha (os de "padrão" e "sem som" não tocam nada)
  });
  ouvirSom.addEventListener('click', tocarSom);
  escolherSom.addEventListener('click', () => arquivoSom.click());
  removerSom.addEventListener('click', () => {
    arquivoDeSom = null;
    try {
      localStorage.removeItem(CHAVE_SOM_ARQUIVO);
    } catch {
      /* nada a apagar */
    }
    if (som === SOM_ARQUIVO) {
      som = SOM_PADRAO;
      try {
        localStorage.setItem(CHAVE_SOM, som);
      } catch {
        /* vale nesta ligação */
      }
    }
    pintarSom();
    avisar('Seu som foi removido.');
  });
  arquivoSom.addEventListener('change', async () => {
    const arquivo = arquivoSom.files?.[0];
    arquivoSom.value = ''; // deixa escolher o mesmo arquivo de novo
    if (!arquivo) return;
    const conferido = conferirArquivoDeSom({ tipo: arquivo.type, bytes: arquivo.size });
    if (!conferido.ok) return avisar(conferido.motivo, 'erro');
    const Contexto = window.AudioContext ?? window.webkitAudioContext;
    const ctx = new Contexto();
    try {
      const bytes = new Uint8Array(await arquivo.arrayBuffer());
      const buffer = await ctx.decodeAudioData(bytes.buffer.slice(0));
      const duracao = conferirDuracaoDoSom(buffer.duration);
      if (!duracao.ok) return avisar(duracao.motivo, 'erro');
      const novo = { nome: arquivo.name, dados: paraBase64(bytes) };
      try {
        localStorage.setItem(CHAVE_SOM_ARQUIVO, textoArquivoGuardado(novo));
        localStorage.setItem(CHAVE_SOM, SOM_ARQUIVO);
      } catch {
        return avisar('Este navegador não deixou guardar o som (espaço cheio ou armazenamento bloqueado).', 'erro');
      }
      arquivoDeSom = lerArquivoDeSom();
      som = SOM_ARQUIVO;
      pintarSom();
      avisar('Pronto: esse som vai tocar quando você ligar.');
      tocarSom();
    } catch {
      avisar('Não consegui abrir esse áudio. Tente um arquivo mp3, wav, m4a ou ogg.', 'erro');
    } finally {
      ctx.close().catch(() => {});
    }
  });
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
      som = lerSomGuardado(); // relê: a escolha feita em outra aba também vale
      arquivoDeSom = lerArquivoDeSom();
      if (som === SOM_ARQUIVO && !arquivoDeSom) som = SOM_PADRAO;
      d.audio?.outgoing?.(som === 'padrao'); // com som escolhido (ou "sem som"), o sino original da Twilio fica quieto
      await emFila(async () => {
        if (escolha.entrada) await usarEntrada(escolha.entrada); // sem escolha, o SDK já usa o padrão do sistema
        if (escolha.saida) await usarSaida(escolha.saida);
      });
    },
    /** A chamada acabou de começar: toca o som escolhido (no máximo ~1 s; não segura a ligação). */
    somDeLigar() {
      tocarSom();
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
