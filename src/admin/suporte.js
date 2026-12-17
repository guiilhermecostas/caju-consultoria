// Suporte: WhatsApp conectado ao sistema (lê o QR uma vez) para a equipe atender os clientes.
// O QR chega como grade de 0/1 e é desenhado num <canvas>; nome e texto das conversas vêm do WhatsApp (não confiável)
// e entram no DOM só por textContent. A tela consulta o servidor de poucos em poucos segundos, e só enquanto está aberta.
import { podeGerirEquipe } from '../../shared/acesso.js';
import { STATUS_LIGACAO, formatarDuracao, formatarTelefone, numeroParaLigar, rotuloResultado } from '../../shared/ligacao.js';
import { ErroApi, chamar } from '../lib/http.js';
import { $, el } from './dom.js';
import { avisar, chipEtiqueta, comTrava, confirmar, dataHora, diaMes, hora, textoDoErro } from './ui.js';
import { conteudoDoAudio, criarGravador, suportaGravacao } from './suporte-audio.js';
import './suporte.css';

const MOTIVOS = {
  'qr-expirado': 'O QR venceu antes de ser lido. Gere um novo.',
  substituida: 'Este WhatsApp foi aberto em outro lugar e a conexão aqui parou. Conecte de novo se quiser voltar.',
  deslogado: 'O celular encerrou a conexão (Aparelhos conectados → Desconectar). Conecte de novo para continuar.',
  'sessao-ilegivel': 'A conexão guardada não abre mais (o segredo do servidor mudou?). Conecte de novo com um novo QR.',
  erro: 'Não foi possível conectar agora. Tente de novo em instantes.',
};

export function formatarNumero(d) {
  const m = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(d ?? '');
  return m ? `+55 (${m[1]}) ${m[2]}-${m[3]}` : d ? `+${d}` : '';
}
/** Por que não dá para ligar nesta conversa (null = dá). */
export function motivoSemLigacao(c) {
  if (numeroParaLigar(c?.numero)) return null;
  if (!c?.numero) return 'O WhatsApp escondeu o telefone deste contato, então não dá para ligar por aqui. Peça o número na conversa.';
  return 'Só dá para ligar para telefones do Brasil (celular ou fixo com DDD).';
}
export const nomeDaConversa = (c) => c.nome || formatarNumero(c.numero) || 'Contato';

function desenharQr(canvas, { tamanho, linhas }) {
  if (!Number.isInteger(tamanho) || tamanho < 10 || tamanho > 200 || !Array.isArray(linhas) || linhas.length !== tamanho || !linhas.every((l) => typeof l === 'string' && /^[01]+$/.test(l) && l.length === tamanho)) return false;
  const margem = 4;
  const escala = Math.max(2, Math.floor(300 / (tamanho + margem * 2)));
  const lado = (tamanho + margem * 2) * escala;
  canvas.width = lado;
  canvas.height = lado;
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, lado, lado);
  g.fillStyle = '#000';
  linhas.forEach((linha, y) => {
    for (let x = 0; x < tamanho; x++) if (linha[x] === '1') g.fillRect((x + margem) * escala, (y + margem) * escala, escala, escala);
  });
  return true;
}

