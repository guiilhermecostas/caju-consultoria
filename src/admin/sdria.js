// SDR IA (só dono e quem tem acesso total): conversa com a IA que atende os clientes pelo WhatsApp, ensina (texto, sites, links de vídeo)
// e vê/edita o que ela já sabe. Tudo o que é conversado fica salvo no servidor. O que a IA aprende vira "conhecimento" que ela usa
// nas conversas com os clientes (sempre dentro das regras de segurança do atendimento).
// Texto da equipe e da IA entra SEMPRE por textContent; links só se forem http(s).
import { IDS_TIPOS_CONHECIMENTO, LIMITES_SDRIA, TIPOS_CONHECIMENTO } from '../../shared/sdr-ia.js';
import { ErroApi, chamar } from '../lib/http.js';
import { $, el, urlSegura } from './dom.js';
import { abas, avisar, comTrava, confirmar, dataHora, textoDoErro } from './ui.js';
import './sdria.css';

const SUGESTOES = [
  'Cole aqui o link de um site ou vídeo para eu aprender com ele.',
  'Me ajude a criar um pitch para barbearias.',
  'O que você gostaria de testar com os nossos clientes?',
  'Como você responde a "não tenho tempo"?',
];

export function criarSdrIa({ raiz, aoSessaoExpirar }) {
  const estado = { mensagens: [], conhecimento: [], configurado: true, uso: null, enviando: false, adicionando: false };
  const refs = {};
  let montado = false;
  let rodada = 0;

  const falha = (err) => {
    if (aoSessaoExpirar(err)) return true;
    avisar(textoDoErro(err), 'erro');
    return false;
  };

  /* ───────── montagem (uma vez) ───────── */
  function montar() {
    if (montado) return;
    montado = true;

    refs.msgs = el('div', { className: 'sdria-msgs', role: 'log', tabIndex: 0 });
    refs.msgs.setAttribute('aria-live', 'polite');
    refs.msgs.setAttribute('aria-label', 'Conversa com a SDR IA');
    refs.texto = el('textarea', { className: 'adm-area sdria-form__texto', rows: 3, maxLength: LIMITES_SDRIA.mensagem, placeholder: 'Ensine, pergunte ou cole um link de site ou vídeo…', name: 'texto' });
    refs.texto.setAttribute('aria-label', 'Mensagem para a SDR IA');
    refs.enviar = el('button', { className: 'adm-btn adm-btn--laranja', type: 'submit', textContent: 'Enviar' });
    refs.erro = el('p', { className: 'adm-erro', role: 'alert' });
    refs.uso = el('span', { className: 'adm-pequeno sdria-uso' });
    const form = el('form', { className: 'sdria-form' }, refs.texto, el('div', { className: 'sdria-form__rodape' }, refs.uso, refs.enviar));
    form.noValidate = true;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      enviar();
    });
    refs.texto.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        enviar();
      }
    });

    refs.chat = el('section', { className: 'adm-cartao sdria-chat', 'aria-label': 'Conversa' }, el('div', { className: 'sdria-topo' }, el('strong', { textContent: 'Conversa com a SDR IA' }), el('span', { className: 'adm-pequeno', textContent: 'tudo fica salvo' })), refs.msgs, refs.erro, form);

    refs.lista = el('ul', { className: 'sdria-lista' });
    refs.vazioSaber = el('p', { className: 'adm-vazio', textContent: 'Ainda não há nada aqui. Converse com a IA, mande links ou adicione uma nota: tudo o que ela aprender aparece nesta lista.' });
    refs.adicionar = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Adicionar nota', 'data-rastro': 'Adicionar conhecimento da SDR IA' });
    refs.adicionar.addEventListener('click', () => {
      estado.adicionando = !estado.adicionando;
      desenharNovo();
    });
    refs.novo = el('div', { className: 'sdria-novo', hidden: true });
    refs.saber = el('aside', { className: 'adm-cartao sdria-saber', 'aria-label': 'O que a IA sabe' }, el('div', { className: 'sdria-topo' }, el('strong', { 'data-sdria-titulo': '', textContent: 'O que a IA sabe' }), refs.adicionar), refs.novo, refs.lista, refs.vazioSaber);

    refs.abas = abas([['conversa', 'Conversa'], ['saber', 'O que ela sabe']], (id) => {
      refs.corpo.dataset.aba = id;
    });
    refs.corpo = el('div', { className: 'sdria', 'data-aba': 'conversa' }, refs.chat, refs.saber);
    refs.config = el('p', { className: 'adm-aviso', hidden: true, textContent: 'A SDR IA ainda não está ativa: falta a chave do Claude (ANTHROPIC_API_KEY) no servidor. Enquanto isso, você já pode escrever notas de conhecimento.' });

    raiz.replaceChildren(
      el('p', { className: 'adm-sub sdria-intro', textContent: 'Aqui você conversa, ensina e treina a IA que faz o primeiro contato com os clientes. Ela guarda o que aprende e usa nos pitches, para marcar videochamadas, nos retornos e nos lembretes.' }),
      el('p', { className: 'sdria-aviso', role: 'note' }, el('strong', { textContent: 'Como funciona: ' }), 'tudo o que você escreve aqui fica salvo. Sites e links de vídeo: ela lê o texto da página (em vídeos, só título e descrição; para ela aprender o conteúdo, cole a transcrição). O que ela aprende não muda as regras de segurança: nas mensagens aos clientes nunca entram preços, números, links nem promessas.'),
      refs.config,
      el('div', { className: 'sdria-abas' }, refs.abas.barra),
      refs.corpo,
    );
    refs.abas.marcar('conversa');
  }

  /* ───────── desenho ───────── */
  const rotuloHora = (iso) => dataHora(iso);

  function bolha(m, { aprendidos = [], pendente = false } = {}) {
    const minha = m.papel === 'equipe';
    const b = el('div', { className: `sdria-msg ${minha ? 'sdria-msg--equipe' : 'sdria-msg--ia'}${pendente ? ' sdria-msg--pendente' : ''}` }, el('div', { className: 'sdria-msg__quem', textContent: minha ? m.autor || 'Você' : 'SDR IA' }), el('p', { className: 'sdria-msg__texto', textContent: m.texto }));
    if (m.criadoEm) b.append(el('time', { className: 'sdria-msg__hora', dateTime: m.criadoEm, textContent: rotuloHora(m.criadoEm) }));
    if (aprendidos.length) b.append(el('div', { className: 'sdria-aprendi' }, el('span', { textContent: 'Aprendi e guardei:' }), ...aprendidos.map((a) => el('span', { className: `sdria-chip sdria-chip--${a.tipo}`, textContent: `${TIPOS_CONHECIMENTO[a.tipo] ?? 'Nota'} · ${a.titulo}` }))));
    return b;
  }

  function desenharMensagens({ rolar = true } = {}) {
    const noFim = refs.msgs.scrollHeight - refs.msgs.scrollTop - refs.msgs.clientHeight < 80;
    if (!estado.mensagens.length && !estado.pendente) {
      refs.msgs.replaceChildren(
        el('div', { className: 'sdria-vazio' }, el('p', { textContent: 'Comece por aqui:' }), ...SUGESTOES.map((s) => {
          const b = el('button', { className: 'sdria-sugestao', type: 'button', textContent: s });
          b.addEventListener('click', () => {
            refs.texto.value = s;
            refs.texto.focus();
          });
          return b;
        })),
      );
      return;
    }
    const itens = estado.mensagens.map((m) => bolha(m, { aprendidos: m.aprendidos ?? [] }));
    if (estado.pendente) itens.push(bolha({ papel: 'equipe', autor: 'Você', texto: estado.pendente }, { pendente: true }), el('div', { className: 'sdria-digitando', role: 'status', textContent: 'A SDR IA está pensando… (pode levar até um minuto se você mandou links)' }));
    refs.msgs.replaceChildren(...itens);
    if (rolar || noFim) refs.msgs.scrollTop = refs.msgs.scrollHeight;
  }

  function desenharUso() {
    refs.uso.textContent = estado.uso ? `Mensagens de hoje: ${estado.uso.hoje} de ${estado.uso.limite}` : '';
    refs.enviar.disabled = estado.enviando;
    refs.enviar.textContent = estado.enviando ? 'Enviando…' : 'Enviar';
    refs.texto.disabled = estado.enviando;
    refs.config.hidden = estado.configurado;
  }

  function cartaoConhecimento(c) {
    const chipTipo = el('span', { className: `sdria-chip sdria-chip--${c.tipo}`, textContent: TIPOS_CONHECIMENTO[c.tipo] ?? 'Nota' });
    const origem = el('span', { className: 'adm-pequeno', textContent: c.origem === 'ia' ? 'Aprendido pela IA' : 'Ensinado pela equipe' });
    const texto = el('p', { className: 'sdria-item__texto', textContent: c.texto });
    const li = el('li', { className: `sdria-item${c.ativo ? '' : ' sdria-item--off'}` }, el('div', { className: 'sdria-item__topo' }, chipTipo, origem), el('strong', { className: 'sdria-item__titulo', textContent: c.titulo }), texto);
    const fonte = urlSegura(c.fonteUrl);
    if (fonte) li.append(el('a', { className: 'sdria-item__fonte', href: fonte, target: '_blank', rel: 'noopener noreferrer', textContent: 'Abrir a fonte' }));

    const ativo = el('label', { className: 'adm-check sdria-item__ativo' }, el('input', { type: 'checkbox', checked: c.ativo }), el('span', { textContent: c.ativo ? 'Em uso' : 'Desligado' }));
    ativo.querySelector('input').addEventListener('change', (e) => alterar(c.id, { ativo: e.target.checked }, e.target));
    const editar = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Editar' });
    editar.addEventListener('click', () => li.replaceWith(formularioEdicao(c)));
    const apagar = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini adm-btn--perigo', type: 'button', textContent: 'Apagar' });
    apagar.addEventListener('click', () => comTrava(apagar, () => remover(c)));
    const mais = el('button', { className: 'sdria-item__mais', type: 'button', textContent: 'Ver tudo', hidden: true });
    mais.addEventListener('click', () => {
      const aberto = texto.classList.toggle('sdria-item__texto--aberto');
      mais.textContent = aberto ? 'Ver menos' : 'Ver tudo';
    });
    if (c.texto.length > 220) {
      texto.classList.add('sdria-item__texto--curto');
      mais.hidden = false;
      texto.after(mais);
    }
    li.append(el('div', { className: 'sdria-item__acoes' }, ativo, editar, apagar));
    return li;
  }

  /** Formulário (criar ou editar) de um item de conhecimento. */
  function formulario({ item = null, aoSalvar, aoCancelar }) {
    const tipo = el('select', { name: 'tipo', 'aria-label': 'Tipo' }, ...IDS_TIPOS_CONHECIMENTO.map((id) => el('option', { value: id, textContent: TIPOS_CONHECIMENTO[id], selected: (item?.tipo ?? 'nota') === id })));
    const titulo = el('input', { type: 'text', name: 'titulo', maxLength: LIMITES_SDRIA.titulo, placeholder: 'Título (ex.: Como responder "está caro")', value: item?.titulo ?? '', required: true });
    titulo.setAttribute('aria-label', 'Título');
    const texto = el('textarea', { className: 'adm-area', name: 'texto', rows: 5, maxLength: LIMITES_SDRIA.texto, placeholder: 'O que a IA deve saber (argumento, resposta a objeção, fato sobre o nicho…)', required: true });
    texto.value = item?.texto ?? '';
    texto.setAttribute('aria-label', 'Conteúdo');
    const salvar = el('button', { className: 'adm-btn adm-btn--laranja adm-btn--mini', type: 'submit', textContent: 'Salvar' });
    const cancelar = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Cancelar' });
    const erro = el('p', { className: 'adm-erro', role: 'alert' });
    cancelar.addEventListener('click', aoCancelar);
    const f = el('form', { className: 'sdria-formitem' }, tipo, titulo, texto, erro, el('div', { className: 'sdria-formitem__botoes' }, cancelar, salvar));
    f.noValidate = true;
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      erro.textContent = '';
      comTrava(salvar, async () => {
        try {
          await aoSalvar({ tipo: tipo.value, titulo: titulo.value, texto: texto.value });
        } catch (err) {
          if (!aoSessaoExpirar(err)) erro.textContent = textoDoErro(err);
        }
      });
    });
    return f;
  }

  function formularioEdicao(c) {
    const f = formulario({
      item: c,
      aoSalvar: async (d) => {
        const r = await chamar(`/admin/sdria/conhecimento/${encodeURIComponent(c.id)}`, { metodo: 'PATCH', corpo: d });
        estado.conhecimento = estado.conhecimento.map((x) => (x.id === c.id ? r.item : x));
        desenharConhecimento();
        avisar('Conhecimento atualizado.');
      },
      aoCancelar: () => desenharConhecimento(),
    });
    const li = el('li', { className: 'sdria-item sdria-item--edicao' }, f);
    return li;
  }

  function desenharNovo() {
    refs.novo.hidden = !estado.adicionando;
    refs.adicionar.textContent = estado.adicionando ? 'Fechar' : 'Adicionar nota';
    if (!estado.adicionando) return refs.novo.replaceChildren();
    refs.novo.replaceChildren(
      formulario({
        aoSalvar: async (d) => {
          const r = await chamar('/admin/sdria/conhecimento', { metodo: 'POST', corpo: d });
          estado.conhecimento = [r.item, ...estado.conhecimento];
          estado.adicionando = false;
          desenharNovo();
          desenharConhecimento();
          avisar('Anotado: a IA já pode usar.');
        },
        aoCancelar: () => {
          estado.adicionando = false;
          desenharNovo();
        },
      }),
    );
    $('input[name=titulo]', refs.novo).focus();
  }

  function desenharConhecimento() {
    const ativos = estado.conhecimento.filter((c) => c.ativo).length;
    $('[data-sdria-titulo]', refs.saber).textContent = `O que a IA sabe (${ativos} em uso${estado.conhecimento.length !== ativos ? `, ${estado.conhecimento.length - ativos} desligado${estado.conhecimento.length - ativos === 1 ? '' : 's'}` : ''})`;
    refs.abas.rotular('saber', estado.conhecimento.length ? `O que ela sabe (${estado.conhecimento.length})` : 'O que ela sabe');
    refs.vazioSaber.hidden = estado.conhecimento.length > 0;
    refs.lista.replaceChildren(...estado.conhecimento.map(cartaoConhecimento));
  }

  /* ───────── ações ───────── */
  async function carregar() {
    const minha = ++rodada;
    try {
      const r = await chamar('/admin/sdria');
      if (minha !== rodada) return;
      estado.mensagens = r.mensagens;
      estado.conhecimento = r.conhecimento;
      estado.configurado = r.configurado;
      estado.uso = r.uso;
      desenharUso();
      desenharMensagens();
      desenharConhecimento();
    } catch (err) {
      if (minha === rodada) falha(err);
    }
  }

  async function enviar() {
    if (estado.enviando) return;
    const texto = refs.texto.value.trim();
    refs.erro.textContent = '';
    if (!texto) return void refs.texto.focus();
    estado.enviando = true;
    estado.pendente = texto;
    refs.texto.value = '';
    desenharUso();
    desenharMensagens();
    try {
      const r = await chamar('/admin/sdria/mensagens', { metodo: 'POST', corpo: { texto }, tempoMs: 150_000 });
      estado.pendente = null;
      const [deMim, daIa] = r.mensagens;
      estado.mensagens = [...estado.mensagens, deMim, { ...daIa, aprendidos: r.aprendidos }];
      if (estado.uso) estado.uso = { ...estado.uso, hoje: estado.uso.hoje + 1 };
      if (r.aprendidos.length) {
        const ids = new Set(r.aprendidos.map((a) => a.id));
        estado.conhecimento = [...r.aprendidos, ...estado.conhecimento.filter((c) => !ids.has(c.id))];
        desenharConhecimento();
      }
    } catch (err) {
      estado.pendente = null;
      refs.texto.value = texto; // nada se perde: o texto volta para a caixa
      if (err instanceof ErroApi && ['SDRIA_LIMITE_DIARIO', 'IA_OCUPADA', 'IA_NAO_CONFIGURADA', 'IA_FALHOU'].includes(err.codigo)) refs.erro.textContent = err.message;
      else if (!falha(err)) refs.erro.textContent = '';
      if (err instanceof ErroApi && err.codigo === 'IA_NAO_CONFIGURADA') estado.configurado = false;
    } finally {
      estado.enviando = false;
      desenharUso();
      desenharMensagens();
      refs.texto.focus();
    }
  }

  async function alterar(id, campos, controle) {
    controle.disabled = true;
    try {
      const r = await chamar(`/admin/sdria/conhecimento/${encodeURIComponent(id)}`, { metodo: 'PATCH', corpo: campos });
      estado.conhecimento = estado.conhecimento.map((x) => (x.id === id ? r.item : x));
    } catch (err) {
      falha(err);
    }
    desenharConhecimento();
  }

  async function remover(c) {
    if (!(await confirmar({ titulo: 'Apagar este conhecimento?', texto: `“${c.titulo}” deixa de existir e a IA não vai mais usar. A conversa em que ele apareceu continua salva.`, ok: 'Apagar', perigo: true }))) return;
    try {
      await chamar(`/admin/sdria/conhecimento/${encodeURIComponent(c.id)}`, { metodo: 'DELETE' });
      estado.conhecimento = estado.conhecimento.filter((x) => x.id !== c.id);
      desenharConhecimento();
      avisar('Apagado.');
    } catch (err) {
      falha(err);
    }
  }

  return {
    abrir() {
      montar();
      carregar();
    },
    fechar() {
      rodada += 1; // resposta que chegar depois de sair da aba é ignorada
    },
  };
}
