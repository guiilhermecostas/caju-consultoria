// Discador em lista: liga para um contato de cada vez, sozinho, e passa para o próximo (1 s depois de cada ligação).
// Toca no máximo 25 s; se ninguém atender, desliga e segue. Se atender, fica na ligação e só avança quando você desligar.
// Dá para pausar (a ligação em andamento termina normalmente), continuar, pular quem está chamando e parar a lista.
// O telefone NUNCA sai daqui: cada ligação pede ao servidor "ligar para o cliente X do CRM", e o servidor escolhe o número.
// Nome e texto de terceiros entram só por textContent.
import { DISCADOR, STATUS_ITEM, aplicarDesfecho, proximoPendente, resumoDaFila, rotuloDoItem } from '../../shared/discador.js';
import { formatarDuracao, formatarTelefone, numeroParaLigar, telefoneParaLigar } from '../../shared/ligacao.js';
import { el } from './dom.js';
import { motivoSemLigacaoDoCliente } from './ligacao-cliente.js';
import { avisar } from './ui.js';
import './discador.css';

const esperar = (ms) => new Promise((ok) => setTimeout(ok, ms));

export function criarDiscador({ ligacao }) {
  let ui = null;
  let itens = [];
  let fase = 'fechado'; // fechado · rascunho · rodando · pausada · concluida
  let pedido = null; // 'pausar' | 'parar': vale quando a ligação em andamento terminar
  let emLaco = false;
  let geracao = 0; // cada lista aberta/encerrada invalida o laço da anterior (uma ligação em voo não puxa o próximo contato de uma lista que já acabou)
  let motivoPausa = '';
  let relogio = null;
  let travaTela = null;
  let atualVisto = null;
  let aoFecharLista = null;
  let espera = ''; // texto do "aguardando…" entre ligações

  const aberto = () => fase !== 'fechado';
  const ativa = () => fase === 'rodando' || fase === 'pausada';
  const numeroDe = (i) => numeroParaLigar(telefoneParaLigar(i.whatsapp, i.telefone))?.digitos ?? '';

  /* ───────── o laço: uma ligação por vez ───────── */
  /** Espera `ms`, mas acorda na hora se a pessoa pediu pausa/parada. */
  async function esperarInterrompivel(ms) {
    for (let t = 0; t < ms && !pedido; t += 200) await esperar(Math.min(200, ms - t));
  }

  async function discar(item) {
    for (let tentativa = 1; ; tentativa++) {
      const saida = await ligacao.ligarAuto({ lead: item.leadId, nome: item.nome, telefone: numeroDe(item), toqueSeg: DISCADOR.toqueSeg });
      // O servidor pediu calma (muitas ligações no minuto): espera um pouco e tenta o MESMO contato de novo.
      if (saida.tipo === 'erro' && saida.status === 429 && saida.codigo === 'MUITAS_TENTATIVAS' && tentativa <= DISCADOR.tentativasLimite) {
        espera = 'Muitas ligações em pouco tempo: aguardando alguns segundos para continuar…';
        pintar();
        await esperarInterrompivel(DISCADOR.esperaLimiteMs);
        espera = '';
        if (pedido) return { tipo: 'erro', fatal: true, mensagem: 'Pausado antes de tentar de novo.' };
        continue;
      }
      return saida;
    }
  }

  async function laco() {
    if (emLaco) return;
    emLaco = true;
    const g = geracao;
    try {
      while (true) {
        if (g !== geracao) return;
        if (pedido === 'parar') return finalizar(true);
        if (pedido === 'pausar') {
          pedido = null;
          fase = 'pausada';
          motivoPausa = '';
          return pintar();
        }
        const item = proximoPendente(itens);
        if (!item) return finalizar(false);
        fase = 'rodando';
        item.status = 'ligando';
        pintar();
        const saida = await discar(item);
        if (g !== geracao) return; // a lista foi encerrada (sair do painel) durante a ligação
        const { seguir, motivo } = aplicarDesfecho(item, saida);
        if (!seguir) {
          pedido = null;
          fase = 'pausada';
          motivoPausa = motivo;
          pintar();
          anunciar(`Lista pausada. ${motivo}`);
          return;
        }
        pintar();
        espera = 'Próxima ligação em instantes…';
        await esperarInterrompivel(DISCADOR.pausaEntreMs);
        espera = '';
      }
    } finally {
      if (g === geracao) {
        emLaco = false;
        espera = '';
        if (fase !== 'rodando') soltarTela();
      }
    }
  }

  function finalizar(parada) {
    if (parada) for (const i of itens) if (i.status === 'pendente') i.status = 'cancelada';
    pedido = null;
    fase = 'concluida';
    soltarTela();
    pintar();
    const r = resumoDaFila(itens);
    anunciar(`Lista ${parada ? 'parada' : 'concluída'}. ${r.atendeu} atenderam, ${r.semResposta} não atenderam.`);
    ui.fechar.focus();
  }

  /* ───────── tela cheia, tela acesa e proteção contra fechar sem querer ───────── */
  async function pedirTela() {
    try {
      travaTela = (await navigator.wakeLock?.request('screen')) ?? null; // impede o computador/celular de apagar a tela no meio da lista
      travaTela?.addEventListener('release', () => (travaTela = null));
    } catch {
      travaTela = null; // sem suporte ou negado: segue sem
    }
  }
  function soltarTela() {
    travaTela?.release().catch(() => {});
    travaTela = null;
  }
  const aoVisivel = () => {
    if (document.visibilityState === 'visible' && fase === 'rodando' && !travaTela) pedirTela();
  };
  const antesDeSair = (e) => {
    if (!ativa()) return;
    e.preventDefault();
    e.returnValue = '';
  };
  const mudouTelaCheia = () => {
    if (ui) ui.cheia.textContent = document.fullscreenElement ? 'Sair da tela cheia' : 'Tela cheia';
  };
  async function alternarTelaCheia() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      avisar('Este navegador não deixou entrar em tela cheia. A lista já ocupa a janela inteira.', 'erro');
    }
  }

  /* ───────── ações ───────── */
  function iniciar() {
    if (fase !== 'rascunho' || !proximoPendente(itens)) return;
    if (ligacao.ocupada()) return avisar('Termine a ligação em andamento antes de começar a lista.', 'erro');
    pedido = null;
    motivoPausa = '';
    pedirTela();
    laco();
  }
  function continuar() {
    if (fase === 'pausada') {
      if (ligacao.ocupada()) return avisar('Termine a ligação em andamento antes de continuar a lista.', 'erro');
      motivoPausa = '';
      pedirTela();
      laco();
    } else if (fase === 'rodando' && pedido === 'pausar') {
      pedido = null; // desistiu de pausar: a lista segue
      pintar();
    }
  }
  function pausar() {
    if (fase !== 'rodando' || pedido) return;
    pedido = 'pausar';
    pintar();
    anunciar('A lista vai pausar quando esta ligação terminar.');
  }
  function parar() {
    if (fase === 'pausada') return finalizar(true);
    if (fase === 'rodando') {
      pedido = 'parar'; // a ligação em andamento termina; depois a lista acaba
      pintar();
      anunciar('A lista vai parar quando esta ligação terminar.');
    }
  }
  function remover(item) {
    if (item.status !== 'pendente' || (fase !== 'rascunho' && fase !== 'pausada')) return;
    itens = itens.filter((i) => i !== item);
    pintar();
  }
  function fechar() {
    if (fase === 'fechado' || ativa()) return;
    encerrarTela();
  }
  function encerrarTela() {
    clearInterval(relogio);
    relogio = null;
    soltarTela();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    document.removeEventListener('fullscreenchange', mudouTelaCheia);
    document.removeEventListener('visibilitychange', aoVisivel);
    window.removeEventListener('beforeunload', antesDeSair);
    document.body.classList.remove('dsc-aberto');
    ui.raiz.hidden = true;
    fase = 'fechado';
    pedido = null;
    itens = [];
    atualVisto = null;
    ui.voltarFoco?.focus?.();
    ui.voltarFoco = null;
    const depois = aoFecharLista;
    aoFecharLista = null;
    depois?.(); // a tela de quem abriu se atualiza (o CRM mostra o que as ligações anotaram)
  }

  /* ───────── desenho ───────── */
  function anunciar(texto) {
    if (ui) ui.voz.textContent = texto;
  }

  const textoAgora = () => {
    const r = resumoDaFila(itens);
    const nomeAtual = itens.find((i) => i.status === 'ligando' || i.status === 'em-ligacao')?.nome;
    if (fase === 'rascunho') return { titulo: 'Pronta para começar', detalhe: `${r.pendentes} ${r.pendentes === 1 ? 'contato' : 'contatos'} na fila. Cada um toca no máximo ${DISCADOR.toqueSeg} s.` };
    if (fase === 'concluida') return { titulo: r.naoLigadas ? 'Lista parada' : 'Lista concluída', detalhe: `${r.atendeu} atenderam · ${r.semResposta} não atenderam${r.puladas ? ` · ${r.puladas} puladas` : ''}${r.semTelefone ? ` · ${r.semTelefone} sem telefone válido` : ''}${r.naoLigadas ? ` · ${r.naoLigadas} não ligadas` : ''}.` };
    if (fase === 'pausada') return { titulo: 'Lista pausada', detalhe: motivoPausa || 'Clique em Continuar para voltar a ligar.' };
    const v = ligacao.retrato();
    const sufixo = pedido === 'pausar' ? ' · vai pausar ao terminar' : pedido === 'parar' ? ' · vai parar ao terminar' : '';
    if (v?.fase === 'em-ligacao') return { titulo: `Em ligação · ${formatarDuracao(v.emLigacaoHa)}`, detalhe: `${nomeAtual ?? v.nome}${sufixo}` };
    if (v?.fase === 'chamando') return { titulo: `Chamando · ${Math.min(DISCADOR.toqueSeg, Math.floor(v.chamandoHa))} de ${DISCADOR.toqueSeg} s`, detalhe: `${nomeAtual ?? v.nome}${sufixo}` };
    if (v?.fase === 'preparando') return { titulo: 'Preparando a ligação…', detalhe: `${nomeAtual ?? v.nome}${sufixo}` };
    return { titulo: espera || 'Próxima ligação…', detalhe: sufixo.replace(' · ', '') };
  };

  function pintarAgora() {
    if (!ui) return;
    const { titulo, detalhe } = textoAgora();
    ui.agoraTitulo.textContent = titulo;
    ui.agoraDetalhe.textContent = detalhe;
    ui.raiz.dataset.fase = fase;
    // O item que está falando agora ganha o selo "Em ligação" (a fase real vem do painel de ligação).
    const v = ligacao.retrato();
    const item = itens.find((i) => i.status === 'ligando' || i.status === 'em-ligacao');
    if (item && v) {
      const novo = v.fase === 'em-ligacao' ? 'em-ligacao' : 'ligando';
      if (item.status !== novo) {
        item.status = novo;
        pintarLista();
      }
    }
  }

  function pintarBotoes() {
    const a = ui.acoes;
    const rascunho = fase === 'rascunho';
    const rodando = fase === 'rodando';
    a.iniciar.hidden = !rascunho;
    a.pausar.hidden = !(rodando && !pedido);
    a.continuar.hidden = !(fase === 'pausada' || (rodando && pedido === 'pausar'));
    a.pular.hidden = !rodando;
    a.parar.hidden = !(rodando || fase === 'pausada');
    const v = ligacao.retrato();
    a.pular.disabled = !(v && (v.fase === 'preparando' || v.fase === 'chamando'));
    a.pular.title = a.pular.disabled ? 'Só dá para pular enquanto está chamando. Depois de atender, use o Desligar do painel da ligação.' : 'Desliga e passa para o próximo contato';
    a.iniciar.disabled = !proximoPendente(itens);
    ui.fechar.disabled = ativa();
    ui.fechar.title = ativa() ? 'Pare a lista antes de fechar' : '';
  }

  function pintarLista() {
    const r = resumoDaFila(itens);
    ui.contagem.textContent = `${r.feitas} de ${r.total}`;
    ui.barra.style.width = `${r.total ? Math.round((r.feitas / r.total) * 100) : 0}%`;
    ui.barraTrilho.setAttribute('aria-valuenow', String(r.feitas));
    ui.barraTrilho.setAttribute('aria-valuemax', String(r.total));
    ui.totais.replaceChildren(
      el('span', { className: 'dsc__total dsc__total--verde', textContent: `${r.atendeu} atenderam` }),
      el('span', { className: 'dsc__total dsc__total--amarelo', textContent: `${r.semResposta} não atenderam` }),
      el('span', { className: 'dsc__total', textContent: `${r.pendentes} na fila` }),
    );
    const podeRemover = fase === 'rascunho' || fase === 'pausada';
    const lis = itens.map((item, n) => {
      const st = STATUS_ITEM[item.status] ?? STATUS_ITEM.pendente;
      const li = el('li', { className: `dsc__item dsc__item--${st.tom}${item.status === 'ligando' || item.status === 'em-ligacao' ? ' dsc__item--atual' : ''}` });
      li.dataset.status = item.status;
      const fone = numeroDe(item);
      li.append(
        el('span', { className: 'dsc__n', textContent: String(n + 1) }),
        el('span', { className: 'dsc__quem' }, el('strong', { className: 'dsc__nome', textContent: item.nome }), el('span', { className: 'dsc__sub adm-pequeno', textContent: [item.sub, fone ? formatarTelefone(fone) : ''].filter(Boolean).join(' · ') })),
        el('span', { className: `dsc__chip dsc__chip--${st.tom}`, textContent: rotuloDoItem(item) }),
      );
      if (item.status === 'pendente' && podeRemover) {
        const x = el('button', { type: 'button', className: 'dsc__remover', textContent: '✕' });
        x.setAttribute('aria-label', `Tirar ${item.nome} da lista`);
        x.addEventListener('click', () => remover(item));
        li.append(x);
      }
      if (item.msg) li.append(el('span', { className: 'dsc__msg adm-pequeno', textContent: item.msg }));
      return li;
    });
    ui.lista.replaceChildren(...lis);
    const atual = itens.find((i) => i.status === 'ligando' || i.status === 'em-ligacao') ?? null;
    if (atual && atual !== atualVisto) ui.lista.querySelector('.dsc__item--atual')?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    atualVisto = atual;
  }

  function pintar() {
    if (!ui) return;
    pintarLista();
    pintarBotoes();
    pintarAgora();
  }

  /* ───────── montagem ───────── */
  function montar() {
    if (ui) return;
    const botao = (rotulo, classe, acao) => {
      const b = el('button', { type: 'button', className: `adm-btn ${classe}`, textContent: rotulo, 'data-rastro': `Lista de ligações: ${rotulo}` });
      b.addEventListener('click', acao);
      return b;
    };
    const acoes = {
      iniciar: botao('Iniciar lista', 'adm-btn--laranja', iniciar),
      pausar: botao('Pausar', 'adm-btn--fantasma', pausar),
      continuar: botao('Continuar', 'adm-btn--laranja', continuar),
      pular: botao('Pular', 'adm-btn--fantasma', () => ligacao.pular()),
      parar: botao('Parar lista', 'adm-btn--perigo', parar),
    };
    const cheia = botao('Tela cheia', 'adm-btn--fantasma adm-btn--mini', alternarTelaCheia);
    if (!document.documentElement.requestFullscreen) cheia.hidden = true; // iPhone não tem: a lista já ocupa a janela toda
    const fecharBtn = botao('Fechar', 'adm-btn--fantasma adm-btn--mini', fechar);
    const titulo = el('h2', { className: 'dsc__titulo', id: 'dsc-titulo' });
    const sub = el('p', { className: 'adm-pequeno dsc__sub-topo' });
    const agoraTitulo = el('p', { className: 'dsc__agora-titulo' });
    const agoraDetalhe = el('p', { className: 'dsc__agora-detalhe' });
    const contagem = el('strong', { className: 'dsc__contagem' });
    const barra = el('span', { className: 'dsc__barra-cheia' });
    const barraTrilho = el('div', { className: 'dsc__trilho', role: 'progressbar', 'aria-label': 'Contatos já ligados', 'aria-valuemin': '0' }, barra);
    const totais = el('p', { className: 'dsc__totais' });
    const voz = el('p', { className: 'dsc__voz', role: 'status' }); // só muda quando algo importante acontece (não a cada segundo)
    const lista = el('ol', { className: 'dsc__lista', 'aria-label': 'Contatos da lista de ligações' });
    const raiz = el(
      'section',
      { className: 'dsc', hidden: true, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'dsc-titulo', 'data-discador': '' },
      el('header', { className: 'dsc__topo' }, el('div', { className: 'dsc__topo-txt' }, titulo, sub), el('div', { className: 'dsc__topo-acoes' }, cheia, fecharBtn)),
      el('div', { className: 'dsc__agora' }, agoraTitulo, agoraDetalhe),
      el('div', { className: 'dsc__progresso' }, el('div', { className: 'dsc__progresso-topo' }, contagem, totais), barraTrilho),
      el('div', { className: 'dsc__controles' }, acoes.iniciar, acoes.pausar, acoes.continuar, acoes.pular, acoes.parar),
      voz,
      lista,
    );
    document.body.append(raiz);
    ui = { raiz, titulo, sub, agoraTitulo, agoraDetalhe, contagem, barra, barraTrilho, totais, lista, acoes, cheia, fechar: fecharBtn, voz, voltarFoco: null };
  }

  /**
   * `contatos`: [{ chave, leadId, nome, sub, whatsapp, telefone }]. São clientes que JÁ estão no CRM (o servidor liga para o cliente
   * pelo id e escolhe o telefone do cadastro). Quem não tem telefone brasileiro entra na lista já marcado como "sem telefone válido".
   */
  function abrir({ titulo, subtitulo = '', contatos, aoFechar = null }) {
    if (aberto()) return ui.raiz.focus();
    if (ligacao.ocupada()) return avisar('Termine a ligação em andamento antes de criar uma lista.', 'erro');
    montar();
    itens = contatos.slice(0, DISCADOR.maxItens).map((c) => ({ ...c, status: motivoSemLigacaoDoCliente(c) ? 'sem-telefone' : 'pendente', duracao: 0, msg: '' }));
    if (!itens.length) return;
    aoFecharLista = aoFechar;
    geracao += 1;
    emLaco = false;
    fase = 'rascunho';
    pedido = null;
    motivoPausa = '';
    ui.titulo.textContent = titulo;
    ui.sub.textContent = `${subtitulo ? `${subtitulo} · ` : ''}${itens.length} ${itens.length === 1 ? 'contato' : 'contatos'}`;
    ui.voz.textContent = '';
    ui.voltarFoco = document.activeElement;
    ui.raiz.hidden = false;
    document.body.classList.add('dsc-aberto');
    document.addEventListener('fullscreenchange', mudouTelaCheia);
    document.addEventListener('visibilitychange', aoVisivel);
    window.addEventListener('beforeunload', antesDeSair);
    mudouTelaCheia();
    clearInterval(relogio);
    relogio = setInterval(() => {
      if (!ui || ui.raiz.hidden) return;
      pintarAgora();
      pintarBotoes();
    }, 500);
    pintar();
    ui.acoes.iniciar.focus();
  }

  return {
    abrir,
    aberto,
    /** Sair do painel / sessão vencida: derruba tudo e fecha a tela. */
    encerrar() {
      if (!aberto()) return;
      geracao += 1;
      emLaco = false;
      encerrarTela();
    },
  };
}
