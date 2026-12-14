// SDR IA: chat com a IA que atende os clientes pelo WhatsApp, no estilo dos chats de IA (tela cheia, caixa de mensagem grande, menu ☰).
//  · As conversas são PÚBLICAS: toda a equipe vê, aprende e ensina. Tudo fica salvo; "Novo chat" começa outro assunto.
//  · Ninguém precisa "salvar": a cada mensagem a IA grava sozinha o que aprendeu (aparece como "Aprendi e guardei").
//  · O botão "Modo SDR" (sdria-modo.js) liga a IA no automático: 1 empresa nova a cada 10 min, com site pronto, para marcar videochamada.
//  · O menu ☰ abre a lista de conversas e, logo abaixo, o que a IA aprendeu (só dono e acesso total ligam/desligam, editam e apagam).
// Texto da equipe e da IA entra SEMPRE por textContent; links só se forem http(s).
import { LIMITES_SDRIA, TIPOS_CONHECIMENTO } from '../../shared/sdr-ia.js';
import { ErroApi, chamar } from '../lib/http.js';
import { el, urlSegura } from './dom.js';
import { criarModoSdr } from './sdria-modo.js';
import { avisar, comTrava, confirmar, dataHora, textoDoErro } from './ui.js';
import './sdria.css';

const SUGESTOES = [
  'Cole o link de um site ou vídeo para eu aprender com ele',
  'Me ajude a criar um pitch para barbearias',
  'O que você gostaria de testar com os nossos clientes?',
  'Como você responde a "não tenho tempo"?',
];
const ICONES = {
  menu: 'M4 7h16M4 12h16M4 17h16',
  novo: 'M12 20h8M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z',
  fechar: 'M6 6l12 12M18 6L6 18',
  enviar: 'M12 19V5M5 12l7-7 7 7',
  clipe: 'M21 11.5l-8.6 8.6a5 5 0 01-7-7l9-9a3.3 3.3 0 014.7 4.7l-9 9a1.7 1.7 0 01-2.4-2.4l8.3-8.3',
  faisca: 'M12 3.5l1.7 4.3 4.3 1.7-4.3 1.7L12 15.5l-1.7-4.3L6 9.5l4.3-1.7zM18 14.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z',
};
const icone = (d) => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', d);
  s.append(p);
  return s;
};
const primeiroNome = (n) => String(n ?? '').trim().split(/\s+/)[0] || '';

