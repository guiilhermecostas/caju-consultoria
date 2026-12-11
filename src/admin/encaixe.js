// Encaixe: a equipe inclui uma reunião pelo painel, inclusive para HOJE (o formulário do site só aceita de amanhã em diante).
// O servidor decide tudo (relógio, janela de horários, horário já ocupado); aqui só se mostra o que ele devolve.
import { chamar } from '../lib/http.js';
import { el } from './dom.js';
import { avisar, comTrava, textoDoErro } from './ui.js';
import './encaixe.css';

const dois = (n) => String(n).padStart(2, '0');
const somarDias = (chave, n) => {
  const [a, m, d] = chave.split('-').map(Number);
  const t = new Date(Date.UTC(a, m - 1, d + n));
  return `${t.getUTCFullYear()}-${dois(t.getUTCMonth() + 1)}-${dois(t.getUTCDate())}`;
};
const bonito = (chave) => `${chave.slice(8)}/${chave.slice(5, 7)}`;
const ROTULO_ESTADO = { ocupado: 'ocupado', passou: 'já passou' };

/**
 * `hoje()` devolve 'AAAA-MM-DD' no relógio de São Paulo; `aoCriar(dia)` recarrega calendário e lista.
 * `aoSessaoExpirar(err)` devolve true quando o erro foi sessão vencida (o painel já voltou ao login).
 */