export function criarSuporte({ raiz, usuario, aoSessaoExpirar, ligacao }) {
  const gestor = podeGerirEquipe(usuario);
  let montado = false;
  let aberto = false;
  let timer = null;
  let rodada = 0;
  let estado = { estado: 'desconectado', motivo: null, qr: null };
  let conversas = [];
  let selecionada = null;
  let ultimaVista = ''; // assinatura da conversa aberta: só redesenha quando muda
  let conversaAberta = null; // dados da conversa que está na tela (para o botão "Ligar")
  let busca = ''; // o que está escrito na lupa (filtra a lista pelo nome ou pelo número)
  let gravador = null; // gravador de áudio da caixa de resposta (null se o navegador não grava)
  const bolhasDeAudio = new Map(); // 'conversa|mensagem' → bolha já montada: o player não é refeito (senão a reprodução corta a cada atualização)
  let ligacoesAtivas = null; // null = ainda não sabemos; false = o servidor ainda não tem a Twilio configurada
  const q = (s) => $(s, raiz);

  const falha = (err) => {
    if (aoSessaoExpirar(err)) return true;
    avisar(textoDoErro(err), 'erro');
    return false;
  };

  /* ───────── montagem ───────── */
  function montar() {
    const conectar = el('button', { className: 'adm-btn adm-btn--laranja', type: 'button', textContent: 'Conectar WhatsApp' });
    conectar.dataset.supConectar = '';
    conectar.addEventListener('click', () =>
      comTrava(conectar, async () => {
        try {
          estado = await chamar('/admin/suporte/conectar', { metodo: 'POST' });
          desenharConexao();
          agendar(600);
        } catch (err) {
          falha(err);
        }
      }),
    );
    const canvas = el('canvas', { className: 'adm-sup__qr' });
    canvas.dataset.supQr = '';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'QR code para conectar o WhatsApp');

    raiz.append(
      el(
        'section',
        { className: 'adm-cartao adm-sup__conexao' },
        el('h2', { className: 'adm-sup__titulo', textContent: 'WhatsApp não conectado' }),
        el('p', { className: 'adm-sub adm-sup__texto' }),
        canvas,
        el(
          'ol',
          { className: 'adm-passos adm-sup__passos' },
          el('li', { textContent: 'No celular, abra o WhatsApp.' }),
          el('li', { textContent: 'Toque em Configurações (ou nos três pontinhos) → Aparelhos conectados → Conectar um aparelho.' }),
          el('li', { textContent: 'Aponte a câmera para este QR. Ele muda sozinho a cada poucos segundos.' }),
        ),
        el('div', { className: 'adm-linha' }, conectar),
        el(
          'details',
          { className: 'adm-sup__aviso' },
          el('summary', { textContent: 'Importante antes de conectar' }),
          el('p', { textContent: 'Esta conexão usa o mesmo caminho do WhatsApp Web, que não é o canal oficial para empresas. A Meta pode bloquear um número que mande muitas mensagens para quem não conversou antes.' }),
          el('ul', { className: 'adm-sup__riscos' },
            el('li', { textContent: 'Use um número dedicado ao atendimento, não o pessoal.' }),
            el('li', { textContent: 'Fale com quem pediu contato ou já conversou com você; evite disparo em massa.' }),
            el('li', { textContent: 'O sistema limita as mensagens por minuto e as abordagens por dia para proteger o número.' }),
            (() => {
              const li = el('li', { textContent: 'As conversas ficam guardadas por 90 dias, com o texto cifrado, e depois são apagadas. Ao desconectar, são apagadas na hora.' });
              li.dataset.supRetencao = 'lista';
              return li;
            })(),
          ),
        ),
      ),
      el(
        'section',
        { className: 'adm-sup__chat', hidden: true },
        el(
          'div',
          { className: 'adm-sup__cab' },
          el('span', { className: 'adm-chip adm-chip--ok adm-sup__numero' }),
          el('span', { className: 'adm-pequeno adm-sup__guarda' }),
          ...(gestor ? [(() => {
            const b = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Desconectar' });
            b.dataset.supDesconectar = '';
            b.addEventListener('click', desconectar);
            return b;
          })()] : []),
        ),
        el(
          'div',
          { className: 'adm-sup__painel' },
          el('aside', { className: 'adm-sup__lista', 'aria-label': 'Conversas' }, barraDeBusca(), el('ul', { className: 'adm-sup__ul' }), el('p', { className: 'adm-vazio adm-sup__vazia', textContent: 'Nenhuma conversa ainda. Quando alguém escrever (ou você abordar pelo SDR), aparece aqui.' }), el('div', { className: 'adm-vazio adm-sup__sem-resultado', hidden: true })),
          el(
            'div',
            { className: 'adm-sup__conversa', hidden: true },
            el('div', { className: 'adm-sup__topo' }, (() => {
              const v = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini adm-sup__voltar', type: 'button', textContent: '‹ Conversas' });
              v.addEventListener('click', () => selecionar(null));
              return v;
            })(), el('div', { className: 'adm-sup__quem' }, el('strong'), el('span', { className: 'adm-pequeno' })), (() => {
              const l = el('button', { className: 'adm-btn adm-btn--laranja adm-btn--mini adm-sup__ligar', type: 'button', textContent: 'Ligar', 'data-rastro': 'Ligar' });
              l.dataset.supLigar = '';
              l.addEventListener('click', ligarAgora);
              return l;
            })(), el('div', { className: 'adm-sup__etqs', 'aria-label': 'Etiquetas do cliente' }), (() => {
              const b = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Assumir conversa', title: 'Para o atendimento automático e deixa a conversa com você', 'data-rastro': 'Assumir conversa' });
              b.addEventListener('click', assumirConversa);
              return el('div', { className: 'adm-sup__auto', hidden: true, role: 'status' }, el('span', { className: 'adm-sup__auto-texto' }), b);
            })(), el('details', { className: 'adm-sup__ligs', hidden: true }, el('summary'), el('ul', { className: 'adm-sup__ligs-lista' }))),
            el('div', { className: 'adm-sup__msgs', tabIndex: 0, role: 'log', 'aria-live': 'polite', 'aria-label': 'Mensagens' }),
            (() => {
              const area = el('textarea', { className: 'adm-area adm-sup__texto-envio', rows: 2, maxLength: 4000, placeholder: 'Escreva a resposta…', 'aria-label': 'Mensagem' });
              const enviar = el('button', { className: 'adm-btn adm-btn--laranja', type: 'submit', textContent: 'Enviar' });
              let formulario = null;
              if (suportaGravacao()) {
                gravador = criarGravador({
                  aoEnviar: async ({ audio, ondas }) => {
                    if (!selecionada) throw new Error('Abra uma conversa para enviar o áudio.');
                    try {
                      await chamar(`/admin/suporte/conversas/${encodeURIComponent(selecionada)}/audios`, { metodo: 'POST', corpo: { audio, ...(ondas ? { ondas } : {}) }, tempoMs: 60_000 });
                    } catch (err) {
                      if (aoSessaoExpirar(err)) throw new Error('Sua sessão venceu. Entre de novo.');
                      throw new Error(textoDoErro(err));
                    }
                    ultimaVista = '';
                    await carregarConversa(true);
                  },
                  aoMudar: (ativo) => formulario && (formulario.dataset.gravando = ativo ? 'sim' : ''), // o gravador chama isto já na criação, antes de o formulário existir
                  aviso: (t) => avisar(t, 'erro'),
                });
              }
              const acoes = el('div', { className: 'adm-sup__acoes' }, ...(gravador ? [gravador.botao] : []), enviar);
              const f = el('form', { className: 'adm-sup__envio' }, area, acoes, ...(gravador ? [gravador.painel] : []));
              formulario = f;
              f.noValidate = true;
              f.addEventListener('submit', (e) => {
                e.preventDefault();
                enviarMensagem(area, enviar);
              });
              area.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !e.shiftKey && matchMedia('(pointer: fine)').matches) {
                  e.preventDefault();
                  f.requestSubmit();
                }
              });
              return f;
            })(),
          ),
        ),
      ),
    );
    montado = true;
  }

  /* ───────── conexão ───────── */
  function desenharConexao() {
    const conectado = estado.estado === 'conectado';
    q('.adm-sup__conexao').hidden = conectado;
    q('.adm-sup__chat').hidden = !conectado;
    if (conectado) {
      q('.adm-sup__numero').textContent = `Conectado${estado.numero ? `: ${formatarNumero(estado.numero)}` : ''}${estado.nome ? ` · ${estado.nome}` : ''}`;
      if (estado.retencaoDias) q('.adm-sup__guarda').textContent = `Conversas guardadas por ${estado.retencaoDias} dias`;
      return;
    }
    if (estado.retencaoDias) q('[data-sup-retencao]').textContent = `As conversas ficam guardadas por ${estado.retencaoDias} dias, com o texto cifrado, e depois são apagadas. Ao desconectar, são apagadas na hora.`;
    const titulos = { desconectado: 'WhatsApp não conectado', 'aguardando-qr': 'Leia o QR code', conectando: 'Conectando…' };
    q('.adm-sup__titulo').textContent = titulos[estado.estado] ?? 'WhatsApp';
    const texto = q('.adm-sup__texto');
    const canvas = q('[data-sup-qr]');
    const botao = q('[data-sup-conectar]');
    const qrOk = estado.estado === 'aguardando-qr' && estado.qr && desenharQr(canvas, estado.qr);
    canvas.hidden = !qrOk;
    q('.adm-sup__passos').hidden = !qrOk;
    botao.hidden = !(estado.estado === 'desconectado' && gestor);
    botao.textContent = estado.motivo === 'qr-expirado' ? 'Gerar novo QR' : 'Conectar WhatsApp';
    if (estado.estado === 'desconectado') {
      texto.textContent = MOTIVOS[estado.motivo] ?? (gestor ? 'Conecte o número de atendimento para a equipe responder os clientes por aqui.' : 'O WhatsApp ainda não está conectado. Peça a quem tem acesso total para conectar.');
    } else if (estado.estado === 'conectando') texto.textContent = 'Abrindo a conexão com o WhatsApp…';
    else texto.textContent = 'Escaneie com o celular do número de atendimento.';
  }

  async function desconectar() {
    if (!(await confirmar({ titulo: 'Desconectar o WhatsApp?', texto: 'O aparelho sai da lista do celular e as conversas guardadas aqui (inclusive as do banco de dados) são apagadas. Para voltar, será preciso ler um novo QR.', ok: 'Desconectar', perigo: true }))) return;
    try {
      estado = await chamar('/admin/suporte/desconectar', { metodo: 'POST' });
      conversas = [];
      selecionar(null);
      desenharConexao();
      avisar('WhatsApp desconectado.');
    } catch (err) {
      falha(err);
    }
  }

  /* ───────── conversas ───────── */
  const chaveEtiquetas = (c) => (c.etiquetas ?? []).map((e) => `${e.id}${e.nome}${e.cor}`).join(',');

  /** Até 2 etiquetas do cliente sob o nome (as outras viram "+n"; a lista completa aparece ao abrir a conversa). */
  function etiquetasDaLista(c) {
    const todas = c.etiquetas ?? [];
    if (!todas.length) return [];
    const resto = todas.length - 2;
    return [el('span', { className: 'adm-sup__etqs adm-sup__etqs--lista' }, ...todas.slice(0, 2).map(chipEtiqueta), ...(resto > 0 ? [el('span', { className: 'adm-etq adm-etq--cinza', textContent: `+${resto}`, title: todas.slice(2).map((e) => e.nome).join(', ') })] : []))];
  }

  /** Lupa + botão "+" no topo da lista. O campo fica fora da lista redesenhada, então o que a pessoa digita nunca se perde nas atualizações. */
  function barraDeBusca() {
    const campo = el('input', { className: 'adm-input adm-sup__busca-campo', type: 'search', placeholder: 'Buscar por nome ou número', autocomplete: 'off', maxLength: 60, 'aria-label': 'Buscar conversa por nome ou número', enterKeyHint: 'search' });
    campo.addEventListener('input', () => {
      busca = campo.value;
      desenharLista();
    });
    campo.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && campo.value) {
        campo.value = '';
        busca = '';
        desenharLista();
      }
    });
    const lupa = el('span', { className: 'adm-sup__lupa', 'aria-hidden': 'true' });
    lupa.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>'; // SVG fixo
    const mais = el('button', { className: 'adm-btn adm-btn--laranja adm-sup__mais', type: 'button', title: 'Nova conversa: abrir pelo número', 'aria-label': 'Nova conversa', textContent: '+', 'data-rastro': 'Nova conversa' });
    mais.addEventListener('click', () => abrirNovaConversa());
    return el('div', { className: 'adm-sup__buscar' }, el('div', { className: 'adm-sup__busca' }, lupa, campo), mais);
  }

  const semAcento = (t) => String(t ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  /** Conversas que combinam com a lupa: pelo nome (sem ligar para acento/maiúscula) ou por qualquer pedaço do número (com ou sem máscara). */
  function conversasDaBusca() {
    const texto = semAcento(busca).trim();
    if (!texto) return conversas;
    const digitos = busca.replace(/\D/g, '');
    return conversas.filter((c) => semAcento(c.nome).includes(texto) || semAcento(nomeDaConversa(c)).includes(texto) || (digitos.length >= 3 && (c.numero ?? '').includes(digitos)));
  }

  /** "+": pergunta o número com DDD, abre a conversa e o servidor manda o "Opa". Se a conversa já existe, só abre ela. */
  function abrirNovaConversa(numeroInicial = '') {
    const campo = el('input', { className: 'adm-input', name: 'numero', type: 'tel', inputMode: 'tel', autocomplete: 'off', placeholder: '(11) 91234-5678', maxLength: 30, required: true, value: numeroInicial });
    const erro = el('p', { className: 'adm-erro', role: 'alert' });
    const cancelar = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Cancelar' });
    const abrir = el('button', { className: 'adm-btn adm-btn--laranja', type: 'submit', textContent: 'Abrir conversa' });
    const form = el('form', { noValidate: true }, el('h2', { id: 'sup-nova-titulo', textContent: 'Nova conversa' }), el('p', { className: 'adm-sub', textContent: 'Digite o número do WhatsApp com DDD. Vamos abrir a conversa e mandar um "Opa" para começar o contato.' }), el('label', { className: 'adm-campo' }, el('span', { textContent: 'Número com DDD' }), campo), erro, el('div', { className: 'adm-dialogo__acoes' }, cancelar, abrir));
    const d = el('dialog', { className: 'adm-dialogo' }, form);
    d.setAttribute('aria-labelledby', 'sup-nova-titulo');
    cancelar.addEventListener('click', () => d.close());
    d.addEventListener('close', () => d.remove());
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      erro.textContent = '';
      if (!numeroParaLigar(campo.value)) {
        erro.textContent = 'Digite um número brasileiro com DDD, por exemplo (11) 91234-5678.';
        return campo.focus();
      }
      comTrava(abrir, async () => {
        try {
          const r = await chamar('/admin/suporte/conversas', { metodo: 'POST', corpo: { numero: campo.value }, tempoMs: 40_000 });
          d.close();
          avisar(r.enviada ? 'Conversa aberta e "Opa" enviado.' : 'Já existia uma conversa com este número: abri ela para você.');
          busca = '';
          const caixa = q('.adm-sup__busca-campo');
          if (caixa) caixa.value = '';
          conversas = (await chamar('/admin/suporte/conversas')).conversas;
          selecionar(r.id);
        } catch (err) {
          if (aoSessaoExpirar(err)) return d.close();
          erro.textContent = textoDoErro(err);
        }
      });
    });
    document.body.append(d);
    d.showModal();
    campo.focus();
  }

  function desenharLista() {
    const ul = q('.adm-sup__ul');
    const visiveis = conversasDaBusca();
    q('.adm-sup__vazia').hidden = conversas.length > 0;
    const semResultado = q('.adm-sup__sem-resultado');
    semResultado.hidden = !(conversas.length && !visiveis.length);
    if (!semResultado.hidden) {
      const digitos = busca.replace(/\D/g, '');
      const dd = numeroParaLigar(digitos);
      semResultado.replaceChildren(el('p', { textContent: `Nenhuma conversa com "${busca.trim().slice(0, 40)}".` }));
      if (dd) {
        const b = el('button', { className: 'adm-btn adm-btn--laranja adm-btn--mini', type: 'button', textContent: `Abrir conversa com ${formatarTelefone(dd.digitos)}` });
        b.addEventListener('click', () => abrirNovaConversa(digitos));
        semResultado.append(b);
      }
    }
    ul.replaceChildren(
      ...visiveis.map((c) => {
        const b = el(
          'button',
          { className: 'adm-sup__item', type: 'button', 'data-rastro': 'Abrir conversa' },
          el('span', { className: 'adm-sup__avatar', textContent: (nomeDaConversa(c).replace(/^\+/, '')[0] ?? '?').toUpperCase() }),
          el('span', { className: 'adm-sup__resumo' }, el('strong', { textContent: nomeDaConversa(c) }), el('span', { className: 'adm-pequeno', textContent: c.ultima ? `${c.ultima.deMim ? 'Você: ' : ''}${c.ultima.texto}` : '' }), ...etiquetasDaLista(c)),
          ...(c.naoLidas ? [el('span', { className: 'adm-sup__badge', textContent: String(c.naoLidas), 'aria-label': `${c.naoLidas} não lidas` })] : []),
        );
        if (c.id === selecionada) b.setAttribute('aria-current', 'true');
        b.addEventListener('click', () => selecionar(c.id));
        return el('li', {}, b);
      }),
    );
  }

  function selecionar(id) {
    selecionada = id;
    ultimaVista = '';
    gravador?.cancelar(); // trocar de conversa descarta a gravação que estava na tela
    bolhasDeAudio.clear();
    const painel = q('.adm-sup__painel');
    painel.dataset.aberta = id ? 'sim' : 'nao';
    q('.adm-sup__conversa').hidden = !id;
    conversaAberta = null;
    q('.adm-sup__ligs').hidden = true;
    desenharLista();
    if (id) {
      carregarConversa(true);
      carregarLigacoes();
    }
  }

  /* ───────── ligações ───────── */
  function ligarAgora() {
    const c = conversaAberta;
    if (!c) return;
    const semLigacao = motivoSemLigacao(c);
    if (semLigacao) {
      avisar(semLigacao, 'erro');
      return;
    }
    if (ligacoesAtivas === false) {
      avisar('As ligações ainda não foram ativadas neste sistema. Falta cadastrar a conta da Twilio no servidor.', 'erro');
      return;
    }
    ligacao.ligar({ conversa: c.id, nome: nomeDaConversa(c), telefone: c.numero, aoFim: carregarLigacoes });
  }

  async function assumirConversa() {
    const id = selecionada;
    if (!id) return;
    if (!(await confirmar({ titulo: 'Assumir esta conversa?', texto: 'O atendimento automático para de escrever para este cliente. Daqui em diante é com você.', ok: 'Assumir' }))) return;
    try {
      await chamar(`/admin/suporte/conversas/${encodeURIComponent(id)}/assumir`, { metodo: 'POST' });
      avisar('Conversa assumida: o atendimento automático parou.');
    } catch (err) {
      if (err instanceof ErroApi && err.status === 404) avisar('Esta conversa já não estava em atendimento automático.');
      else if (!falha(err)) return;
    }
    ultimaVista = '';
    carregarConversa();
  }

  function desenharLigacoes(lista) {
    const caixa = q('.adm-sup__ligs');
    caixa.hidden = lista.length === 0;
    $('summary', caixa).textContent = `Ligações (${lista.length})`;
    $('.adm-sup__ligs-lista', caixa).replaceChildren(
      ...lista.map((l) => {
        const partes = [dataHora(l.criadaEm), STATUS_LIGACAO[l.status] ?? l.status, ...(l.duracaoSeg ? [formatarDuracao(l.duracaoSeg)] : []), ...(l.resultado ? [rotuloResultado(l.resultado)] : []), l.por];
        return el('li', {}, el('span', { textContent: partes.join(' · ') }), ...(l.nota ? [el('span', { className: 'adm-pequeno', textContent: l.nota })] : []));
      }),
    );
  }

  async function carregarLigacoes() {
    const id = selecionada;
    if (!id) return;
    try {
      const r = await chamar(`/admin/suporte/ligacoes?conversa=${encodeURIComponent(id)}`);
      ligacoesAtivas = r.configurado;
      if (id === selecionada) desenharLigacoes(r.ligacoes);
    } catch (err) {
      aoSessaoExpirar(err); // outro erro: a lista só não aparece; ligar continua funcionando
    }
  }

  async function carregarConversa(rolarFim = false) {
    const id = selecionada;
    if (!id) return;
    try {
      const c = await chamar(`/admin/suporte/conversas/${encodeURIComponent(id)}`);
      if (id !== selecionada) return;
      conversaAberta = c;
      const assinatura = `${c.mensagens.length}:${c.mensagens.at(-1)?.id ?? ''}:${c.nome ?? ''}:${c.numero ?? ''}:${chaveEtiquetas(c)}:${c.prospeccao?.estado ?? ''}:${c.mensagens.filter((m) => m.audio?.ok).length}`;
      const caixa = q('.adm-sup__msgs');
      if (assinatura !== ultimaVista) {
        const noFim = rolarFim || caixa.scrollHeight - caixa.scrollTop - caixa.clientHeight < 80;
        ultimaVista = assinatura;
        q('.adm-sup__quem strong').textContent = nomeDaConversa(c);
        const semLigacao = motivoSemLigacao(c);
        q('.adm-sup__quem span').textContent = formatarNumero(c.numero) || 'Telefone oculto pelo WhatsApp';
        const botaoLigar = q('[data-sup-ligar]'); // fica clicável: sem telefone, o clique explica o motivo (um botão mudo parecia quebrado)
        botaoLigar.setAttribute('aria-disabled', semLigacao ? 'true' : 'false');
        botaoLigar.title = semLigacao ?? 'Ligar para este cliente pelo painel';
        q('.adm-sup__topo .adm-sup__etqs').replaceChildren(...(c.etiquetas ?? []).map(chipEtiqueta)); // vêm do CRM (cliente com este WhatsApp)
        const auto = q('.adm-sup__auto');
        auto.hidden = !c.prospeccao;
        if (c.prospeccao) $('.adm-sup__auto-texto', auto).textContent = `Atendimento automático · ${c.prospeccao.rotulo}`;
        let dia = '';
        caixa.replaceChildren(
          ...c.mensagens.flatMap((m) => {
            const d = diaMes(m.em);
            const partes = [];
            if (d !== dia) {
              dia = d;
              partes.push(el('p', { className: 'adm-sup__dia', textContent: d }));
            }
            partes.push(bolha(id, m));
            return partes;
          }),
        );
        if (noFim) caixa.scrollTop = caixa.scrollHeight;
      }
      if (c.naoLidas) {
        chamar(`/admin/suporte/conversas/${encodeURIComponent(id)}/ler`, { metodo: 'POST' }).catch(() => {});
        const item = conversas.find((x) => x.id === id);
        if (item) item.naoLidas = 0;
        desenharLista();
      }
    } catch (err) {
      if (err instanceof ErroApi && err.status === 404) selecionar(null);
      else if (!aoSessaoExpirar(err)) return;
    }
  }

  /** Bolha de uma mensagem. As de áudio ficam guardadas: refazer o player no meio da reprodução cortaria o som. */
  function bolha(idConversa, m) {
    const chave = m.audio?.ok ? `${idConversa}|${m.id}` : null;
    if (chave && bolhasDeAudio.has(chave)) return bolhasDeAudio.get(chave);
    const url = `/api/admin/suporte/conversas/${encodeURIComponent(idConversa)}/mensagens/${encodeURIComponent(m.id)}/audio`;
    const corpo = m.audio ? conteudoDoAudio(m, url) : el('p', { textContent: m.texto });
    const b = el('div', { className: `adm-sup__msg${m.deMim ? ' adm-sup__msg--minha' : ''}${m.audio ? ' adm-sup__msg--audio' : ''}` }, corpo, el('time', { textContent: m.auto ? `Mensagem automática · ${hora(m.em)}` : hora(m.em) }));
    if (chave) bolhasDeAudio.set(chave, b);
    return b;
  }

  async function enviarMensagem(area, botao) {
    const texto = area.value.trim();
    if (!texto || !selecionada) return;
    await comTrava(botao, async () => {
      try {
        await chamar(`/admin/suporte/conversas/${encodeURIComponent(selecionada)}/mensagens`, { metodo: 'POST', corpo: { texto }, tempoMs: 30_000 });
        area.value = '';
        ultimaVista = '';
        await carregarConversa(true);
      } catch (err) {
        falha(err);
      }
    });
    area.focus();
  }

  /* ───────── consulta periódica (só com a tela aberta) ───────── */
  function agendar(ms) {
    clearTimeout(timer);
    if (aberto) timer = setTimeout(tique, ms);
  }

  async function tique() {
    const minha = ++rodada;
    if (!document.hidden) {
      try {
        estado = await chamar('/admin/suporte/estado');
        if (minha !== rodada || !aberto) return;
        desenharConexao();
        if (estado.estado === 'conectado') {
          const r = await chamar('/admin/suporte/conversas');
          if (minha !== rodada || !aberto) return;
          conversas = r.conversas;
          desenharLista();
          await carregarConversa();
        }
      } catch (err) {
        if (aoSessaoExpirar(err)) return;
      }
    }
    agendar(estado.estado === 'conectado' ? 3000 : 2000);
  }

  return {
    abrir({ chat } = {}) {
      if (!montado) montar();
      aberto = true;
      if (chat) selecionada = /^\d{5,20}-[sl]$/.test(chat) ? chat : null;
      if (selecionada) {
        q('.adm-sup__painel').dataset.aberta = 'sim';
        q('.adm-sup__conversa').hidden = false;
      }
      clearTimeout(timer);
      tique();
      if (selecionada) carregarLigacoes();
    },
    fechar() {
      aberto = false;
      gravador?.cancelar();
      clearTimeout(timer);
      rodada += 1; // resposta que chegar depois de sair da tela é descartada
    },
  };
}
