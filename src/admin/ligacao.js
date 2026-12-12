// Ligar para o cliente pelo navegador (Twilio). O painel flutua sobre qualquer aba, então dá para consultar o CRM durante a ligação.
// O SDK de voz é carregado só no primeiro clique em "Ligar" (não pesa no painel). O número NUNCA sai do navegador: ele só diz
// qual conversa (Suporte) ou qual cliente do CRM; o servidor escolhe o telefone, confere os limites e entrega um token curto. Nome e texto de terceiros: textContent.
import { DICA_STATUS_LIGACAO, RESULTADOS_LIGACAO, LIMITES_LIGACAO, formatarDuracao, formatarTelefone } from '../../shared/ligacao.js';
import { ErroApi, chamar } from '../lib/http.js';
import { el } from './dom.js';
import { criarAudio } from './ligacao-audio.js';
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
  };

  const pintarTempo = () => (ui.tempo.textContent = formatarDuracao((Date.now() - ctx.aceitaEm) / 1000));
  const pararRelogio = () => {
    clearInterval(relogio);
    relogio = null;
  };

  function limparChamada() {
    pararRelogio();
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

  function terminou() {
    if (!ctx || fase === 'encerrada' || fase === 'erro' || fase === 'ociosa') return;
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

  function falhou(e) {
    if (fase === 'ociosa' || fase === 'erro' || fase === 'encerrada') return;
    mostrarErro(e instanceof Error && !e.code ? e.message : textoDeErroVoz(e));
    if (fase === 'preparando' || !ctx?.chamada) {
      limparChamada();
      para('erro');
      ui.fechar.focus();
    }
    // com a chamada já de pé, o SDK também avisa "disconnect" e o fluxo normal de fim de ligação segue
  }

  /** `origem` é `{ conversa }` (aba Suporte) ou `{ lead }` (cliente do CRM). `telefone` é só o que aparece na tela até o servidor responder. */
  async function ligar({ conversa, lead, nome, telefone, aoFim }) {
    if (fase !== 'ociosa') {
      avisar('Já existe uma ligação em andamento. Termine ela antes de começar outra.', 'erro');
      ui?.raiz.focus();
      return;
    }
    montar();
    const minha = { nome, telefone, aoFim, atendeu: false, cancelou: false, aceitaEm: 0 };
    ctx = minha;
    ui.nome.textContent = nome || 'Contato';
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
      dispositivo.on('error', falhou);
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
      chamada.on('accept', () => {
        minha.atendeu = true;
        minha.aceitaEm = Date.now();
        para('em-ligacao');
        pararRelogio(); // um "accept" repetido nunca deixa dois cronômetros correndo
        pintarTempo();
        relogio = setInterval(pintarTempo, 1000);
        ui.desligar.focus();
      });
      chamada.on('disconnect', terminou);
      chamada.on('cancel', terminou);
      chamada.on('error', falhou);
      if (fase === 'preparando') para('chamando');
    } catch (err) {
      if (minha.cancelou) return;
      if (err instanceof ErroApi && aoSessaoExpirar?.(err)) return sairSemLigar();
      falhou(err instanceof ErroApi ? new Error(textoDoErro(err)) : err);
    }
  }

  function sairSemLigar() {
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
    const raiz = el(
      'section',
      { className: 'adm-lig', hidden: true, tabIndex: -1, role: 'region', 'aria-label': 'Ligação' },
      el('div', { className: 'adm-lig__quem' }, nome, numero),
      estado,
      tempo,
      erro,
      el('div', { className: 'adm-lig__acoes' }, cancelar, silenciar, desl, fechar),
      audio.raiz,
      resultadoBox,
    );
    raiz.dataset.ligacao = '';
    estado.setAttribute('aria-live', 'polite');
    document.body.append(raiz);
    ui = { raiz, audio, nome, numero, estado, tempo, erro, resumo, cancelar, silenciar, desligar: desl, fechar, salvar: salvarBtn, resultado: resultadoBox, opcoes, nota };
  }

  return {
    ligar,
    ocupada: () => fase !== 'ociosa',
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