export function criarEncaixe({ hoje, aoCriar, aoSessaoExpirar }) {
  function abrir(diaInicial = null) {
    const hojeChave = hoje();
    const limite = somarDias(hojeChave, 30);
    let dia = diaInicial && diaInicial >= hojeChave && diaInicial <= limite ? diaInicial : hojeChave;
    let hora = '';
    let pedido = 0; // descarta resposta antiga se a pessoa trocou o dia no meio da consulta

    const d = el('dialog', { className: 'adm-dialogo adm-dialogo--largo adm-encaixe' });
    d.setAttribute('aria-labelledby', 'enc-titulo');

    const campo = (rotulo, entrada, ajuda) => el('label', { className: 'adm-campo' }, el('span', { textContent: rotulo }), entrada, ...(ajuda ? [el('small', { className: 'adm-form-nota', textContent: ajuda })] : []));
    const nome = el('input', { name: 'nome', type: 'text', maxLength: 120, required: true, autocomplete: 'off' });
    const empresa = el('input', { name: 'empresa', type: 'text', maxLength: 120, autocomplete: 'off' });
    const email = el('input', { name: 'email', type: 'email', maxLength: 254, required: true, autocomplete: 'off', autocapitalize: 'none', spellcheck: false, inputMode: 'email' });
    const whatsapp = el('input', { name: 'whatsapp', type: 'tel', maxLength: 20, required: true, autocomplete: 'off', inputMode: 'tel', placeholder: '(11) 98888-7777' });
    const data = el('input', { name: 'data', type: 'date', required: true, value: dia, min: hojeChave, max: limite });
    const observacao = el('textarea', { name: 'observacao', rows: 3, maxLength: 1000, placeholder: 'Opcional: do que se trata a conversa' });
    const grade = el('div', { className: 'adm-encaixe__horas', role: 'radiogroup' });
    grade.setAttribute('aria-label', 'Horário da reunião');
    const aviso = el('p', { className: 'adm-form-nota adm-encaixe__aviso', role: 'status' });
    const erro = el('p', { className: 'adm-erro', role: 'alert' });
    const enviar = el('button', { className: 'adm-btn adm-btn--laranja', type: 'submit', textContent: 'Encaixar reunião' });
    const fechar = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Fechar' });
    fechar.addEventListener('click', () => d.close());

    const form = el(
      'form',
      { className: 'adm-form-grade' },
      el('h2', { id: 'enc-titulo', textContent: 'Encaixar reunião' }),
      el('p', { className: 'adm-sub', textContent: 'Inclui uma reunião na agenda, inclusive para hoje. O cliente recebe o link da sala por e-mail e os lembretes pelo e-mail e WhatsApp.' }),
      campo('Nome do cliente', nome),
      campo('Empresa (opcional)', empresa),
      el('div', { className: 'crm-grade2' }, campo('E-mail', email), campo('WhatsApp', whatsapp)),
      campo('Dia', data),
      el('fieldset', { className: 'adm-filtros' }, el('legend', { textContent: 'Horário' }), grade, aviso),
      campo('Observação (opcional)', observacao),
      erro,
      el('div', { className: 'adm-dialogo__acoes' }, fechar, enviar),
    );
    form.noValidate = true;
    d.append(form);
    document.body.append(d);
    d.addEventListener('close', () => d.remove());

    function pintarHoras(r) {
      const livres = r.horarios.filter((h) => h.estado === 'livre').length;
      if (!r.horarios.some((h) => h.hora === hora && h.estado === 'livre')) hora = '';
      grade.replaceChildren(
        ...r.horarios.map((h) => {
          const b = el('button', { type: 'button', className: `adm-encaixe__hora adm-encaixe__hora--${h.estado}`, disabled: h.estado !== 'livre' });
          b.append(el('span', { textContent: h.hora }), ...(h.estado === 'livre' ? [] : [el('small', { textContent: ROTULO_ESTADO[h.estado] })]));
          b.setAttribute('role', 'radio');
          b.setAttribute('aria-checked', String(h.hora === hora));
          b.addEventListener('click', () => {
            hora = h.hora;
            erro.textContent = '';
            for (const x of grade.children) x.setAttribute('aria-checked', String(x === b));
          });
          return b;
        }),
      );
      aviso.textContent = livres
        ? r.data === r.hoje ? 'Hoje: só aparecem como livres os horários que ainda não começaram.' : ''
        : r.data === r.hoje ? 'Não há mais horário livre hoje. Escolha outro dia.' : 'Esse dia está sem horário livre.';
    }

    async function carregarHoras() {
      const meu = ++pedido;
      aviso.textContent = 'Carregando horários…';
      grade.replaceChildren();
      try {
        const r = await chamar(`/admin/encaixes/horarios?data=${encodeURIComponent(dia)}`);
        if (meu === pedido) pintarHoras(r);
      } catch (err) {
        if (meu !== pedido || aoSessaoExpirar(err)) return;
        aviso.textContent = textoDoErro(err);
      }
    }

    data.addEventListener('change', () => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(data.value)) return;
      dia = data.value;
      hora = '';
      carregarHoras();
    });

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      erro.textContent = '';
      if (!hora) return (erro.textContent = 'Escolha um horário livre.');
      comTrava(enviar, async () => {
        try {
          const corpo = { nome: nome.value, email: email.value, whatsapp: whatsapp.value, data: dia, hora };
          if (empresa.value.trim()) corpo.empresa = empresa.value;
          if (observacao.value.trim()) corpo.observacao = observacao.value;
          const r = await chamar('/admin/encaixes', { metodo: 'POST', corpo });
          d.close();
          avisar(r.emailEnviado ? `Reunião encaixada: ${bonito(dia)} às ${hora}. O cliente recebeu o link por e-mail.` : `Reunião encaixada: ${bonito(dia)} às ${hora}, mas o e-mail não saiu. Mande o link pelo WhatsApp (Copiar link na lista).`, r.emailEnviado ? 'ok' : 'erro');
          await aoCriar(dia);
        } catch (err) {
          if (aoSessaoExpirar(err)) return;
          erro.textContent = textoDoErro(err);
          if (err.codigo === 'HORARIO_INDISPONIVEL' || err.codigo === 'HORARIO_PASSOU') carregarHoras(); // o quadro de horários mudou: atualiza
        }
      });
    });

    d.showModal();
    nome.focus();
    carregarHoras();
  }

  return { abrir };
}

export const botaoEncaixe = (aoClicar, texto = 'Encaixar reunião') => {
  const b = el('button', { className: 'adm-btn adm-btn--laranja', type: 'button', textContent: texto });
  b.addEventListener('click', aoClicar);
  return b;
};
