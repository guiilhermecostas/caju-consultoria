// Equipe: convidar pessoas por e-mail e escolher o que cada uma enxerga (acesso total ou só algumas áreas).
// O servidor é quem decide e recusa (403); aqui só se mostram as opções que a pessoa logada pode usar.
import { FUNCOES, SECOES, rotuloFuncao } from '../../shared/acesso.js';
import { AVISO_MONITORAMENTO } from '../../shared/atividade.js';
import { chamar } from '../lib/http.js';
import { $, el } from './dom.js';
import { avisar, comTrava, confirmar, dataHora, textoDoErro } from './ui.js';
import './equipe.css';

const ROTULO_PAPEL = { dono: 'Administrador principal', admin: 'Acesso total', membro: 'Acesso filtrado' };

export function criarEquipe({ raiz, usuario, aoSessaoExpirar }) {
  let montado = false;
  let pessoas = [];

  const falha = (err) => {
    if (aoSessaoExpirar(err)) return;
    avisar(textoDoErro(err), 'erro');
  };

  function montar() {
    raiz.append(
      el('p', { className: 'adm-sub', textContent: 'Convide pessoas pelo e-mail. Elas entram com um código enviado a esse e-mail (sem senha) e só veem as áreas que você liberar.' }),
      el('div', { className: 'adm-equipe__barra' }, (() => {
        const b = el('button', { className: 'adm-btn adm-btn--laranja', type: 'button', textContent: 'Convidar pessoa' });
        b.addEventListener('click', () => abrirFormulario());
        return b;
      })()),
      el('p', { className: 'adm-aviso', role: 'status' }),
      el('ul', { className: 'adm-lista adm-equipe__lista' }),
    );
    montado = true;
  }

  async function carregar() {
    const aviso = $('.adm-aviso', raiz);
    try {
      pessoas = (await chamar('/admin/equipe')).pessoas;
      aviso.textContent = '';
      desenhar();
    } catch (err) {
      if (!aoSessaoExpirar(err)) aviso.textContent = textoDoErro(err);
    }
  }

  /** O que a pessoa logada pode fazer com cada linha (espelha as regras do servidor). */
  const podeEditar = (p) => p.papel !== 'dono' && p.email !== usuario.email && (usuario.papel === 'dono' || p.papel !== 'admin');

  function desenhar() {
    const lista = $('.adm-equipe__lista', raiz);
    lista.replaceChildren(
      ...pessoas.map((p) => {
        const areas = p.papel === 'membro' ? SECOES.filter((s) => p.permissoes.includes(s.id)).map((s) => el('span', { className: 'adm-chip', textContent: s.rotulo })) : [el('span', { className: 'adm-chip adm-chip--ok', textContent: 'Todas as áreas' })];
        const editar = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Editar' });
        editar.addEventListener('click', () => abrirFormulario(p));
        return el(
          'li',
          { className: `adm-item adm-pessoa${p.ativo ? '' : ' adm-pessoa--inativa'}` },
          el(
            'div',
            { className: 'adm-pessoa__topo' },
            el('div', { className: 'adm-pessoa__id' }, el('strong', { textContent: p.nome }), el('span', { className: 'adm-pequeno', textContent: p.email })),
            ...(podeEditar(p) ? [editar] : []),
          ),
          el(
            'div',
            { className: 'adm-linha' },
            el('span', { className: `adm-chip ${p.papel === 'membro' ? '' : 'adm-chip--marca'}`, textContent: ROTULO_PAPEL[p.papel] }),
            el('span', { className: 'adm-chip', textContent: rotuloFuncao(p.funcao) }),
            ...(p.ativo ? [] : [el('span', { className: 'adm-chip adm-chip--perigo', textContent: 'Desativada' })]),
            ...(p.email === usuario.email ? [el('span', { className: 'adm-chip', textContent: 'Você' })] : []),
          ),
          el('div', { className: 'adm-linha' }, ...areas),
          ...(p.fixo ? [] : [el('p', { className: 'adm-pequeno', textContent: p.ultimoAcesso ? `Último acesso: ${dataHora(p.ultimoAcesso)}` : 'Ainda não entrou' })]),
        );
      }),
    );
  }

  /** Convite (sem `pessoa`) ou edição (com `pessoa`). */
  function abrirFormulario(pessoa = null) {
    const editando = !!pessoa;
    const d = el('dialog', { className: 'adm-dialogo adm-dialogo--largo' });
    d.setAttribute('aria-labelledby', 'eq-titulo');
    const total = pessoa?.papel === 'admin';
    const podeDarTotal = usuario.papel === 'dono';

    const nome = el('input', { name: 'nome', type: 'text', maxLength: 80, required: true, autocomplete: 'off', value: pessoa?.nome ?? '' });
    const email = el('input', { name: 'email', type: 'email', maxLength: 254, required: true, autocomplete: 'off', autocapitalize: 'none', spellcheck: false, value: pessoa?.email ?? '', readOnly: editando });
    const funcao = el('select', { className: 'adm-select', name: 'funcao' }, ...FUNCOES.map((f) => el('option', { value: f.id, textContent: f.rotulo, selected: (pessoa?.funcao ?? 'sdr') === f.id })));

    const radio = (valor, rotulo, ajuda, desabilitado = false) => {
      const i = el('input', { type: 'radio', name: 'papel', value: valor, checked: (total ? 'admin' : 'membro') === valor, disabled: desabilitado });
      return el('label', { className: `adm-opcao${desabilitado ? ' adm-opcao--off' : ''}` }, i, el('span', {}, el('strong', { textContent: rotulo }), el('small', { textContent: desabilitado ? 'Só o administrador principal dá acesso total.' : ajuda })));
    };
    const papeis = el('div', { className: 'adm-opcoes' }, radio('membro', 'Acesso filtrado', 'Só as áreas que você marcar'), radio('admin', 'Acesso total', 'Vê tudo e gerencia a equipe', !podeDarTotal && !total));
    const caixas = SECOES.map((s) => {
      const c = el('input', { type: 'checkbox', name: 'permissoes', value: s.id, checked: pessoa ? pessoa.permissoes.includes(s.id) : false });
      return el('label', { className: 'adm-opcao adm-opcao--curta' }, c, el('span', {}, el('strong', { textContent: s.rotulo }), el('small', { textContent: s.ajuda })));
    });
    const areas = el('fieldset', { className: 'adm-filtros adm-equipe__areas' }, el('legend', { textContent: 'Áreas liberadas' }), el('div', { className: 'adm-opcoes' }, ...caixas));
    const ativo = el('input', { type: 'checkbox', name: 'ativo', checked: pessoa?.ativo ?? true });
    const erro = el('p', { className: 'adm-erro', role: 'alert' });
    const salvar = el('button', { className: 'adm-btn adm-btn--laranja', type: 'submit', textContent: editando ? 'Salvar' : 'Enviar convite' });
    const fechar = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Fechar' });
    fechar.addEventListener('click', () => d.close());

    const extras = [];
    if (editando) {
      const reenviar = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Reenviar convite' });
      reenviar.addEventListener('click', () =>
        comTrava(reenviar, async () => {
          try {
            const r = await chamar(`/admin/equipe/${encodeURIComponent(pessoa.id)}/convite`, { metodo: 'POST' });
            avisar(r.emailEnviado ? 'Convite reenviado.' : 'Não foi possível enviar o e-mail agora. Tente de novo.', r.emailEnviado ? 'ok' : 'erro');
          } catch (err) {
            falha(err);
          }
        }),
      );
      const remover = el('button', { className: 'adm-btn adm-btn--perigo adm-btn--fantasma', type: 'button', textContent: 'Remover da equipe' });
      remover.addEventListener('click', async () => {
        if (!(await confirmar({ titulo: `Remover ${pessoa.nome}?`, texto: 'A pessoa perde o acesso na hora e sai de todos os aparelhos. Os cartões que ela atendeu continuam no CRM.', ok: 'Remover', perigo: true }))) return;
        try {
          await chamar(`/admin/equipe/${encodeURIComponent(pessoa.id)}`, { metodo: 'DELETE' });
          d.close();
          avisar('Pessoa removida.');
          carregar();
        } catch (err) {
          falha(err);
        }
      });
      extras.push(el('label', { className: 'adm-check' }, ativo, el('span', { textContent: 'Acesso ativo (desmarque para bloquear sem apagar)' })), el('div', { className: 'adm-linha' }, reenviar, remover));
    }

    const form = el(
      'form',
      { className: 'adm-form-grade' },
      el('h2', { id: 'eq-titulo', textContent: editando ? `Editar ${pessoa.nome}` : 'Convidar pessoa' }),
      el('label', { className: 'adm-campo' }, el('span', { textContent: 'Nome' }), nome),
      el('label', { className: 'adm-campo' }, el('span', { textContent: 'E-mail' }), email),
      el('label', { className: 'adm-campo' }, el('span', { textContent: 'Função na equipe (aparece nas etiquetas de SDR e Closer do CRM)' }), funcao),
      el('fieldset', { className: 'adm-filtros' }, el('legend', { textContent: 'Tipo de acesso' }), papeis),
      areas,
      ...extras,
      el('p', { className: 'adm-form-nota', textContent: `Transparência: ${AVISO_MONITORAMENTO} O relatório de atividade só o administrador principal vê; os indicadores de desempenho (aba KPI), quem tem acesso total.` }),
      erro,
      el('div', { className: 'adm-dialogo__acoes' }, fechar, salvar),
    );
    form.noValidate = true;
    const mostrarAreas = () => (areas.hidden = form.elements.papel.value === 'admin');
    form.addEventListener('change', mostrarAreas);
    d.append(form);
    document.body.append(d);
    d.addEventListener('close', () => d.remove());
    mostrarAreas();

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      erro.textContent = '';
      comTrava(salvar, async () => {
        const papel = form.elements.papel.value;
        const corpo = { nome: nome.value, funcao: funcao.value, papel, permissoes: papel === 'admin' ? [] : [...form.querySelectorAll('input[name=permissoes]:checked')].map((c) => c.value) };
        try {
          if (editando) {
            await chamar(`/admin/equipe/${encodeURIComponent(pessoa.id)}`, { metodo: 'PATCH', corpo: { ...corpo, ativo: ativo.checked } });
            avisar('Alterações salvas.');
          } else {
            const r = await chamar('/admin/equipe', { metodo: 'POST', corpo: { ...corpo, email: email.value } });
            avisar(r.emailEnviado ? `Convite enviado para ${r.membro.email}.` : 'Pessoa adicionada, mas o e-mail do convite não saiu. Use "Reenviar convite" depois.', r.emailEnviado ? 'ok' : 'erro');
          }
          d.close();
          carregar();
        } catch (err) {
          if (!aoSessaoExpirar(err)) erro.textContent = textoDoErro(err);
        }
      });
    });
    d.showModal();
    nome.focus();
  }

  return {
    abrir() {
      if (!montado) montar();
      carregar();
    },
  };
}
