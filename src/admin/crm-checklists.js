// Checklists dentro do cartão do cliente (antes e depois da venda). Cada marcação vai ao servidor na hora;
// a lista na tela sempre vem da resposta dele (nunca do que o navegador "acha" que ficou).
import { chamar } from '../lib/http.js';
import { el } from './dom.js';
import { comTrava, confirmar, dataHora, textoDoErro } from './ui.js';

const MODELOS = ['Antes da venda', 'Depois da venda'];
const MAX_LISTAS = 10;

export function painelChecklists({ leadId, checklists, ctx, contar }) {
  let listas = checklists.map((c) => ({ ...c }));
  const area = el('div', { className: 'crm-listas' });
  const erro = el('p', { className: 'adm-erro', role: 'alert' });

  const falhou = (err) => {
    if (!ctx.aoSessaoExpirar(err)) erro.textContent = textoDoErro(err);
  };
  const trocar = (nova) => {
    listas = listas.map((l) => (l.id === nova.id ? nova : l));
    pintar();
  };

  function pintar() {
    const total = listas.reduce((s, l) => s + l.itens.length, 0);
    const feitas = listas.reduce((s, l) => s + l.itens.filter((t) => t.feito).length, 0);
    contar(total ? `${feitas}/${total}` : '');
    area.replaceChildren(...(listas.length ? listas.map(bloco) : [el('p', { className: 'adm-vazio', textContent: 'Nenhuma checklist ainda. Crie uma para organizar o que falta fazer com este cliente.' })]));
    const lembrar = document.activeElement?.dataset?.foco;
    if (lembrar) area.querySelector(`[data-foco="${CSS.escape(lembrar)}"]`)?.focus();
  }

  function bloco(l) {
    const feitas = l.itens.filter((t) => t.feito).length;
    const pct = l.itens.length ? Math.round((feitas / l.itens.length) * 100) : 0;
    const titulo = el('h3', { className: 'crm-lista__titulo', textContent: l.titulo });
    const renomear = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Renomear' });
    const apagar = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini crm-perigo', type: 'button', textContent: 'Apagar lista' });
    renomear.addEventListener('click', () => {
      const campo = el('input', { type: 'text', value: l.titulo, maxLength: 60, 'aria-label': 'Novo título da checklist', autocomplete: 'off' });
      const f = el('form', { className: 'crm-linha-form', noValidate: true }, campo, el('button', { className: 'adm-btn adm-btn--mini', type: 'submit', textContent: 'Salvar' }));
      titulo.replaceWith(f);
      campo.focus();
      campo.select();
      f.addEventListener('submit', (e) => {
        e.preventDefault();
        comTrava(f.querySelector('button'), async () => {
          try {
            erro.textContent = '';
            const r = await chamar(`/admin/crm/checklists/${encodeURIComponent(l.id)}`, { metodo: 'PATCH', corpo: { titulo: campo.value } });
            trocar(r.checklist);
          } catch (err) {
            falhou(err);
          }
        });
      });
      campo.addEventListener('keydown', (e) => e.key === 'Escape' && pintar());
    });
    apagar.addEventListener('click', async () => {
      if (!(await confirmar({ titulo: `Apagar “${l.titulo}”?`, texto: 'As tarefas desta lista também serão apagadas.', ok: 'Apagar', perigo: true }))) return;
      try {
        await chamar(`/admin/crm/checklists/${encodeURIComponent(l.id)}`, { metodo: 'DELETE' });
        listas = listas.filter((x) => x.id !== l.id);
        pintar();
      } catch (err) {
        falhou(err);
      }
    });

    const barra = el('div', { className: 'crm-progresso', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct, 'aria-label': `${feitas} de ${l.itens.length} tarefas concluídas` }, el('span', {}));
    barra.firstChild.style.width = `${pct}%`;

    const novaTarefa = el('input', { type: 'text', maxLength: 200, placeholder: 'Nova tarefa…', 'aria-label': `Nova tarefa em ${l.titulo}`, autocomplete: 'off' });
    novaTarefa.dataset.foco = `nt-${l.id}`;
    const addBotao = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'submit', textContent: 'Adicionar' });
    const form = el('form', { className: 'crm-linha-form', noValidate: true }, novaTarefa, addBotao);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!novaTarefa.value.trim()) return;
      comTrava(addBotao, async () => {
        try {
          erro.textContent = '';
          const r = await chamar(`/admin/crm/checklists/${encodeURIComponent(l.id)}/tarefas`, { metodo: 'POST', corpo: { texto: novaTarefa.value } });
          trocar(r.checklist);
        } catch (err) {
          falhou(err);
        }
      });
    });

    return el(
      'section',
      { className: 'crm-lista' },
      el('div', { className: 'crm-lista__topo' }, titulo, el('span', { className: 'adm-pequeno', textContent: l.itens.length ? `${feitas}/${l.itens.length}` : 'vazia' }), renomear, apagar),
      barra,
      el('ul', { className: 'crm-tarefas' }, ...l.itens.map((t) => tarefa(l, t))),
      form,
    );
  }

  function tarefa(l, t) {
    const caixa = el('input', { type: 'checkbox', checked: t.feito });
    caixa.dataset.foco = `tf-${t.id}`;
    caixa.addEventListener('change', () => {
      caixa.disabled = true;
      chamar(`/admin/crm/tarefas/${encodeURIComponent(t.id)}`, { metodo: 'PATCH', corpo: { feito: caixa.checked } })
        .then((r) => trocar(r.checklist))
        .catch((err) => {
          caixa.checked = !caixa.checked;
          caixa.disabled = false;
          falhou(err);
        });
    });
    const remover = el('button', { className: 'crm-x', type: 'button', 'aria-label': `Apagar a tarefa “${t.texto}”`, textContent: '×' });
    remover.addEventListener('click', () =>
      comTrava(remover, async () => {
        try {
          const r = await chamar(`/admin/crm/tarefas/${encodeURIComponent(t.id)}`, { metodo: 'DELETE' });
          trocar(r.checklist);
        } catch (err) {
          falhou(err);
        }
      }),
    );
    return el(
      'li',
      { className: `crm-tarefa${t.feito ? ' feita' : ''}` },
      el('label', { className: 'crm-tarefa__rotulo' }, caixa, el('span', {}, el('span', { className: 'crm-tarefa__texto', textContent: t.texto }), ...(t.feito && t.feitoPor ? [el('small', { className: 'adm-pequeno', textContent: `${t.feitoPor}${t.feitoEm ? ` · ${dataHora(t.feitoEm)}` : ''}` })] : []))),
      remover,
    );
  }

  /* nova lista: título livre ou um dos modelos */
  const titulo = el('input', { type: 'text', maxLength: 60, placeholder: 'Título da nova checklist', 'aria-label': 'Título da nova checklist', autocomplete: 'off' });
  const criar = el('button', { className: 'adm-btn adm-btn--laranja adm-btn--mini', type: 'submit', textContent: 'Criar checklist' });
  async function criarLista(texto) {
    if (listas.length >= MAX_LISTAS) {
      erro.textContent = `Cada cliente aceita até ${MAX_LISTAS} checklists.`;
      return;
    }
    erro.textContent = '';
    try {
      const r = await chamar(`/admin/crm/leads/${encodeURIComponent(leadId)}/checklists`, { metodo: 'POST', corpo: { titulo: texto } });
      listas = [...listas, r.checklist];
      titulo.value = '';
      pintar();
    } catch (err) {
      falhou(err);
    }
  }
  const nova = el('form', { className: 'crm-linha-form', noValidate: true }, titulo, criar);
  nova.addEventListener('submit', (e) => {
    e.preventDefault();
    if (titulo.value.trim()) comTrava(criar, () => criarLista(titulo.value));
  });
  const modelos = el(
    'div',
    { className: 'crm-sugestoes' },
    el('span', { className: 'adm-pequeno', textContent: 'Modelos:' }),
    ...MODELOS.map((m) => {
      const b = el('button', { type: 'button', className: 'adm-etq adm-etq--cinza crm-etq-botao', textContent: `+ ${m}` });
      b.addEventListener('click', () => comTrava(b, () => criarLista(m)));
      return b;
    }),
  );

  pintar();
  return el('div', { className: 'crm-painel' }, area, erro, el('div', { className: 'crm-painel__novo' }, nova, modelos));
}