export function criarSdrIa({ raiz, aoSessaoExpirar, usuario = () => null }) {
  const estado = { conversas: [], conversa: null, mensagens: [], conhecimento: [], podeGerir: false, configurado: true, uso: null, enviando: false, pendente: null, gaveta: false, saberAberto: false };
  const refs = {};
  let montado = false;
  let rodada = 0;
  const modo = criarModoSdr({ aoSessaoExpirar }); // Modo SDR: a IA chama 1 empresa nova a cada 10 min (painel à direita)

  const falha = (err) => {
    if (aoSessaoExpirar(err)) return true;
    avisar(textoDoErro(err), 'erro');
    return false;
  };

  /* ───────── montagem (uma vez) ───────── */
  function montar() {
    if (montado) return;
    montado = true;

    refs.menu = el('button', { className: 'sdria-btn-icone', type: 'button', title: 'Conversas e o que a IA aprendeu', 'data-rastro': 'Abrir menu da SDR IA' }, icone(ICONES.menu));
    refs.menu.setAttribute('aria-label', 'Abrir o menu: conversas e o que a IA aprendeu');
    refs.menu.setAttribute('aria-expanded', 'false');
    refs.menu.addEventListener('click', () => alternarGaveta(true));
    refs.titulo = el('span', { className: 'sdria-barra__titulo', textContent: 'Novo chat' });
    refs.novo = el('button', { className: 'sdria-btn-icone', type: 'button', title: 'Novo chat', 'data-rastro': 'Novo chat da SDR IA' }, icone(ICONES.novo));
    refs.novo.setAttribute('aria-label', 'Novo chat');
    refs.novo.addEventListener('click', novoChat);
    const barra = el('header', { className: 'sdria-barra' }, refs.menu, refs.titulo, modo.botao, refs.novo);

    refs.saudacao = el('h2', { className: 'sdria-saudacao' });
    refs.sugestoes = el('div', { className: 'sdria-sugestoes' }, ...SUGESTOES.map((s) => {
      const b = el('button', { className: 'sdria-sugestao', type: 'button', textContent: s });
      b.addEventListener('click', () => {
        refs.texto.value = s;
        ajustarAltura();
        refs.texto.focus();
      });
      return b;
    }));
    refs.msgs = el('div', { className: 'sdria-msgs', role: 'log', tabIndex: 0 });
    refs.msgs.setAttribute('aria-live', 'polite');
    refs.msgs.setAttribute('aria-label', 'Conversa com a SDR IA');

    refs.texto = el('textarea', { className: 'sdria-compor__texto', rows: 1, maxLength: LIMITES_SDRIA.mensagem, placeholder: 'Ensine, pergunte ou cole um link, um texto ou a legenda de um vídeo (qualquer idioma)…', name: 'texto' });
    refs.texto.setAttribute('aria-label', 'Mensagem para a SDR IA');
    // Vídeo de verdade = a legenda dele (o YouTube não deixa o servidor baixar). O arquivo é lido AQUI no navegador e vira texto na caixa.
    refs.arquivo = el('input', { type: 'file', accept: '.srt,.vtt,.txt,text/plain,text/vtt', hidden: true, tabIndex: -1 });
    refs.arquivo.setAttribute('aria-label', 'Anexar legenda ou texto');
    refs.arquivo.addEventListener('change', anexarLegenda);
    refs.anexar = el('button', { className: 'sdria-compor__anexo', type: 'button', title: 'Anexar a legenda de um vídeo (.srt, .vtt ou .txt, qualquer idioma)' }, icone(ICONES.clipe));
    refs.anexar.setAttribute('aria-label', 'Anexar legenda de vídeo (.srt, .vtt ou .txt)');
    refs.anexar.addEventListener('click', () => refs.arquivo.click());
    refs.enviar = el('button', { className: 'sdria-compor__enviar', type: 'submit', title: 'Enviar' }, icone(ICONES.enviar));
    refs.enviar.setAttribute('aria-label', 'Enviar mensagem');
    refs.erro = el('p', { className: 'sdria-erro', role: 'alert' });
    refs.nota = el('p', { className: 'sdria-nota' });
    const compor = el('form', { className: 'sdria-compor' }, el('div', { className: 'sdria-compor__caixa' }, refs.texto, refs.arquivo, refs.anexar, refs.enviar));
    compor.noValidate = true;
    compor.addEventListener('submit', (e) => {
      e.preventDefault();
      enviar();
    });
    refs.texto.addEventListener('input', ajustarAltura);
    refs.texto.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        enviar();
      }
    });

    refs.palco = el('div', { className: 'sdria-palco' }, refs.saudacao, refs.msgs, el('div', { className: 'sdria-rodape' }, refs.erro, compor, refs.nota, refs.sugestoes));

    // gaveta (menu ☰)
    refs.fundo = el('div', { className: 'sdria-fundo', hidden: true });
    refs.fundo.addEventListener('click', () => alternarGaveta(false));
    refs.lista = el('ul', { className: 'sdria-conversas' });
    refs.vazioLista = el('p', { className: 'sdria-vazio-lista', textContent: 'As conversas aparecem aqui. Todas ficam salvas e toda a equipe pode abrir.' });
    refs.novoGaveta = el('button', { className: 'sdria-novochat', type: 'button' }, icone(ICONES.novo), el('span', { textContent: 'Novo chat' }));
    refs.novoGaveta.addEventListener('click', () => {
      novoChat();
      alternarGaveta(false);
    });
    refs.fechar = el('button', { className: 'sdria-btn-icone', type: 'button', title: 'Fechar o menu' }, icone(ICONES.fechar));
    refs.fechar.setAttribute('aria-label', 'Fechar o menu');
    refs.fechar.addEventListener('click', () => alternarGaveta(false));
    refs.saberBtn = el('button', { className: 'sdria-saber__titulo', type: 'button' });
    refs.saberBtn.setAttribute('aria-expanded', 'false');
    refs.saberBtn.addEventListener('click', () => {
      estado.saberAberto = !estado.saberAberto;
      desenharSaber();
    });
    refs.saber = el('ul', { className: 'sdria-saber', hidden: true });
    refs.gaveta = el('aside', { className: 'sdria-gaveta', hidden: true, role: 'dialog' }, el('div', { className: 'sdria-gaveta__topo' }, el('strong', { textContent: 'Conversas' }), refs.fechar), refs.novoGaveta, refs.vazioLista, refs.lista, el('div', { className: 'sdria-gaveta__divisor' }), refs.saberBtn, refs.saber);
    refs.gaveta.setAttribute('aria-label', 'Conversas e o que a IA aprendeu');
    refs.gaveta.setAttribute('aria-modal', 'true');
    refs.gaveta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') alternarGaveta(false);
    });

    refs.config = el('p', { className: 'adm-aviso sdria-config', hidden: true, textContent: 'A SDR IA ainda não está ativa: falta a chave do Claude (ANTHROPIC_API_KEY) no servidor.' });
    refs.chat = el('div', { className: 'sdria', 'data-modo': 'inicio' }, barra, refs.config, refs.palco, refs.fundo, refs.gaveta, modo.fundo, modo.painel);
    raiz.replaceChildren(refs.chat);
  }

  /** Lê o arquivo de legenda no navegador e junta ao que já está escrito. Nada é enviado até a pessoa apertar enviar. */
  async function anexarLegenda() {
    const arquivo = refs.arquivo.files?.[0];
    refs.arquivo.value = ''; // permite anexar o mesmo arquivo de novo
    if (!arquivo) return;
    refs.erro.textContent = '';
    if (arquivo.size > LIMITES_SDRIA.legendaArquivoBytes) return void (refs.erro.textContent = `Arquivo grande demais (até ${Math.round(LIMITES_SDRIA.legendaArquivoBytes / 1000)} KB). Cole só o trecho que importa.`);
    let conteudo;
    try {
      conteudo = await arquivo.text();
    } catch {
      return void (refs.erro.textContent = 'Não consegui ler esse arquivo. Use .srt, .vtt ou .txt.');
    }
    if (conteudo.includes('\u0000')) return void (refs.erro.textContent = 'Esse arquivo não é de texto. Use .srt, .vtt ou .txt.');
    const antes = refs.texto.value.trim();
    const junto = `${antes ? `${antes}\n\n` : ''}${conteudo.trim()}`;
    const cortou = junto.length > LIMITES_SDRIA.mensagem;
    refs.texto.value = junto.slice(0, LIMITES_SDRIA.mensagem);
    ajustarAltura();
    refs.texto.focus();
    avisar(cortou ? `Legenda anexada, mas era maior que o limite (${LIMITES_SDRIA.mensagem.toLocaleString('pt-BR')} letras): usei o começo.` : `Legenda anexada (${conteudo.trim().length.toLocaleString('pt-BR')} letras). Escreva o que quiser e envie.`, cortou ? 'erro' : 'ok');
  }

  function ajustarAltura() {
    refs.texto.style.height = 'auto';
    refs.texto.style.height = `${Math.min(refs.texto.scrollHeight, 200)}px`;
  }

  /* ───────── desenho ───────── */
  function bolha(m, { aprendidos = [], pendente = false } = {}) {
    const minha = m.papel === 'equipe';
    const eu = usuario();
    const deOutro = minha && eu && m.autor && m.autor !== eu.nome && m.autor !== eu.email;
    const corpo = el('div', { className: 'sdria-msg__corpo' }, ...(deOutro ? [el('span', { className: 'sdria-msg__quem', textContent: m.autor })] : []), el('p', { className: 'sdria-msg__texto', textContent: m.texto }));
    if (aprendidos.length) corpo.append(el('div', { className: 'sdria-aprendi' }, el('span', { textContent: 'Aprendi e guardei:' }), ...aprendidos.map((a) => el('span', { className: `sdria-chip sdria-chip--${a.tipo}`, textContent: `${TIPOS_CONHECIMENTO[a.tipo] ?? 'Nota'} · ${a.titulo}` }))));
    const li = el('div', { className: `sdria-msg ${minha ? 'sdria-msg--equipe' : 'sdria-msg--ia'}${pendente ? ' sdria-msg--pendente' : ''}` }, ...(minha ? [] : [el('span', { className: 'sdria-avatar' }, icone(ICONES.faisca))]), corpo);
    if (m.criadoEm) li.title = dataHora(m.criadoEm);
    return li;
  }

  function desenharMensagens({ rolar = true } = {}) {
    const vazio = !estado.mensagens.length && !estado.pendente;
    refs.chat.dataset.modo = vazio ? 'inicio' : 'conversa';
    refs.sugestoes.hidden = !vazio;
    const eu = primeiroNome(usuario()?.nome);
    refs.saudacao.textContent = `Oi${eu ? `, ${eu}` : ''}. Tudo pronto para treinar a SDR IA?`;
    refs.titulo.textContent = estado.conversa?.titulo ?? 'Novo chat';
    const noFim = refs.msgs.scrollHeight - refs.msgs.scrollTop - refs.msgs.clientHeight < 120;
    const itens = estado.mensagens.map((m) => bolha(m, { aprendidos: m.aprendidos ?? [] }));
    if (estado.pendente) itens.push(bolha({ papel: 'equipe', texto: estado.pendente }, { pendente: true }), el('div', { className: 'sdria-digitando', role: 'status' }, el('span', { className: 'sdria-avatar' }, icone(ICONES.faisca)), el('span', { textContent: 'Pensando… (com links pode levar até um minuto)' })));
    refs.msgs.replaceChildren(...itens);
    if (rolar || noFim) refs.msgs.scrollTop = refs.msgs.scrollHeight;
  }

  function desenharUso() {
    refs.nota.textContent = `Conversas públicas: toda a equipe vê e ensina. A IA guarda sozinha o que aprende. Para ensinar com um vídeo, cole a transcrição (no YouTube: “Mostrar transcrição”) ou anexe a legenda — em qualquer idioma; ela sempre responde em português.${estado.uso ? ` · Suas mensagens hoje: ${estado.uso.voce} de ${estado.uso.limiteVoce}` : ''}`;
    refs.enviar.disabled = estado.enviando;
    refs.texto.disabled = estado.enviando;
    refs.config.hidden = estado.configurado;
  }

  function desenharConversas() {
    refs.vazioLista.hidden = estado.conversas.length > 0;
    refs.lista.replaceChildren(
      ...estado.conversas.map((c) => {
        const ativa = estado.conversa?.id === c.id;
        const b = el('button', { className: `sdria-conversa${ativa ? ' sdria-conversa--ativa' : ''}`, type: 'button' }, el('span', { className: 'sdria-conversa__titulo', textContent: c.titulo }), el('span', { className: 'sdria-conversa__sub', textContent: `${c.autor} · ${dataHora(c.atualizadaEm)}` }));
        if (ativa) b.setAttribute('aria-current', 'true');
        b.addEventListener('click', () => abrirConversa(c.id));
        return el('li', {}, b);
      }),
    );
  }

  function itemSaber(c) {
    const texto = el('p', { className: 'sdria-item__texto', textContent: c.texto, hidden: true });
    const cab = el('button', { className: 'sdria-item__cab', type: 'button' }, el('span', { className: `sdria-chip sdria-chip--${c.tipo}`, textContent: TIPOS_CONHECIMENTO[c.tipo] ?? 'Nota' }), el('span', { className: 'sdria-item__titulo', textContent: c.titulo }));
    cab.setAttribute('aria-expanded', 'false');
    cab.addEventListener('click', () => {
      texto.hidden = !texto.hidden;
      cab.setAttribute('aria-expanded', String(!texto.hidden));
    });
    const li = el('li', { className: `sdria-item${c.ativo ? '' : ' sdria-item--off'}` }, cab, texto);
    const fonte = urlSegura(c.fonteUrl);
    const rodape = el('div', { className: 'sdria-item__rodape' }, el('span', { className: 'adm-pequeno', textContent: c.origem === 'ia' ? 'Aprendido pela IA' : 'Ensinado pela equipe' }));
    if (fonte) rodape.append(el('a', { href: fonte, target: '_blank', rel: 'noopener noreferrer', textContent: 'Abrir a fonte' }));
    if (estado.podeGerir) {
      const ativo = el('label', { className: 'sdria-item__ativo' }, el('input', { type: 'checkbox', checked: c.ativo }), el('span', { textContent: c.ativo ? 'Em uso' : 'Desligado' }));
      ativo.querySelector('input').addEventListener('change', (e) => alterar(c.id, { ativo: e.target.checked }, e.target));
      const editar = el('button', { className: 'sdria-link', type: 'button', textContent: 'Editar' });
      editar.addEventListener('click', () => li.replaceWith(formularioEdicao(c)));
      const apagar = el('button', { className: 'sdria-link sdria-link--perigo', type: 'button', textContent: 'Apagar' });
      apagar.addEventListener('click', () => comTrava(apagar, () => remover(c)));
      rodape.append(ativo, editar, apagar);
    }
    li.append(rodape);
    return li;
  }

  function desenharSaber() {
    const ativos = estado.conhecimento.filter((c) => c.ativo).length;
    refs.saberBtn.textContent = `O que a IA aprendeu (${estado.conhecimento.length}${estado.conhecimento.length !== ativos ? ` · ${ativos} em uso` : ''}) ${estado.saberAberto ? '▴' : '▾'}`;
    refs.saberBtn.setAttribute('aria-expanded', String(estado.saberAberto));
    refs.saber.hidden = !estado.saberAberto;
    refs.saber.replaceChildren(...(estado.conhecimento.length ? estado.conhecimento.map(itemSaber) : [el('li', { className: 'sdria-vazio-lista', textContent: 'Ainda nada. Converse com a IA: ela guarda sozinha o que aprender.' })]));
  }

  /** Edição de um item (só dono e acesso total). */
  function formularioEdicao(c) {
    const titulo = el('input', { type: 'text', name: 'titulo', maxLength: LIMITES_SDRIA.titulo, value: c.titulo });
    titulo.setAttribute('aria-label', 'Título');
    const texto = el('textarea', { name: 'texto', rows: 6, maxLength: LIMITES_SDRIA.texto });
    texto.value = c.texto;
    texto.setAttribute('aria-label', 'Conteúdo');
    const salvar = el('button', { className: 'adm-btn adm-btn--laranja adm-btn--mini', type: 'submit', textContent: 'Salvar' });
    const cancelar = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Cancelar' });
    const erro = el('p', { className: 'sdria-erro', role: 'alert' });
    cancelar.addEventListener('click', desenharSaber);
    const f = el('form', { className: 'sdria-formitem' }, titulo, texto, erro, el('div', { className: 'sdria-formitem__botoes' }, cancelar, salvar));
    f.noValidate = true;
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      erro.textContent = '';
      comTrava(salvar, async () => {
        try {
          const r = await chamar(`/admin/sdria/conhecimento/${encodeURIComponent(c.id)}`, { metodo: 'PATCH', corpo: { titulo: titulo.value, texto: texto.value } });
          estado.conhecimento = estado.conhecimento.map((x) => (x.id === c.id ? r.item : x));
          desenharSaber();
          avisar('Conhecimento atualizado.');
        } catch (err) {
          if (!aoSessaoExpirar(err)) erro.textContent = textoDoErro(err);
        }
      });
    });
    return el('li', { className: 'sdria-item sdria-item--edicao' }, f);
  }

  /* ───────── gaveta (menu ☰) ───────── */
  let focoAntes = null;
  function alternarGaveta(abrir) {
    estado.gaveta = abrir;
    refs.gaveta.hidden = !abrir;
    refs.fundo.hidden = !abrir;
    refs.menu.setAttribute('aria-expanded', String(abrir));
    refs.chat.classList.toggle('sdria--gaveta', abrir);
    if (abrir) {
      focoAntes = document.activeElement;
      carregar({ silencioso: true }); // traz as conversas que os colegas abriram desde a última vez
      refs.fechar.focus();
    } else {
      focoAntes?.focus?.();
    }
  }

  /* ───────── ações ───────── */
  async function carregar({ silencioso = false } = {}) {
    const minha = ++rodada;
    try {
      const r = await chamar('/admin/sdria');
      if (minha !== rodada) return;
      Object.assign(estado, { conversas: r.conversas, conhecimento: r.conhecimento, podeGerir: r.podeGerir, configurado: r.configurado, uso: r.uso });
      desenharUso();
      desenharConversas();
      desenharSaber();
      if (!silencioso) desenharMensagens();
    } catch (err) {
      if (minha === rodada && !silencioso) falha(err);
    }
  }

  function novoChat() {
    estado.conversa = null;
    estado.mensagens = [];
    estado.pendente = null;
    refs.erro.textContent = '';
    desenharMensagens();
    desenharConversas();
    refs.texto.focus();
  }

  async function abrirConversa(id) {
    alternarGaveta(false);
    try {
      const r = await chamar(`/admin/sdria/conversas/${encodeURIComponent(id)}`);
      estado.conversa = r.conversa;
      estado.mensagens = r.mensagens;
      refs.erro.textContent = '';
      desenharMensagens();
      desenharConversas();
    } catch (err) {
      falha(err);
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
    ajustarAltura();
    desenharUso();
    desenharMensagens();
    try {
      const r = await chamar('/admin/sdria/mensagens', { metodo: 'POST', corpo: { texto, conversaId: estado.conversa?.id ?? null }, tempoMs: 150_000 });
      estado.pendente = null;
      estado.conversa = r.conversa;
      const [deMim, daIa] = r.mensagens;
      estado.mensagens = [...estado.mensagens, deMim, { ...daIa, aprendidos: r.aprendidos }];
      estado.conversas = [r.conversa, ...estado.conversas.filter((c) => c.id !== r.conversa.id)];
      if (estado.uso) estado.uso = { ...estado.uso, hoje: estado.uso.hoje + 1, voce: estado.uso.voce + 1 };
      if (r.aprendidos.length) {
        const ids = new Set(r.aprendidos.map((a) => a.id));
        estado.conhecimento = [...r.aprendidos, ...estado.conhecimento.filter((c) => !ids.has(c.id))];
        desenharSaber();
      }
      desenharConversas();
    } catch (err) {
      estado.pendente = null;
      refs.texto.value = texto; // nada se perde: o texto volta para a caixa
      ajustarAltura();
      if (err instanceof ErroApi && ['SDRIA_LIMITE_DIARIO', 'SDRIA_LIMITE_PESSOA', 'IA_OCUPADA', 'IA_NAO_CONFIGURADA', 'IA_FALHOU'].includes(err.codigo)) refs.erro.textContent = err.message;
      else falha(err);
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
    desenharSaber();
  }

  async function remover(c) {
    if (!(await confirmar({ titulo: 'Apagar este conhecimento?', texto: `“${c.titulo}” deixa de existir e a IA não vai mais usar. A conversa em que ele apareceu continua salva.`, ok: 'Apagar', perigo: true }))) return;
    try {
      await chamar(`/admin/sdria/conhecimento/${encodeURIComponent(c.id)}`, { metodo: 'DELETE' });
      estado.conhecimento = estado.conhecimento.filter((x) => x.id !== c.id);
      desenharSaber();
      avisar('Apagado.');
    } catch (err) {
      falha(err);
    }
  }

  return {
    abrir() {
      montar();
      desenharMensagens({ rolar: false });
      carregar({ silencioso: false });
      modo.iniciar();
    },
    fechar() {
      rodada += 1; // resposta que chegar depois de sair da aba é ignorada
      modo.parar();
      if (montado && estado.gaveta) alternarGaveta(false);
    },
  };
}
