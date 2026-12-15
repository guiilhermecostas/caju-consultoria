// Apresentação dentro da sala: um quadro grande onde o anfitrião mostra um PDF da biblioteca (a que a equipe sobe no painel).
//  · O anfitrião escolhe o PDF (botão "Apresentação" da barra), baixa o arquivo inteiro e passa as páginas pelas setas do teclado,
//    clicando no quadro (lado direito avança, lado esquerdo volta), deslizando o dedo ou pelos botões. Ele vê exatamente o que o cliente vê.
//  · O cliente NÃO recebe o PDF: a cada página nova ele pede ao servidor só a página que está no quadro (um PDF de uma página só),
//    e o servidor recusa qualquer outra. Quem manda na página é o anfitrião, decidido no servidor (WebSocket, mesma regra do "Vendeu").
// Todo texto de fora (título do PDF) entra por textContent. O pdf.js só é carregado quando alguém abre uma apresentação.
import { ErroApi, chamar, chamarBytes } from '../lib/http.js';
import { abrirDocumento, desenharPagina } from '../lib/pdfjs.js';

const $ = (s, r = document) => r.querySelector(s);
const espera = (ms) => new Promise((ok) => setTimeout(ok, ms));
const ignoraTecla = (alvo) => !!alvo?.closest?.('input, textarea, select, [contenteditable], dialog[open]');
const TENTATIVAS = 3;

