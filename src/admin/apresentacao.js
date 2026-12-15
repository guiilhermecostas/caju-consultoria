// Aba "Apresentação" (Agendamento → Apresentação): os PDFs que o anfitrião mostra dentro da reunião.
// Aqui a equipe sobe, confere, renomeia e apaga; quem apresenta é o anfitrião, na sala (src/reuniao/apresentacao.js).
// O servidor decide tudo (permissão, tamanho, quem pode apagar); a tela só mostra o que ele devolve.
// Títulos, nomes de arquivo e de pessoas vêm de texto digitado: sempre por textContent.
import { LIMITES_APRESENTACAO } from '../../shared/apresentacao.js';
import { abrirDocumento, desenharPagina } from '../lib/pdfjs.js';
import { ErroApi, chamar, chamarBytes } from '../lib/http.js';
import { el } from './dom.js';
import { avisar, comTrava, confirmar, dataHora, tamanhoLegivel, textoDoErro } from './ui.js';
import './apresentacao.css';

const MB = Math.round(LIMITES_APRESENTACAO.pdfBytes / 1024 / 1024);

const lerBase64 = (arquivo) =>
  new Promise((ok, falhou) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(',')[1] ?? '');
    r.onerror = () => falhou(r.error);
    r.readAsDataURL(arquivo);
  });

const ICONE_PDF = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 13h6M9 17h4"/></svg>';
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

