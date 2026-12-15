// Ligar para o cliente pelo navegador (Twilio). O painel flutua sobre qualquer aba, então dá para consultar o CRM durante a ligação.
// O SDK de voz é carregado só no primeiro clique em "Ligar" (não pesa no painel). O número NUNCA sai do navegador: ele só diz
// qual conversa (Suporte) ou qual cliente do CRM; o servidor escolhe o telefone, confere os limites e entrega um token curto. Nome e texto de terceiros: textContent.
import { DICA_STATUS_LIGACAO, RESULTADOS_LIGACAO, LIMITES_LIGACAO, formatarDuracao, formatarTelefone } from '../../shared/ligacao.js';
import { ErroApi, chamar } from '../lib/http.js';
import { el } from './dom.js';
import { criarAudio } from './ligacao-audio.js';
import { criarColinha } from './ligacao-script.js';
import { avisar, comTrava, textoDoErro } from './ui.js';
import './ligacao.css';

const MSG_MICROFONE = 'O navegador não liberou o microfone. Clique no cadeado ao lado do endereço do site, permita o microfone e tente de novo.';
const MSG_SEM_MICROFONE = 'Não encontramos um microfone neste aparelho. Conecte um fone ou microfone e tente de novo.';
// Códigos do SDK da Twilio (https://www.twilio.com/docs/voice/sdks/javascript/twilio-error-codes) em português.
const ERROS_VOZ = {
  31201: MSG_SEM_MICROFONE,
  31208: MSG_MICROFONE,
  31204: 'A autorização da ligação não foi aceita. Atualize a página e tente de novo.',
  31205: 'A autorização da ligação venceu. Atualize a página e tente de novo.',
  20104: 'A autorização da ligação venceu. Atualize a página e tente de novo.',
  20101: 'A Twilio não aceitou as chaves cadastradas no servidor. Quem cuida do sistema precisa conferir TWILIO_ACCOUNT_SID, TWILIO_API_KEY_SID e TWILIO_API_KEY_SECRET.',
  20102: 'A Twilio não aceitou as chaves cadastradas no servidor. Quem cuida do sistema precisa conferir TWILIO_ACCOUNT_SID, TWILIO_API_KEY_SID e TWILIO_API_KEY_SECRET.',
  20103: 'A Twilio não aceitou as chaves cadastradas no servidor. Quem cuida do sistema precisa conferir TWILIO_ACCOUNT_SID, TWILIO_API_KEY_SID e TWILIO_API_KEY_SECRET.',
  31005: 'O serviço de telefonia encerrou a ligação antes de completar.',
  31002: 'A ligação foi recusada. Tente de novo; se continuar, confira o número do cliente.',
  31003: 'A conexão de áudio caiu. Confira a internet e tente de novo.',
  53405: 'A conexão de áudio caiu. Confira a internet e tente de novo.',
  53000: 'Sem conexão com o serviço de ligações. Confira a internet e tente de novo.',
  31009: 'Sem conexão com o serviço de ligações. Confira a internet e tente de novo.',
};

async function liberarMicrofone() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Este navegador não consegue usar o microfone aqui. Abra o painel pelo endereço seguro (https).');
  try {
    const fluxo = await navigator.mediaDevices.getUserMedia({ audio: true });
    fluxo.getTracks().forEach((t) => t.stop()); // só confirmou a permissão; o SDK abre o microfone de verdade
  } catch (e) {
    throw new Error(e?.name === 'NotFoundError' || e?.name === 'OverconstrainedError' ? MSG_SEM_MICROFONE : MSG_MICROFONE);
  }
}

const textoDeErroVoz = (e) => ERROS_VOZ[e?.code] ?? `Não foi possível completar a ligação${e?.code ? ` (código ${e.code})` : ''}. Tente de novo em instantes.`;

/**
 * `carregarSdk` é trocável só para teste. `aoSessaoExpirar(err)` devolve true se o erro era de sessão (o painel volta ao login).
 */
