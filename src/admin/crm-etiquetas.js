// Etiquetas do CRM: criar (qualquer pessoa da equipe com acesso ao CRM) e gerenciar (renomear/recolorir/apagar: só acesso total).
// O nome vem de pessoas da equipe: entra no DOM só por textContent.
import { CORES_ETIQUETA, ETIQUETAS_SUGERIDAS, LIMITES_ETIQUETAS } from '../../shared/crm.js';
import { chamar } from '../lib/http.js';
import { el } from './dom.js';
import { avisar, chipEtiqueta, comTrava, confirmar, textoDoErro } from './ui.js';

/** Escolha de cor: um grupo de botões de opção, cada um mostrando a própria cor. */
function seletorDeCor(nome, inicial = 'azul') {
  const grupo = el('div', { className: 'crm-cores', role: 'radiogroup', 'aria-label': 'Cor da etiqueta' });
  for (const cor of CORES_ETIQUETA) {
    const r = el('input', { type: 'radio', name: nome, value: cor, checked: cor === inicial, className: 'crm-cor__radio' });
    grupo.append(el('label', { className: 'crm-cor' }, r, el('span', { className: `adm-etq adm-etq--${cor}`, textContent: cor })));
  }
  return { grupo, valor: () => grupo.querySelector('input:checked')?.value ?? 'cinza' };
}

let seq = 0;

/** Formulário de nova etiqueta (nome + cor) com atalhos para as sugestões que ainda não existem. */
export function formNovaEtiqueta({ ctx, aoCriar }) {
  seq += 1;
  const nome = el('input', { type: 'text', maxLength: LIMITES_ETIQUETAS.nome, autocomplete: 'off', placeholder: 'Ex.: Entregue', 'aria-label': 'Nome da nova etiqueta' });
  const cor = seletorDeCor(`cor-nova-${seq}`);
  const erro = el('p', { className: 'adm-erro', role: 'alert' });
  const criar = el('button', { className: 'adm-btn adm-btn--laranja adm-btn--mini', type: 'submit', textContent: 'Criar etiqueta' });
  const sugestoes = el('div', { className: 'crm-sugestoes' });

  async function enviar(corpo) {
    erro.textContent = '';
    try {
      const r = await chamar('/admin/crm/etiquetas', { metodo: 'POST', corpo });
      ctx.aoEtiquetas([...ctx.etiquetas(), r.etiqueta]);
      nome.value = '';
      pintarSugestoes();
      aoCriar?.(r.etiqueta);
    } catch (err) {
      if (!ctx.aoSessaoExpirar(err)) erro.textContent = textoDoErro(err);
    }
  }

  function pintarSugestoes() {
    const existentes = new Set(ctx.etiquetas().map((e) => e.nome.toLowerCase()));
    const faltam = ETIQUETAS_SUGERIDAS.filter((s) => !existentes.has(s.nome.toLowerCase()));
    sugestoes.replaceChildren(
      ...(faltam.length ? [el('span', { className: 'adm-pequeno', textContent: 'Sugestões:' })] : []),
      ...faltam.map((s) => {
        const b = el('button', { type: 'button', className: `adm-etq adm-etq--${s.cor} crm-etq-botao`, textContent: `+ ${s.nome}` });
        b.addEventListener('click', () => comTrava(b, () => enviar({ nome: s.nome, cor: s.cor })));
        return b;
      }),
    );
  }

  const form = el('form', { className: 'crm-etq-form', noValidate: true }, el('div', { className: 'crm-etq-form__linha' }, nome, criar), cor.grupo, erro, sugestoes);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    comTrava(criar, () => enviar({ nome: nome.value, cor: cor.valor() }));
  });
  pintarSugestoes();
  return form;
}

