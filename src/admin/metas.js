// Metas: o gestor designa metas rastreáveis para a equipe (com nicho, região, alvo e prazo) e cada pessoa acompanha as suas.
// O servidor decide quem pode o quê (403/404); aqui só se mostram as ações da pessoa logada.
import { podeGerirEquipe, rotuloFuncao } from '../../shared/acesso.js';
import { IDS_TIPOS_META, LIMITES_META, TIPOS_META, unidadeDaMeta } from '../../shared/metas.js';
import { chamar } from '../lib/http.js';
import { $, el } from './dom.js';
import { abrirDetalheMeta, barraDaMeta, periodoDaMeta, seloDoStatus, textoAndamento } from './metas-ui.js';
import { avisar, comTrava, textoDoErro } from './ui.js';
import './metas.css';

const FUSO = 'America/Sao_Paulo';
const hojeSP = () => new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date());
const somarDias = (d, n) => {
  const [a, m, di] = d.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, di + n)).toISOString().slice(0, 10);
};
const ORDEM_STATUS = { ativa: 0, agendada: 1, vencida: 2, concluida: 3, cancelada: 4 };

export function criarMetas({ raiz, usuario, aoSessaoExpirar, aoMudou = () => {}, irPara = () => {} }) {
  const gestor = podeGerirEquipe(usuario);
  let montado = false;
  let metas = [];
  let pessoas = [];
  let filtro = '';
  let rodada = 0;
  let ctxDetalhe = null;

  const falha = (err) => {
    if (aoSessaoExpirar(err)) return;
    avisar(textoDoErro(err), 'erro');
  };

  function montar() {
    montado = true;
    ctxDetalhe = { usuario, aoSessaoExpirar, aoMudou: () => mudou(), aoEditar: gestor ? (m) => abrirFormulario(m) : null };
    const barra = el('div', { className: 'adm-metas__barra' });
    if (gestor) {
      const nova = el('button', { className: 'adm-btn adm-btn--laranja', type: 'button', textContent: 'Nova meta' });
      nova.addEventListener('click', () => abrirFormulario());
      const quem = el('select', { className: 'adm-select', name: 'filtro-pessoa', 'aria-label': 'Filtrar por pessoa' }, el('option', { value: '', textContent: 'Todas as pessoas' }));
      quem.addEventListener('change', () => {
        filtro = quem.value;
        desenhar();
      });
      barra.append(nova, quem);
    }
    raiz.append(
      el('p', { className: 'adm-sub', textContent: gestor ? 'Designe metas para a equipe. A pessoa recebe um e-mail e vê a meta em todas as áreas do painel até cumprir.' : 'Suas metas aparecem em todas as áreas do painel. Toque em uma para ver os detalhes.' }),
      barra,
      el('p', { className: 'adm-aviso', role: 'status' }),
      el('ul', { className: 'adm-lista adm-metas__lista' }),
    );
  }

  /** Depois de qualquer mudança: recarrega a lista e avisa a faixa do topo. */
  function mudou() {
    carregar();
    aoMudou();
  }

  async function carregar() {
    const minha = ++rodada;
    const aviso = $('.adm-aviso', raiz);
    try {
      const r = await chamar(gestor ? '/admin/metas' : '/admin/metas/minhas');
      if (minha !== rodada) return;
      metas = r.metas;
      pessoas = r.pessoas ?? [];
      aviso.textContent = '';
      if (gestor) {
        const sel = $('select[name=filtro-pessoa]', raiz);
        sel.replaceChildren(el('option', { value: '', textContent: 'Todas as pessoas' }), ...pessoas.map((p) => el('option', { value: p.email, textContent: p.nome })));
        sel.value = pessoas.some((p) => p.email === filtro) ? filtro : '';
        filtro = sel.value;
      }
      desenhar();
    } catch (err) {
      if (!aoSessaoExpirar(err)) $('.adm-aviso', raiz).textContent = textoDoErro(err);
    }
  }

  function cartao(m) {
    const abrir = el(
      'button',
      { className: 'adm-meta-cartao__abrir', type: 'button', 'data-rastro': 'Abrir meta' },
      el('span', { className: 'adm-meta-cartao__titulo', textContent: m.titulo }),
      el('span', { className: 'adm-meta-cartao__sub adm-pequeno', textContent: [gestor ? m.responsavel.nome : null, periodoDaMeta(m, hojeSP()), m.nicho, m.regiao].filter(Boolean).join(' · ') }),
    );
    abrir.addEventListener('click', () => abrirDetalheMeta(ctxDetalhe, m));
    return el('li', { className: `adm-item adm-meta-cartao adm-meta-cartao--${m.status}` }, el('div', { className: 'adm-meta-cartao__topo' }, abrir, seloDoStatus(m)), el('div', { className: 'adm-meta-cartao__andamento' }, barraDaMeta(m), el('strong', { textContent: textoAndamento(m) })));
  }

  function desenhar() {
    const lista = metas.filter((m) => !filtro || m.responsavel.email === filtro).sort((a, b) => (ORDEM_STATUS[a.status] ?? 9) - (ORDEM_STATUS[b.status] ?? 9) || a.prazo.localeCompare(b.prazo));
    $('.adm-metas__lista', raiz).replaceChildren(...lista.map(cartao));
    $('.adm-aviso', raiz).textContent = lista.length ? '' : gestor ? 'Nenhuma meta ainda. Toque em "Nova meta" para designar a primeira.' : 'Você não tem metas por enquanto.';
  }

  /** Nova meta (sem `meta`) ou edição (com `meta`). */
  function abrirFormulario(meta = null) {
    const editando = !!meta;
    const hoje = hojeSP();
    const d = el('dialog', { className: 'adm-dialogo adm-dialogo--largo' });
    d.setAttribute('aria-labelledby', 'meta-form-titulo');

    const titulo = el('input', { name: 'titulo', type: 'text', maxLength: LIMITES_META.titulo, required: true, autocomplete: 'off', placeholder: 'ex.: SDR - Faça primeiro contato com 10 novas empresas hoje', value: meta?.titulo ?? '' });
    const descricao = el('textarea', { className: 'adm-area', name: 'descricao', rows: 3, maxLength: LIMITES_META.descricao, placeholder: 'Detalhes para quem vai executar (opcional)' });
    descricao.value = meta?.descricao ?? '';
    const responsavel = el('select', { className: 'adm-select', name: 'responsavelEmail', required: true }, ...pessoas.map((p) => el('option', { value: p.email, textContent: `${p.nome} · ${rotuloFuncao(p.funcao)}`, selected: (meta?.responsavel.email ?? '') === p.email })));
    const tipo = el('select', { className: 'adm-select', name: 'tipo' }, ...TIPOS_META.map((t) => el('option', { value: t.id, textContent: t.rotulo, selected: (meta?.tipo ?? 'manual') === t.id })));
    const tipoAjuda = el('small', { className: 'adm-pequeno' });
    const alvo = el('input', { name: 'alvo', type: 'number', inputMode: 'numeric', min: 1, max: LIMITES_META.alvoMax, step: 1, required: true, value: meta?.alvo ?? 10 });
    const unidade = el('span', { className: 'adm-pequeno' });
    const nicho = el('input', { name: 'nicho', type: 'text', maxLength: LIMITES_META.nicho, autocomplete: 'off', placeholder: 'ex.: salão de beleza (opcional)', value: meta?.nicho ?? '' });
    const regiao = el('input', { name: 'regiao', type: 'text', maxLength: LIMITES_META.regiao, autocomplete: 'off', placeholder: 'ex.: Pinheiros, São Paulo (opcional)', value: meta?.regiao ?? '' });
    const inicio = el('input', { name: 'inicio', type: 'date', required: true, value: meta?.inicio ?? hoje });
    const prazo = el('input', { name: 'prazo', type: 'date', required: true, value: meta?.prazo ?? hoje });
    const atalhos = el('div', { className: 'adm-pilulas' }, ...[['Hoje', 0], ['Esta semana', 6], ['30 dias', 29]].map(([rotulo, dias]) => {
      const b = el('button', { className: 'adm-pilula', type: 'button', textContent: rotulo });
      b.addEventListener('click', () => {
        if (!inicio.value) inicio.value = hoje;
        prazo.value = somarDias(inicio.value, dias);
      });
      return b;
    }));
    const erro = el('p', { className: 'adm-erro', role: 'alert' });
    const salvar = el('button', { className: 'adm-btn adm-btn--laranja', type: 'submit', textContent: editando ? 'Salvar' : 'Designar meta' });
    const fechar = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Fechar' });
    fechar.addEventListener('click', () => d.close());

    const atualizaTipo = () => {
      const t = TIPOS_META.find((x) => x.id === tipo.value);
      tipoAjuda.textContent = t?.ajuda ?? '';
      unidade.textContent = unidadeDaMeta(tipo.value);
    };
    tipo.addEventListener('change', atualizaTipo);
    atualizaTipo();

    const campo = (rotulo, ...filhos) => el('label', { className: 'adm-campo' }, el('span', { textContent: rotulo }), ...filhos);
    const form = el(
      'form',
      { className: 'adm-form-grade' },
      el('h2', { id: 'meta-form-titulo', textContent: editando ? 'Editar meta' : 'Nova meta' }),
      campo('Título da meta', titulo),
      campo('Detalhes', descricao),
      campo('Quem vai cumprir', responsavel),
      campo('Como conta o andamento', tipo, tipoAjuda),
      el('div', { className: 'adm-metas__duplo' }, campo('Alvo', alvo, unidade), campo('Nicho', nicho)),
      campo('Região', regiao),
      el('div', { className: 'adm-metas__duplo' }, campo('Começa em', inicio), campo('Prazo final', prazo)),
      atalhos,
      ...(editando ? [] : [el('p', { className: 'adm-pequeno', textContent: 'A pessoa recebe um e-mail com todos os detalhes assim que você designar.' })]),
      erro,
      el('div', { className: 'adm-dialogo__acoes' }, fechar, salvar),
    );
    form.noValidate = true;
    d.append(form);
    document.body.append(d);
    d.addEventListener('close', () => d.remove());

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      erro.textContent = '';
      const n = Number(alvo.value);
      if (!Number.isInteger(n) || n < 1) return (erro.textContent = 'O alvo precisa ser um número inteiro, de 1 para cima.');
      if (!IDS_TIPOS_META.includes(tipo.value)) return (erro.textContent = 'Escolha como a meta conta.');
      comTrava(salvar, async () => {
        const corpo = { titulo: titulo.value, descricao: descricao.value, responsavelEmail: responsavel.value, tipo: tipo.value, alvo: n, nicho: nicho.value, regiao: regiao.value, inicio: inicio.value, prazo: prazo.value };
        try {
          if (editando) {
            await chamar(`/admin/metas/${encodeURIComponent(meta.id)}`, { metodo: 'PATCH', corpo });
            avisar('Meta atualizada.');
          } else {
            const r = await chamar('/admin/metas', { metodo: 'POST', corpo });
            avisar(r.emailEnviado ? `Meta designada. ${r.meta.responsavel.nome} foi avisado(a) por e-mail.` : 'Meta designada, mas o e-mail de aviso não saiu. Avise a pessoa por conta própria.', r.emailEnviado ? 'ok' : 'erro');
          }
          d.close();
          mudou();
        } catch (err) {
          if (!aoSessaoExpirar(err)) erro.textContent = textoDoErro(err);
        }
      });
    });
    d.showModal();
    titulo.focus();
  }

  return {
    abrir() {
      if (!montado) montar();
      carregar();
    },
    fechar() {
      rodada += 1; // resposta que chegar depois de sair da tela é descartada
    },
  };
}