export function criarApresentacao({ sala, enviar, toast, papel, fecharPainel }) {
  const E = {
    servidor: null, // último estado anunciado pelo servidor: { pagina, total, versao, titulo? }
    local: null, // anfitrião: { id, titulo, doc } = o PDF inteiro aberto neste navegador
    mostrada: 0, // página que está na tela (ou sendo desenhada)
    exibido: null, // { docObj, pagina } = o documento que está desenhado agora (serve para redesenhar quando a janela muda de tamanho)
    remoto: null, // cliente: o PDF de uma página só que está na tela
    ordem: 0, // identifica o pedido mais novo (resposta atrasada de uma página antiga nunca sobrepõe a nova)
    tarefa: null,
    ocupado: false, // uma página está sendo baixada/desenhada (o redesenho por mudança de tamanho espera)
    ultimoEnvio: 0, // quando o anfitrião mandou a última troca de página (ignora o "eco" atrasado do servidor)
    ligado: false,
  };
  const ehAnfitriao = () => papel() === 'anfitriao';
  const raiz = () => $('[data-apres]');
  const quadro = () => $('[data-apres-quadro]');
  const aviso = () => $('[data-apres-aviso]');
  const caixa = () => ({ largura: quadro().clientWidth - 16, altura: quadro().clientHeight - 16 });

  /* ── o que aparece ─────────────────────────────────────────────────────────────────────────────────────── */
  function mostrarQuadro(sim) {
    raiz().hidden = !sim;
    $('.reu-palco').classList.toggle('com-apres', sim);
    $('[data-ctl=apresentacao]')?.setAttribute('aria-pressed', String(sim));
    if (!sim && document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  }

  function pintarControles() {
    const e = E.servidor;
    if (!e) return;
    const anf = ehAnfitriao();
    const n = E.mostrada || e.pagina;
    $('[data-apres-contador]').textContent = `${n} / ${e.total}`;
    $('[data-apres-controles]').hidden = !anf;
    $('[data-apres-rotulo]').textContent = anf ? `Apresentando: ${e.titulo ?? 'PDF'}` : 'O anfitrião está apresentando';
    $('[data-apres-anterior]').disabled = n <= 1;
    $('[data-apres-proxima]').disabled = n >= e.total;
    $('[data-apres-anuncio]').textContent = `Página ${n} de ${e.total}`;
    quadro().classList.toggle('reu-apres__quadro--ativo', anf);
    $('[data-apres-fullscreen]').hidden = !document.fullscreenEnabled;
  }

  function mensagem(texto, comBotao = false) {
    const a = aviso();
    a.hidden = !texto;
    $('[data-apres-aviso-texto]').textContent = texto;
    $('[data-apres-tentar]').hidden = !comBotao;
  }

  /* ── desenhar ──────────────────────────────────────────────────────────────────────────────────────────── */
  /**
   * Desenha a página `pagina` de `docObj` num canvas novo (fora da tela) e só troca quando ficou pronto: sem piscar.
   * `valido()` diz se ainda é o pedido mais novo. Devolve true se desenhou.
   */
  async function renderizar(docObj, pagina, valido) {
    E.tarefa?.cancel?.();
    const canvas = document.createElement('canvas');
    canvas.className = 'reu-apres__folha';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `Página ${E.mostrada} da apresentação`);
    try {
      const tarefa = await desenharPagina(docObj.doc, pagina, canvas, caixa());
      E.tarefa = tarefa;
      await tarefa.promise;
    } catch (e) {
      if (e?.name === 'RenderingCancelledException' || !valido()) return false; // já passou para outra página
      mensagem('Não consegui desenhar esta página.');
      return false;
    }
    if (!valido()) return false;
    const antiga = $('.reu-apres__folha', quadro());
    if (antiga) antiga.replaceWith(canvas);
    else quadro().prepend(canvas);
    E.exibido = { docObj, pagina };
    mensagem('');
    return true;
  }

  const localCorresponde = () => !!E.local && !!E.servidor && E.local.titulo === E.servidor.titulo && E.local.doc.total === E.servidor.total;

  async function desenharAtual(n) {
    const minha = ++E.ordem;
    const valido = () => minha === E.ordem;
    E.mostrada = n;
    E.ocupado = true;
    pintarControles();
    try {
      if (localCorresponde()) return void (await renderizar(E.local.doc, n, valido));
      // Cliente (ou anfitrião sem o PDF aberto neste navegador): pede só a página atual ao servidor.
      if (!E.exibido) mensagem('Carregando a página…');
      await espera(80); // anfitrião passando várias páginas rápido: só a última é pedida
      for (let tentativa = 0; tentativa <= TENTATIVAS; tentativa += 1) {
        if (!valido()) return;
        try {
          const bytes = await chamarBytes(`/reuniao/${encodeURIComponent(sala)}/apresentacao/pagina/${n}`, { tempoMs: 20_000 });
          if (!valido()) return;
          const novo = await abrirDocumento(bytes);
          if (!valido()) return novo.destruir();
          if (await renderizar(novo, 1, valido)) {
            E.remoto?.destruir();
            E.remoto = novo;
          } else novo.destruir();
          return;
        } catch (erro) {
          if (!valido()) return;
          if (erro instanceof ErroApi && (erro.status === 409 || erro.status === 404)) return; // o anfitrião já mudou ou parou: o aviso do servidor vem em seguida
          if (tentativa === TENTATIVAS) return mensagem('Não consegui carregar esta página.', true);
          await espera(600 * 2 ** tentativa);
        }
      }
    } finally {
      if (valido()) E.ocupado = false;
    }
  }

  function esconder() {
    ++E.ordem;
    E.tarefa?.cancel?.();
    E.servidor = null;
    E.exibido = null;
    E.mostrada = 0;
    E.remoto?.destruir();
    E.remoto = null;
    $('.reu-apres__folha', quadro())?.remove();
    mensagem('');
    mostrarQuadro(false);
  }

  /* ── o que vem do servidor ─────────────────────────────────────────────────────────────────────────────── */
  function aoEstado(e, { forcar = false } = {}) {
    if (!e) {
      if (E.local) {
        E.local.doc.destruir();
        E.local = null;
      }
      return esconder();
    }
    const mudouDeApresentacao = !E.servidor || E.servidor.versao !== e.versao || E.servidor.total !== e.total;
    E.servidor = e;
    mostrarQuadro(true);
    if (ehAnfitriao() && localCorresponde() && E.mostrada > 0 && Date.now() - E.ultimoEnvio < 800 && e.pagina !== E.mostrada) return pintarControles(); // eco atrasado de uma página que o anfitrião já passou
    if (!forcar && !mudouDeApresentacao && e.pagina === E.mostrada) return pintarControles();
    desenharAtual(e.pagina);
  }

  /** Chegou na sala (ou voltou depois de uma queda). O anfitrião que já estava apresentando retoma de onde parou. */
  function aoBemvindo(e) {
    if (ehAnfitriao() && E.local && !e) {
      E.ultimoEnvio = Date.now();
      enviar({ tipo: 'apresentar', id: E.local.id, pagina: E.mostrada || 1 });
      return;
    }
    aoEstado(e, { forcar: true });
  }

  /** Erros que o servidor devolve a comandos de apresentação. Devolve true se tratou. */
  function aoErro(codigo) {
    if (codigo === 'apresentacao-inexistente') toast('Esse PDF não existe mais. Escolha outro.');
    else if (codigo === 'apresentacao') toast('Não consegui mostrar a apresentação agora. Tente de novo.');
    else if (codigo === 'sem-apresentacao') aoEstado(null);
    else if (codigo !== 'pagina-invalida') return false;
    return true;
  }

  /* ── ações do anfitrião ────────────────────────────────────────────────────────────────────────────────── */
  function irPara(n) {
    const e = E.servidor;
    if (!ehAnfitriao() || !e) return;
    const alvo = Math.min(Math.max(n, 1), e.total);
    if (alvo === E.mostrada) return;
    E.ultimoEnvio = Date.now();
    desenharAtual(alvo); // desenha na hora (sem esperar o servidor) e avisa a sala
    enviar({ tipo: 'pagina', n: alvo });
  }
  const proxima = () => irPara(E.mostrada + 1);
  const anterior = () => irPara(E.mostrada - 1);

  function parar() {
    enviar({ tipo: 'parar-apresentacao' });
    aoEstado(null);
  }

  async function apresentar(item, botao) {
    botao.disabled = true;
    const rotulo = botao.textContent;
    botao.textContent = 'Abrindo…';
    try {
      const bytes = await chamarBytes(`/admin/apresentacoes/${encodeURIComponent(item.id)}/pdf`, { tempoMs: 60_000 });
      const doc = await abrirDocumento(bytes);
      E.local?.doc.destruir();
      E.local = { id: item.id, titulo: item.titulo, doc };
      E.ultimoEnvio = Date.now();
      E.mostrada = 0; // nada desenhado ainda deste PDF: o primeiro estado do servidor NÃO é um eco atrasado
      if (!enviar({ tipo: 'apresentar', id: item.id, pagina: 1 })) throw new ErroApi(0, 'REDE', 'Sem conexão com a sala. Tente de novo.');
      $('[data-dialogo-apres]').close();
      fecharPainel();
    } catch (err) {
      $('[data-apres-erro]').textContent = err instanceof ErroApi ? err.message : 'Não consegui abrir este PDF.';
      botao.disabled = false;
      botao.textContent = rotulo;
    }
  }

  /* ── janela para escolher o PDF ────────────────────────────────────────────────────────────────────────── */
  async function abrirEscolha() {
    const d = $('[data-dialogo-apres]');
    const lista = $('[data-apres-lista]');
    const erro = $('[data-apres-erro]');
    erro.textContent = '';
    $('[data-apres-parar-dialogo]').hidden = !E.servidor;
    lista.replaceChildren(Object.assign(document.createElement('li'), { className: 'reu-apres-lista__aviso', textContent: 'Abrindo a biblioteca…' }));
    d.showModal();
    let r;
    try {
      r = await chamar('/admin/apresentacoes');
    } catch (err) {
      const texto = err instanceof ErroApi && err.status === 403 ? 'Sua conta não tem acesso à biblioteca de apresentações.' : err instanceof ErroApi ? err.message : 'Não consegui abrir a biblioteca.';
      return lista.replaceChildren(Object.assign(document.createElement('li'), { className: 'reu-apres-lista__aviso', textContent: texto }));
    }
    if (!r.apresentacoes.length) return lista.replaceChildren(Object.assign(document.createElement('li'), { className: 'reu-apres-lista__aviso', textContent: 'Nenhum PDF na biblioteca ainda. No painel, abra Agendamento → Apresentação e suba um.' }));
    lista.replaceChildren(
      ...r.apresentacoes.map((a) => {
        const li = document.createElement('li');
        li.className = 'reu-apres-lista__item';
        const texto = document.createElement('div');
        const titulo = Object.assign(document.createElement('strong'), { textContent: a.titulo });
        const meta = Object.assign(document.createElement('span'), { textContent: `${a.paginas} ${a.paginas === 1 ? 'página' : 'páginas'}` });
        texto.append(titulo, meta);
        const agora = E.local?.id === a.id && !!E.servidor;
        const botao = Object.assign(document.createElement('button'), { type: 'button', className: 'reu-btn reu-btn--laranja', textContent: agora ? 'Em exibição' : 'Apresentar', disabled: agora });
        botao.setAttribute('aria-label', `${agora ? 'Em exibição' : 'Apresentar'}: ${a.titulo}`);
        botao.addEventListener('click', () => apresentar(a, botao));
        li.append(texto, botao);
        return li;
      }),
    );
  }

  /* ── ligações da tela (uma vez) ────────────────────────────────────────────────────────────────────────── */
  function ligar() {
    if (E.ligado) return;
    E.ligado = true;
    $('[data-ctl=apresentacao]').addEventListener('click', abrirEscolha);
    $('[data-apres-fechar]').addEventListener('click', () => $('[data-dialogo-apres]').close());
    $('[data-apres-parar-dialogo]').addEventListener('click', () => {
      $('[data-dialogo-apres]').close();
      parar();
    });
    $('[data-apres-anterior]').addEventListener('click', anterior);
    $('[data-apres-proxima]').addEventListener('click', proxima);
    $('[data-apres-parar]').addEventListener('click', parar);
    $('[data-apres-tentar]').addEventListener('click', () => E.servidor && desenharAtual(E.servidor.pagina));
    $('[data-apres-fullscreen]').addEventListener('click', () => {
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
      else raiz().requestFullscreen?.().catch(() => toast('Não foi possível abrir em tela cheia.'));
    });
    document.addEventListener('fullscreenchange', () => {
      const cheia = document.fullscreenElement === raiz();
      $('[data-apres-fullscreen]').textContent = cheia ? 'Sair da tela cheia' : 'Tela cheia';
      raiz().classList.toggle('reu-apres--cheia', cheia);
    });

    // Teclado do anfitrião: setas, PageUp/PageDown, Home/End (e espaço quando nada mais está em foco).
    document.addEventListener('keydown', (e) => {
      if (!ehAnfitriao() || raiz().hidden || !E.servidor || e.ctrlKey || e.metaKey || e.altKey || ignoraTecla(e.target)) return;
      const t = e.key;
      let acao = null;
      if (t === 'ArrowRight' || t === 'PageDown') acao = proxima;
      else if (t === 'ArrowLeft' || t === 'PageUp') acao = anterior;
      else if (t === 'Home') acao = () => irPara(1);
      else if (t === 'End') acao = () => irPara(E.servidor.total);
      else if (t === ' ' && (e.target === document.body || e.target === quadro())) acao = e.shiftKey ? anterior : proxima;
      if (!acao) return;
      e.preventDefault();
      acao();
    });

    // Clicar (lado direito avança, o terço esquerdo volta) ou deslizar o dedo.
    let inicio = null;
    const q = quadro();
    q.addEventListener('pointerdown', (e) => {
      inicio = ehAnfitriao() && e.isPrimary && (e.pointerType !== 'mouse' || e.button === 0) && !e.target.closest('button') ? { x: e.clientX, y: e.clientY } : null;
    });
    q.addEventListener('pointercancel', () => (inicio = null));
    q.addEventListener('pointerup', (e) => {
      if (!inicio || !ehAnfitriao() || !E.servidor) return;
      const dx = e.clientX - inicio.x;
      const dy = e.clientY - inicio.y;
      inicio = null;
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) {
        const r = q.getBoundingClientRect();
        (e.clientX - r.left < r.width * 0.33 ? anterior : proxima)();
      } else if (Math.abs(dx) >= 50 && Math.abs(dx) > Math.abs(dy) * 1.5) (dx < 0 ? proxima : anterior)();
    });

    // A janela mudou de tamanho (ou o celular girou): redesenha a mesma página, sem baixar de novo.
    let medida = null;
    const refazer = () => {
      clearTimeout(medida);
      medida = setTimeout(() => {
        if (!E.exibido || raiz().hidden) return;
        if (E.ocupado) return refazer(); // há uma página nova a caminho: ela já será desenhada no tamanho certo
        const { docObj, pagina } = E.exibido;
        const ordem = E.ordem;
        renderizar(docObj, pagina, () => ordem === E.ordem);
      }, 150);
    };
    new ResizeObserver(refazer).observe(q);
  }

  /** Saiu da sala: solta o PDF e esconde o quadro. */
  function limpar() {
    E.local?.doc.destruir();
    E.local = null;
    esconder();
  }

  return { ligar, aoBemvindo, aoEstado, aoErro, limpar, pintarControles };
}