export function criarApresentacao({ raiz, aoSessaoExpirar }) {
  let montado = false;
  let rodada = 0; // resposta atrasada de uma consulta antiga nunca sobrepõe a mais nova
  let dados = null;
  const refs = {};

  const falha = (err) => {
    if (aoSessaoExpirar(err)) return true;
    avisar(textoDoErro(err), 'erro');
    return false;
  };

  /* ───────── montagem (uma vez) ───────── */
  function montar() {
    if (montado) return;
    montado = true;

    refs.arquivo = el('input', { type: 'file', accept: 'application/pdf,.pdf', className: 'apr-arquivo' });
    refs.arquivo.setAttribute('aria-label', 'Escolher um PDF');
    refs.arquivo.addEventListener('change', () => {
      const f = refs.arquivo.files?.[0];
      refs.arquivo.value = '';
      if (f) enviar(f);
    });
    refs.botaoEnviar = el('button', { className: 'adm-btn adm-btn--laranja', type: 'button', textContent: 'Escolher PDF' });
    refs.botaoEnviar.addEventListener('click', () => refs.arquivo.click());
    refs.erro = el('p', { className: 'adm-erro', role: 'alert' });
    refs.estado = el('p', { className: 'apr-estado', role: 'status' });
    refs.zona = el(
      'div',
      { className: 'apr-zona' },
      el('p', { className: 'apr-zona__titulo', textContent: 'Arraste um PDF para cá' }),
      el('p', { className: 'adm-sub', textContent: `ou escolha no computador ou no celular. Até ${MB} MB e ${LIMITES_APRESENTACAO.paginas} páginas.` }),
      refs.botaoEnviar,
      refs.arquivo,
    );
    // arrastar e soltar: só aceita um PDF; qualquer outra coisa recebe o motivo
    for (const ev of ['dragenter', 'dragover']) refs.zona.addEventListener(ev, (e) => (e.preventDefault(), refs.zona.classList.add('apr-zona--sobre')));
    for (const ev of ['dragleave', 'drop']) refs.zona.addEventListener(ev, () => refs.zona.classList.remove('apr-zona--sobre'));
    refs.zona.addEventListener('drop', (e) => {
      e.preventDefault();
      const f = e.dataTransfer?.files?.[0];
      if (f) enviar(f);
    });

    refs.uso = el('p', { className: 'adm-pequeno apr-uso' });
    refs.lista = el('ul', { className: 'apr-lista' });
    refs.vazio = el('p', { className: 'adm-aviso', textContent: 'Nenhum PDF ainda. Suba o primeiro acima: ele aparece na sala de reunião, em "Apresentação".' });

    raiz.append(
      el(
        'section',
        { className: 'adm-cartao apr-cartao' },
        el('h2', { textContent: 'Apresentações da reunião' }),
        el('p', { className: 'adm-sub', textContent: 'Suba PDFs para mostrar durante a reunião. Na sala, o anfitrião escolhe um deles em "Apresentação" e passa as páginas pelas setas do teclado ou clicando; o cliente vê só a página que estiver na tela.' }),
        refs.zona,
        refs.erro,
        refs.estado,
      ),
      el('h2', { className: 'adm-subtitulo', textContent: 'PDFs guardados' }),
      refs.uso,
      refs.vazio,
      refs.lista,
    );
  }

  /* ───────── lista ───────── */
  async function carregar() {
    const minha = ++rodada;
    try {
      const r = await chamar('/admin/apresentacoes');
      if (minha !== rodada) return;
      dados = r;
      desenhar();
    } catch (err) {
      if (minha === rodada) falha(err);
    }
  }

  function desenhar() {
    if (!dados) return;
    const lista = dados.apresentacoes;
    refs.vazio.hidden = lista.length > 0;
    refs.uso.hidden = lista.length === 0;
    refs.uso.textContent = `${plural(lista.length, 'PDF', 'PDFs')} de ${dados.limites.quantidade} · ${tamanhoLegivel(dados.usadoBytes)} de ${Math.round(dados.limites.totalBytes / 1024 / 1024)} MB usados`;
    refs.lista.replaceChildren(...lista.map(cartao));
  }

  function cartao(a) {
    const icone = el('span', { className: 'apr-item__icone' });
    icone.innerHTML = ICONE_PDF; // SVG fixo escrito aqui (nenhum dado de fora entra neste innerHTML)
    const botoes = el('div', { className: 'apr-item__acoes' });
    const ver = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Visualizar' });
    ver.addEventListener('click', () => visualizar(a));
    botoes.append(ver);
    if (a.podeMexer) {
      const ren = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Renomear' });
      ren.addEventListener('click', () => renomear(a));
      const apagar = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini apr-perigo', type: 'button', textContent: 'Apagar' });
      apagar.addEventListener('click', () => apagarPdf(a, apagar));
      botoes.append(ren, apagar);
    }
    return el(
      'li',
      { className: 'apr-item' },
      icone,
      el(
        'div',
        { className: 'apr-item__corpo' },
        el('div', { className: 'apr-item__topo' }, el('strong', { className: 'apr-item__titulo', textContent: a.titulo }), ...(a.emUso ? [el('span', { className: 'apr-selo', textContent: 'Em uso agora' })] : [])),
        el('p', { className: 'adm-pequeno', textContent: `${plural(a.paginas, 'página', 'páginas')} · ${tamanhoLegivel(a.tamanho)} · enviado por ${a.criadoPorNome} em ${dataHora(a.criadoEm)}` }),
        el('p', { className: 'adm-pequeno apr-item__arquivo', textContent: a.arquivo }),
      ),
      botoes,
    );
  }

  /* ───────── enviar ───────── */
  async function enviar(f) {
    refs.erro.textContent = '';
    if (!/\.pdf$/i.test(f.name) || (f.type && f.type !== 'application/pdf')) return (refs.erro.textContent = 'Escolha um arquivo PDF.');
    if (f.size > LIMITES_APRESENTACAO.pdfBytes) return (refs.erro.textContent = `Esse PDF passou do limite de ${MB} MB.`);
    if (f.size === 0) return (refs.erro.textContent = 'Esse arquivo está vazio.');
    refs.botaoEnviar.disabled = true;
    refs.estado.textContent = `Enviando “${f.name}”…`;
    try {
      const conteudo = await lerBase64(f);
      await chamar('/admin/apresentacoes', { metodo: 'POST', corpo: { nome: f.name, conteudo }, tempoMs: 90_000 });
      avisar('PDF guardado. Já aparece na sala de reunião.');
      await carregar();
    } catch (err) {
      if (!aoSessaoExpirar(err)) refs.erro.textContent = textoDoErro(err);
    } finally {
      refs.estado.textContent = '';
      refs.botaoEnviar.disabled = false;
    }
  }

  /* ───────── renomear ───────── */
  function renomear(a) {
    const d = el('dialog', { className: 'adm-dialogo apr-janela' });
    d.setAttribute('aria-labelledby', 'apr-ren-titulo');
    const campo = el('input', { type: 'text', value: a.titulo, maxLength: LIMITES_APRESENTACAO.titulo.max, autocomplete: 'off', required: true });
    const erro = el('p', { className: 'adm-erro', role: 'alert' });
    const voltar = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Voltar' });
    const salvar = el('button', { className: 'adm-btn adm-btn--laranja', type: 'submit', textContent: 'Salvar' });
    const form = el('form', { noValidate: true }, el('h2', { id: 'apr-ren-titulo', textContent: 'Renomear apresentação' }), el('label', { className: 'adm-campo' }, el('span', { textContent: 'Título (aparece só para a equipe)' }), campo), erro, el('div', { className: 'adm-dialogo__acoes' }, voltar, salvar));
    voltar.addEventListener('click', () => d.close());
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      erro.textContent = '';
      comTrava(salvar, async () => {
        try {
          await chamar(`/admin/apresentacoes/${encodeURIComponent(a.id)}`, { metodo: 'PATCH', corpo: { titulo: campo.value } });
          d.close();
          await carregar();
        } catch (err) {
          if (!aoSessaoExpirar(err)) erro.textContent = textoDoErro(err);
        }
      });
    });
    d.addEventListener('close', () => d.remove());
    d.append(form);
    document.body.append(d);
    d.showModal();
    campo.select();
  }

  /* ───────── apagar ───────── */
  async function apagarPdf(a, botao) {
    if (!(await confirmar({ titulo: 'Apagar este PDF?', texto: `“${a.titulo}” sai da biblioteca e deixa de aparecer na sala de reunião. Isso não dá para desfazer.`, ok: 'Apagar', perigo: true }))) return;
    await comTrava(botao, async () => {
      try {
        await chamar(`/admin/apresentacoes/${encodeURIComponent(a.id)}`, { metodo: 'DELETE' });
        avisar('PDF apagado.');
        await carregar();
      } catch (err) {
        falha(err);
        if (err instanceof ErroApi && err.status === 409) await carregar(); // alguém começou a apresentar enquanto a tela estava aberta
      }
    });
  }

  /* ───────── visualizar ───────── */
  async function visualizar(a) {
    const d = el('dialog', { className: 'adm-dialogo apr-previa' });
    d.setAttribute('aria-labelledby', 'apr-previa-titulo');
    const canvas = el('canvas', { className: 'apr-previa__folha' });
    canvas.setAttribute('aria-label', 'Página do PDF');
    const palco = el('div', { className: 'apr-previa__palco' }, canvas);
    const aviso = el('p', { className: 'apr-previa__aviso', role: 'status', textContent: 'Abrindo o PDF…' });
    palco.append(aviso);
    const anterior = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Anterior', disabled: true });
    const proxima = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Próxima', disabled: true });
    const contador = el('span', { className: 'apr-previa__contador', textContent: `— / ${a.paginas}` });
    const fechar = el('button', { className: 'adm-btn adm-btn--laranja adm-btn--mini', type: 'button', textContent: 'Fechar' });
    d.append(el('h2', { id: 'apr-previa-titulo', className: 'apr-previa__titulo', textContent: a.titulo }), palco, el('div', { className: 'apr-previa__barra' }, anterior, contador, proxima, fechar));

    let doc = null;
    let pagina = 1;
    let tarefa = null;
    let ordem = 0;
    let vivo = true;

    async function mostrar(n) {
      if (!doc) return;
      pagina = Math.min(Math.max(n, 1), doc.total);
      const minha = ++ordem;
      tarefa?.cancel?.();
      contador.textContent = `${pagina} / ${doc.total}`;
      anterior.disabled = pagina <= 1;
      proxima.disabled = pagina >= doc.total;
      try {
        const caixa = { largura: palco.clientWidth - 8, altura: palco.clientHeight - 8 };
        tarefa = await desenharPagina(doc.doc, pagina, canvas, caixa);
        await tarefa.promise;
        if (minha === ordem) aviso.hidden = true;
      } catch (e) {
        if (e?.name === 'RenderingCancelledException' || minha !== ordem) return; // a pessoa já passou para outra página
        aviso.hidden = false;
        aviso.textContent = 'Não consegui desenhar esta página.';
      }
    }

    anterior.addEventListener('click', () => mostrar(pagina - 1));
    proxima.addEventListener('click', () => mostrar(pagina + 1));
    fechar.addEventListener('click', () => d.close());
    d.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'PageDown') (e.preventDefault(), mostrar(pagina + 1));
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') (e.preventDefault(), mostrar(pagina - 1));
    });
    let medida = null;
    const refazer = () => {
      clearTimeout(medida);
      medida = setTimeout(() => doc && mostrar(pagina), 150);
    };
    addEventListener('resize', refazer);
    d.addEventListener('close', () => {
      vivo = false;
      removeEventListener('resize', refazer);
      clearTimeout(medida);
      tarefa?.cancel?.();
      doc?.destruir();
      d.remove();
    });
    document.body.append(d);
    d.showModal();
    try {
      const bytes = await chamarBytes(`/admin/apresentacoes/${encodeURIComponent(a.id)}/pdf`);
      if (!vivo) return;
      doc = await abrirDocumento(bytes);
      if (!vivo) return doc.destruir();
      await mostrar(1);
    } catch (err) {
      if (!vivo) return;
      if (aoSessaoExpirar(err)) return d.close();
      aviso.hidden = false;
      aviso.textContent = err instanceof ErroApi ? textoDoErro(err) : 'Não consegui abrir este PDF.';
    }
  }

  return {
    abrir() {
      montar();
      carregar();
    },
    fechar() {
      rodada += 1; // consulta em andamento deixa de valer
    },
  };
}