export function criarLigacao({ aoSessaoExpirar, carregarSdk = () => import('@twilio/voice-sdk') }) {
  let ui = null;
  let fase = 'ociosa'; // ociosa · preparando · chamando · em-ligacao · encerrada · erro
  let ctx = null;
  let relogio = null;
  let resultado = null;

  const para = (nova) => {
    fase = nova;
    ui.raiz.dataset.fase = nova;
    ui.raiz.hidden = nova === 'ociosa';
    const rotulos = { preparando: 'Preparando a ligação…', chamando: 'Chamando…', 'em-ligacao': 'Em ligação', encerrada: 'Ligação encerrada', erro: 'Não foi possível ligar' };
    ui.estado.textContent = rotulos[nova] ?? '';
    ui.cancelar.hidden = !(nova === 'preparando' || nova === 'chamando');
    ui.silenciar.hidden = nova !== 'em-ligacao';
    ui.desligar.hidden = nova !== 'em-ligacao';
    ui.fechar.hidden = nova !== 'erro';
    ui.resultado.hidden = nova !== 'encerrada';
    ui.tempo.hidden = !(nova === 'em-ligacao' || (nova === 'encerrada' && ctx?.atendeu));
    ui.dica.hidden = !(nova === 'preparando' || nova === 'chamando' || nova === 'em-ligacao');
    ui.dicaAcao.textContent = nova === 'em-ligacao' ? 'desligar' : 'cancelar';
    ui.colinha.mostrar(nova === 'preparando' || nova === 'chamando' || nova === 'em-ligacao'); // a colinha do script só serve durante a chamada
  };

  const pintarTempo = () => (ui.tempo.textContent = formatarDuracao((Date.now() - ctx.aceitaEm) / 1000));
  const pararRelogio = () => {
    clearInterval(relogio);
    relogio = null;
  };

  function limparChamada() {
    pararRelogio();
    clearTimeout(ctx?.toque);
    ui?.audio.parar(); // solta o ouvinte de aparelhos e esconde a seção de microfone e som
    try {
      ctx?.dispositivo?.destroy();
    } catch {
      /* já estava destruído */
    }
    if (ctx) ctx.dispositivo = ctx.chamada = null;
  }

  function mostrarErro(texto) {
    ui.erro.textContent = texto;
  }

  /** Modo automático (discador em lista): entrega UMA vez o que aconteceu com esta ligação. Nunca mostra o "Como foi?". */
  function concluirAuto(minha, saida) {
    if (!minha?.auto || minha.autoFeito) return;
    minha.autoFeito = true;
    minha.auto.concluir({ ligacaoId: minha.ligacao?.id ?? null, duracao: minha.atendeu ? Math.round((Date.now() - minha.aceitaEm) / 1000) : 0, ...saida });
  }
  const desfechoAuto = (m) => (m.atendeu ? { tipo: 'atendeu' } : m.semResposta ? { tipo: 'sem-resposta' } : m.cancelou ? { tipo: 'pulada' } : { tipo: 'nao-completou' });

  /** Passou o tempo máximo de toque sem ninguém atender: desliga (o discador passa para o próximo). */
  function armarToque(minha, seg) {
    clearTimeout(minha.toque);
    minha.toqueDesde = Date.now();
    minha.toque = setTimeout(() => {
      if (ctx !== minha || minha.atendeu) return;
      minha.semResposta = true;
      try {
        minha.chamada?.disconnect();
      } catch {
        /* já tinha caído */
      }
    }, seg * 1000);
  }

  function terminou(minha = ctx) {
    if (!ctx || minha !== ctx || fase === 'encerrada' || fase === 'erro' || fase === 'ociosa') return; // aviso atrasado de uma ligação anterior não mexe na atual
    if (ctx.auto) {
      limparChamada();
      concluirAuto(minha, desfechoAuto(minha));
      sairSemLigar();
      return;
    }
    const duracao = ctx.atendeu ? Math.round((Date.now() - ctx.aceitaEm) / 1000) : 0;
    limparChamada();
    ui.tempo.textContent = formatarDuracao(duracao);
    ui.resumo.textContent = ctx.atendeu ? '' : ctx.cancelou ? 'Você cancelou a chamada antes de atender.' : 'A ligação terminou sem ser atendida (sem resposta, ocupado ou recusada).';
    resultado = null;
    ui.nota.value = '';
    ui.opcoes.forEach((b) => b.setAttribute('aria-pressed', 'false'));
    ui.salvar.disabled = true;
    para('encerrada');
    ui.opcoes[0]?.focus();
    conferirDesfecho(ctx);
  }

  /**
   * Quem sabe como a ligação terminou é o servidor (aviso da Twilio, que chega um instante depois de o navegador desligar).
   * Se a chamada NÃO completou (conta de teste com número não verificado, ocupado, sem resposta…), explica na tela em vez de
   * deixar só "Ligação encerrada". Se atendeu de verdade, não muda nada.
   */
  async function conferirDesfecho(minha) {
    if (!minha?.ligacao?.id) return;
    for (let i = 0; i < 5; i++) {
      await new Promise((ok) => setTimeout(ok, i ? 1200 : 700));
      if (ctx !== minha || fase !== 'encerrada') return; // a pessoa já fechou ou começou outra
      let l;
      try {
        l = (await chamar(`/admin/ligacoes/${encodeURIComponent(minha.ligacao.id)}`, { tempoMs: 10_000 })).ligacao;
      } catch {
        return; // sem conferência: fica a mensagem genérica, nada quebra
      }
      if (l.status === 'chamando' || l.status === 'preparada') continue; // o aviso da Twilio ainda não chegou
      const dica = DICA_STATUS_LIGACAO[l.status];
      if (dica) {
        ui.resumo.textContent = dica;
        ui.tempo.hidden = true; // não houve conversa: o cronômetro enganaria
      }
      return;
    }
  }

  function falhou(e, minha = ctx) {
    if (fase === 'ociosa' || fase === 'erro' || fase === 'encerrada' || minha !== ctx) return;
    const texto = e instanceof Error && !e.code ? e.message : textoDeErroVoz(e);
    mostrarErro(texto);
    if (fase === 'preparando' || !ctx?.chamada) {
      if (ctx.auto) {
        // Falha de microfone, do SDK ou da telefonia: não é culpa do contato, então a lista pausa com o motivo.
        limparChamada();
        concluirAuto(minha, { tipo: 'erro', fatal: true, mensagem: texto });
        sairSemLigar();
        return;
      }
      limparChamada();
      para('erro');
      ui.fechar.focus();
    }
    // com a chamada já de pé, o SDK também avisa "disconnect" e o fluxo normal de fim de ligação segue
  }

  /** `origem` é `{ conversa }` (aba Suporte) ou `{ lead }` (cliente do CRM). `telefone` é só o que aparece na tela até o servidor responder. */
  async function ligar({ conversa, lead, nome, telefone, aoFim, auto = null }) {
    if (fase !== 'ociosa') {
      if (auto) return auto.concluir({ tipo: 'erro', fatal: true, mensagem: 'Já existe uma ligação em andamento. Termine ela antes de continuar a lista.' });
      avisar('Já existe uma ligação em andamento. Termine ela antes de começar outra.', 'erro');
      ui?.raiz.focus();
      return;
    }
    montar();
    const minha = { nome, telefone, aoFim, auto, atendeu: false, cancelou: false, semResposta: false, aceitaEm: 0, toqueDesde: 0 };
    ctx = minha;
    ui.nome.textContent = nome || 'Contato';
    ui.colinha.empresa(nome);
    ui.numero.textContent = telefone ? formatarTelefone(telefone) : '';
    ui.erro.textContent = '';
    ui.resumo.textContent = '';
    ui.silenciar.textContent = 'Silenciar';
    ui.silenciar.setAttribute('aria-pressed', 'false');
    para('preparando');
    ui.cancelar.focus();
    try {
      await liberarMicrofone();
      if (minha.cancelou) return; // quem cancelou já limpou a tela (desligar → sairSemLigar)
      await ui.audio.preparar(); // com a permissão dada, o navegador já mostra o nome dos aparelhos
      if (minha.cancelou) return;
      const sdk = await carregarSdk();
      if (minha.cancelou) return;
      const r = lead
        ? await chamar('/admin/ligacoes/cliente', { metodo: 'POST', corpo: { lead }, tempoMs: 20_000 })
        : await chamar('/admin/suporte/ligacoes', { metodo: 'POST', corpo: { conversa }, tempoMs: 20_000 });
      if (minha.cancelou) return;
      minha.ligacao = r.ligacao;
      if (typeof r.ligacao.numero === 'string') ui.numero.textContent = formatarTelefone(r.ligacao.numero.replace(/\D/g, '')); // o telefone que o servidor escolheu
      const dispositivo = new sdk.Device(r.token, {
        logLevel: 'error',
        codecPreferences: ['opus', 'pcmu'],
        edge: ['sao-paulo', 'ashburn'], // mais perto do Brasil; cai para os EUA se a rota falhar
        closeProtection: 'Há uma ligação em andamento. Se sair agora, ela será desligada.',
      });
      minha.dispositivo = dispositivo;
      dispositivo.on('error', (e) => falhou(e, minha));
      await ui.audio.aplicar(dispositivo); // microfone e saída de som escolhidos valem desde o primeiro toque
      if (minha.cancelou) {
        dispositivo.destroy();
        return;
      }
      const chamada = await dispositivo.connect({ params: { ligacao: r.ligacao.id } });
      if (minha.cancelou) {
        chamada.disconnect();
        dispositivo.destroy();
        return;
      }
      minha.chamada = chamada;
      ui.audio.acompanhar(chamada);
      ui.audio.somDeLigar();
      if (auto) {
        armarToque(minha, auto.toqueSeg + 3); // sem o aviso de "tocando" da operadora, dá 3 s de folga para a conexão
        chamada.on('ringing', () => {
          if (minha.tocou) return;
          minha.tocou = true;
          armarToque(minha, auto.toqueSeg); // a contagem dos 25 s começa quando o telefone do cliente começa a tocar
        });
      }
      chamada.on('accept', () => {
        clearTimeout(minha.toque);
        minha.atendeu = true;
        minha.aceitaEm = Date.now();
        para('em-ligacao');
        pararRelogio(); // um "accept" repetido nunca deixa dois cronômetros correndo
        pintarTempo();
        relogio = setInterval(pintarTempo, 1000);
        ui.desligar.focus();
      });
      chamada.on('disconnect', () => terminou(minha));
      chamada.on('cancel', () => terminou(minha));
      chamada.on('error', (e) => falhou(e, minha));
      if (fase === 'preparando') para('chamando');
    } catch (err) {
      if (minha.cancelou) return;
      if (err instanceof ErroApi && aoSessaoExpirar?.(err)) {
        concluirAuto(minha, { tipo: 'erro', fatal: true, mensagem: 'Sua sessão expirou. Entre de novo para continuar.' });
        return sairSemLigar();
      }
      if (minha.auto && err instanceof ErroApi) {
        // O servidor recusou esta ligação (número inválido, limite…): o discador decide pelo código se pula o contato ou pausa a lista.
        limparChamada();
        concluirAuto(minha, { tipo: 'erro', status: err.status, codigo: err.codigo, mensagem: textoDoErro(err) });
        return sairSemLigar();
      }
      falhou(err instanceof ErroApi ? new Error(textoDoErro(err)) : err, minha);
    }
  }

  function sairSemLigar() {
    if (ctx?.auto) concluirAuto(ctx, desfechoAuto(ctx)); // cancelou antes de a chamada existir
    limparChamada();
    para('ociosa');
    ctx = null;
  }

  /** Botão "Cancelar" (antes de atender) e "Desligar" (durante a ligação). */
  function desligar() {
    if (!ctx) return;
    ctx.cancelou = !ctx.atendeu;
    if (ctx.chamada) ctx.chamada.disconnect(); // o SDK avisa "disconnect" e a tela de resultado abre
    else sairSemLigar(); // ainda carregando: a etapa em andamento percebe o cancelamento e para por conta própria
  }

  /**
   * Atalho do teclado: Enter (Return no Mac) cancela a chamada ou desliga a ligação, para agilizar quem liga o dia todo.
   * Só vale quando NADA que use o Enter está com o foco: campo de texto, outro botão, link, lista, janela aberta ou
   * seleção de contenteditable ficam de fora (senão digitar ou apertar um botão desligaria a ligação sem querer).
   * Só o corpo da página, o próprio painel e os botões Cancelar/Desligar contam como "livre".
   */
  function aoApertarEnter(e) {
    if (e.key !== 'Enter' || e.repeat || e.isComposing || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (!ctx || !(fase === 'preparando' || fase === 'chamando' || fase === 'em-ligacao')) return;
    const alvo = e.target;
    const livre = alvo === document.body || alvo === document.documentElement || alvo === document || alvo === ui.raiz || alvo === ui.cancelar || alvo === ui.desligar;
    if (!livre || document.querySelector('dialog[open]')) return;
    e.preventDefault(); // nos botões, o Enter já "clicaria": evita desligar duas vezes
    desligar();
  }

  async function salvar() {
    if (!resultado || !ctx?.ligacao) return;
    await comTrava(ui.salvar, async () => {
      try {
        await chamar(`/admin/ligacoes/${encodeURIComponent(ctx.ligacao.id)}/resultado`, { metodo: 'POST', corpo: { resultado, nota: ui.nota.value.trim() } });
        avisar('Ligação registrada.');
        const aoFim = ctx.aoFim;
        sairSemLigar();
        aoFim?.();
      } catch (err) {
        if (aoSessaoExpirar?.(err)) return;
        ui.erro.textContent = textoDoErro(err);
      }
    });
  }

  function fecharPainel() {
    const aoFim = ctx?.aoFim;
    sairSemLigar();
    aoFim?.();
  }

  /* ───────── tela ───────── */
  function montar() {
    if (ui) return;
    const botao = (rotulo, classe, acao, extra = {}) => {
      const b = el('button', { type: 'button', className: `adm-btn adm-btn--mini ${classe}`, textContent: rotulo, ...extra });
      b.addEventListener('click', acao);
      return b;
    };
    const cancelar = botao('Cancelar', 'adm-btn--fantasma', desligar);
    const silenciar = botao('Silenciar', 'adm-btn--fantasma', () => {
      if (!ctx?.chamada) return;
      const mudo = !ctx.chamada.isMuted();
      ctx.chamada.mute(mudo);
      silenciar.textContent = mudo ? 'Ativar microfone' : 'Silenciar';
      silenciar.setAttribute('aria-pressed', String(mudo));
    });
    silenciar.setAttribute('aria-pressed', 'false');
    const desl = botao('Desligar', 'adm-btn--perigo', desligar);
    for (const b of [cancelar, desl]) {
      b.setAttribute('aria-keyshortcuts', 'Enter');
      b.title = 'Atalho: Enter (Return)';
    }
    const dicaAcao = el('span', { textContent: 'desligar' });
    const dica = el('p', { className: 'adm-pequeno adm-lig__dica', hidden: true }, 'Atalho: aperte ', el('kbd', { className: 'adm-tecla', textContent: 'Enter' }), ' para ', dicaAcao, '.');
    const fechar = botao('Fechar', 'adm-btn--fantasma', fecharPainel);
    const salvarBtn = botao('Salvar', 'adm-btn--laranja', salvar);
    salvarBtn.disabled = true;
    const sem = botao('Fechar sem registrar', 'adm-btn--fantasma', fecharPainel);

    const opcoes = RESULTADOS_LIGACAO.map((r) => {
      const b = el('button', { type: 'button', className: 'adm-lig__op', textContent: r.rotulo, 'data-rastro': 'Resultado da ligação' });
      b.setAttribute('aria-pressed', 'false');
      b.addEventListener('click', () => {
        resultado = r.id;
        opcoes.forEach((o) => o.setAttribute('aria-pressed', String(o === b)));
        salvarBtn.disabled = false;
      });
      return b;
    });
    const nota = el('textarea', { className: 'adm-area adm-lig__nota', rows: 2, maxLength: LIMITES_LIGACAO.nota, placeholder: 'Observação (opcional)', 'aria-label': 'Observação sobre a ligação' });

    const nome = el('strong', { className: 'adm-lig__nome' });
    const numero = el('span', { className: 'adm-pequeno adm-lig__numero' });
    const estado = el('p', { className: 'adm-lig__estado' });
    const tempo = el('p', { className: 'adm-lig__tempo' });
    tempo.setAttribute('aria-hidden', 'true'); // o tempo correndo não precisa ser lido a cada segundo
    const resumo = el('p', { className: 'adm-sub adm-lig__resumo' });
    const erro = el('p', { className: 'adm-erro adm-lig__erro' });
    erro.setAttribute('role', 'alert');

    const resultadoBox = el(
      'div',
      { className: 'adm-lig__resultado', hidden: true },
      resumo,
      el('p', { className: 'adm-lig__pergunta', textContent: 'Como foi?' }),
      el('div', { className: 'adm-lig__ops', role: 'group', 'aria-label': 'Resultado da ligação' }, ...opcoes),
      nota,
      el('div', { className: 'adm-lig__acoes' }, sem, salvarBtn),
    );

    const audio = criarAudio();
    const colinha = criarColinha();
    const raiz = el(
      'section',
      { className: 'adm-lig', hidden: true, tabIndex: -1, role: 'region', 'aria-label': 'Ligação' },
      el('div', { className: 'adm-lig__quem' }, nome, numero),
      estado,
      tempo,
      erro,
      el('div', { className: 'adm-lig__acoes' }, cancelar, silenciar, desl, fechar),
      dica,
      colinha.raiz,
      audio.raiz,
      resultadoBox,
    );
    raiz.dataset.ligacao = '';
    estado.setAttribute('aria-live', 'polite');
    document.body.append(raiz);
    ui = { raiz, audio, colinha, nome, numero, estado, tempo, erro, resumo, cancelar, silenciar, desligar: desl, fechar, salvar: salvarBtn, resultado: resultadoBox, opcoes, nota, dica, dicaAcao };
    document.addEventListener('keydown', aoApertarEnter); // a tela é montada uma vez só (`if (ui) return`), então o ouvinte também
  }

  /** Liga sozinho (sem "Como foi?") e devolve o que aconteceu: { tipo: 'atendeu'|'sem-resposta'|'nao-completou'|'pulada'|'erro', duracao, ligacaoId, … }. */
  function ligarAuto({ lead, nome, telefone, toqueSeg }) {
    return new Promise((concluir) => {
      ligar({ lead, nome, telefone, auto: { toqueSeg, concluir } }).catch((e) => concluir({ tipo: 'erro', fatal: true, mensagem: e?.message ?? 'Não foi possível ligar.' }));
    });
  }

  return {
    ligar,
    ligarAuto,
    ocupada: () => fase !== 'ociosa',
    /** Pular o contato que ainda está chamando (depois de atendida, só o "Desligar" do painel encerra). */
    pular() {
      if (ctx && (fase === 'preparando' || fase === 'chamando')) desligar();
    },
    /** Retrato para a tela do discador: fase, nome e há quantos segundos chama / está em ligação. */
    retrato() {
      if (!ctx) return null;
      return { fase, nome: ctx.nome, chamandoHa: ctx.toqueDesde ? (Date.now() - ctx.toqueDesde) / 1000 : 0, emLigacaoHa: ctx.atendeu ? (Date.now() - ctx.aceitaEm) / 1000 : 0 };
    },
    /** Sair do painel / sessão vencida: derruba a ligação e some com a tela. */
    encerrar() {
      if (!ui) return;
      try {
        ctx?.chamada?.disconnect();
      } catch {
        /* já caiu */
      }
      sairSemLigar();
    },
  };
}