/** Janela "Etiquetas": lista todas, cria novas e (acesso total) edita ou apaga. */
export function abrirGerenciador(ctx) {
  const d = el('dialog', { className: 'adm-dialogo adm-dialogo--largo' });
  d.setAttribute('aria-labelledby', 'etq-titulo');
  const lista = el('ul', { className: 'crm-etq-lista' });
  const fechar = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Fechar' });
  fechar.addEventListener('click', () => d.close());

  function pintar() {
    const todas = ctx.etiquetas();
    lista.replaceChildren(
      ...(todas.length ? todas.map(linha) : [el('li', { className: 'adm-vazio', textContent: 'Ainda não há etiquetas. Crie a primeira abaixo.' })]),
    );
  }

  function linha(e) {
    if (!ctx.gestor) return el('li', { className: 'crm-etq-linha' }, chipEtiqueta(e));
    const nome = el('input', { type: 'text', value: e.nome, maxLength: LIMITES_ETIQUETAS.nome, autocomplete: 'off', 'aria-label': `Nome da etiqueta ${e.nome}` });
    const cor = el('select', { className: 'adm-select', 'aria-label': `Cor da etiqueta ${e.nome}` }, ...CORES_ETIQUETA.map((c) => el('option', { value: c, textContent: c, selected: c === e.cor })));
    const salvar = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'submit', textContent: 'Salvar' });
    const apagar = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini crm-perigo', type: 'button', textContent: 'Apagar' });
    const erro = el('p', { className: 'adm-erro', role: 'alert' });
    const f = el('form', { className: 'crm-etq-edicao', noValidate: true }, nome, cor, salvar, apagar);
    f.addEventListener('submit', (ev) => {
      ev.preventDefault();
      comTrava(salvar, async () => {
        erro.textContent = '';
        try {
          const r = await chamar(`/admin/crm/etiquetas/${encodeURIComponent(e.id)}`, { metodo: 'PATCH', corpo: { nome: nome.value, cor: cor.value } });
          ctx.aoEtiquetas(ctx.etiquetas().map((x) => (x.id === e.id ? r.etiqueta : x)));
          avisar('Etiqueta salva.');
          pintar();
        } catch (err) {
          if (!ctx.aoSessaoExpirar(err)) erro.textContent = textoDoErro(err);
        }
      });
    });
    apagar.addEventListener('click', async () => {
      if (!(await confirmar({ titulo: `Apagar a etiqueta “${e.nome}”?`, texto: 'Ela sai de todos os clientes que a usam. Os clientes continuam no CRM.', ok: 'Apagar', perigo: true }))) return;
      try {
        await chamar(`/admin/crm/etiquetas/${encodeURIComponent(e.id)}`, { metodo: 'DELETE' });
        ctx.aoEtiquetas(ctx.etiquetas().filter((x) => x.id !== e.id));
        avisar('Etiqueta apagada.');
        pintar();
      } catch (err) {
        ctx.falha(err);
      }
    });
    return el('li', { className: 'crm-etq-linha' }, chipEtiqueta(e), f, erro);
  }

  d.append(
    el(
      'div',
      { className: 'adm-form-grade' },
      el('h2', { id: 'etq-titulo', textContent: 'Etiquetas' }),
      el('p', { className: 'adm-sub', textContent: `Crie as etiquetas do seu jeito (ex.: Entregue, Aguardando entrega) e aplique nos clientes. Até ${LIMITES_ETIQUETAS.total} etiquetas.${ctx.gestor ? '' : ' Renomear e apagar é só de quem tem acesso total.'}` }),
      lista,
      el('h3', { className: 'crm-sub', textContent: 'Nova etiqueta' }),
      formNovaEtiqueta({ ctx, aoCriar: pintar }),
      el('div', { className: 'adm-dialogo__acoes' }, fechar),
    ),
  );
  d.addEventListener('close', () => {
    d.remove();
    ctx.aoFechar?.(); // o quadro recarrega: nomes e cores mudam nos cartões
  });
  document.body.append(d);
  pintar();
  d.showModal();
}
