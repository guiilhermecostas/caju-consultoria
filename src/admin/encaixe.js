// Encaixe: a equipe inclui uma reunião pelo painel, inclusive para HOJE (o formulário do site só aceita de amanhã em diante).
// O servidor decide tudo (relógio, janela de horários, horário já ocupado); aqui só se mostra o que ele devolve.
import { ENCAIXE } from '../../shared/opcoes.js';
import { chamar } from '../lib/http.js';
import { el } from './dom.js';
import { avisar, comTrava, formatarZap, textoDoErro } from './ui.js';
import './encaixe.css';

const dois = (n) => String(n).padStart(2, '0');
const somarDias = (chave, n) => {
  const [a, m, d] = chave.split('-').map(Number);
  const t = new Date(Date.UTC(a, m - 1, d + n));
  return `${t.getUTCFullYear()}-${dois(t.getUTCMonth() + 1)}-${dois(t.getUTCDate())}`;
};
const bonito = (chave) => `${chave.slice(8)}/${chave.slice(5, 7)}`;
const ROTULO_ESTADO = { ocupado: 'ocupado', passou: 'já passou', atual: 'horário atual' };
const fQuando = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/**
 * `hoje()` devolve 'AAAA-MM-DD' no relógio de São Paulo; `aoCriar(dia)` recarrega calendário e lista.
 * `aoSessaoExpirar(err)` devolve true quando o erro foi sessão vencida (o painel já voltou ao login).
 *
 * `abrir(dia, { cliente, aoCriar })`: com `cliente` (um cliente do CRM: { id, nome, whatsapp, telefone, email }) a janela vira "Agendar reunião com <cliente>":
 * já vem com nome, empresa e WhatsApp do cadastro (e o e-mail, se o cadastro tiver) e usa as rotas do CRM
 * (quem só tem acesso ao CRM também consegue), que ainda anotam no histórico e levam o cliente para "Reunião agendada".
 * O servidor continua decidindo tudo (relógio, horário livre, dados do cliente).
 *
 * `abrir(null, { remarcar: reuniao })`: a mesma janela, só para TROCAR O DIA E O HORÁRIO de uma reunião já marcada (sem os dados do cliente).
 * Usa as rotas `/admin/agendamentos/:id/remarcar`; o horário atual aparece marcado e os outros horários dela contam como livres.
 */
export function criarEncaixe({ hoje, aoCriar: aoCriarPadrao, aoSessaoExpirar }) {
  function abrir(diaInicial = null, { cliente = null, remarcar = null, aoCriar = aoCriarPadrao } = {}) {
    const rotaHorarios = remarcar ? `/admin/agendamentos/${encodeURIComponent(remarcar.id)}/remarcar/horarios` : cliente ? '/admin/crm/reuniao/horarios' : '/admin/encaixes/horarios';
    const rotaCriar = remarcar ? `/admin/agendamentos/${encodeURIComponent(remarcar.id)}/remarcar` : cliente ? `/admin/crm/leads/${encodeURIComponent(cliente.id)}/reuniao` : '/admin/encaixes';
    const hojeChave = hoje();
    const limite = somarDias(hojeChave, ENCAIXE.diasAFrente); // o servidor confere de novo
    const diaAtual = remarcar ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(remarcar.inicio)) : null;
    let dia = diaInicial && diaInicial >= hojeChave && diaInicial <= limite ? diaInicial : diaAtual && diaAtual >= hojeChave && diaAtual <= limite ? diaAtual : hojeChave;
    let hora = '';
    let reunioesDoDia = [];
    let pedido = 0; // descarta resposta antiga se a pessoa trocou o dia no meio da consulta

    const d = el('dialog', { className: 'adm-dialogo adm-dialogo--largo adm-encaixe' });
    d.setAttribute('aria-labelledby', 'enc-titulo');

    const campo = (rotulo, entrada, ajuda) => el('label', { className: 'adm-campo' }, el('span', { textContent: rotulo }), entrada, ...(ajuda ? [el('small', { className: 'adm-form-nota', textContent: ajuda })] : []));
    const nome = el('input', { name: 'nome', type: 'text', maxLength: 120, required: true, autocomplete: 'off', value: cliente?.nome ?? '' });
    const empresa = el('input', { name: 'empresa', type: 'text', maxLength: 120, autocomplete: 'off', value: cliente?.nome ?? '' });
    const email = el('input', { name: 'email', type: 'email', maxLength: 254, required: true, autocomplete: 'off', autocapitalize: 'none', spellcheck: false, inputMode: 'email', value: cliente?.email ?? '' });
    const whatsapp = el('input', { name: 'whatsapp', type: 'tel', maxLength: 20, required: true, autocomplete: 'off', inputMode: 'tel', placeholder: '(11) 98888-7777', value: cliente ? formatarZap(cliente.whatsapp || cliente.telefone || '') : '' });
    const data = el('input', { name: 'data', type: 'date', required: true, value: dia, min: hojeChave, max: limite });
    const observacao = el('textarea', { name: 'observacao', rows: 3, maxLength: 1000, placeholder: 'Opcional: do que se trata a conversa' });
    const exata = el('input', { name: 'hora-exata', type: 'time', step: 60, autocomplete: 'off' });
    const grade = el('div', { className: 'adm-encaixe__horas', role: 'radiogroup' });
    grade.setAttribute('aria-label', 'Horário da reunião');
    const aviso = el('p', { className: 'adm-form-nota adm-encaixe__aviso', role: 'status' });
    const erro = el('p', { className: 'adm-erro', role: 'alert' });
    const enviar = el('button', { className: 'adm-btn adm-btn--laranja', type: 'submit', textContent: remarcar ? 'Remarcar reunião' : cliente ? 'Agendar reunião' : 'Encaixar reunião' });
    const fechar = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Fechar' });
    fechar.addEventListener('click', () => d.close());

    const horarioBloco = el('fieldset', { className: 'adm-filtros' }, el('legend', { textContent: 'Horário (qualquer hora do dia, até de madrugada)' }), grade, campo('Ou digite o horário exato', exata, 'Vale qualquer minuto, de 00:00 a 23:59. Cada reunião dura 30 minutos e não pode encostar em outra.'), aviso);
    const titulo = remarcar ? 'Remarcar reunião' : cliente ? 'Agendar reunião com o cliente' : 'Encaixar reunião';
    const subtitulo = remarcar
      ? `${remarcar.nome} (${remarcar.empresa}) está marcada para ${fQuando.format(new Date(remarcar.inicio))}. Escolha o novo dia e horário: o link da sala continua o mesmo, os lembretes recomeçam e o cliente recebe o novo horário por e-mail.`
      : cliente
        ? 'Dados preenchidos pelo cadastro do CRM: confira (e informe o e-mail, se faltar) para o cliente receber o link da sala e os lembretes. Ao agendar, o cliente vai para "Reunião agendada" e a reunião fica no histórico. Os lembretes saem pelo e-mail e WhatsApp.'
        : 'Inclui uma reunião na agenda, inclusive para hoje. O cliente recebe o link da sala por e-mail e os lembretes pelo e-mail e WhatsApp.';
    const form = el(
      'form',
      { className: 'adm-form-grade' },
      el('h2', { id: 'enc-titulo', textContent: titulo }),
      el('p', { className: 'adm-sub', textContent: subtitulo }),
      ...(remarcar
        ? [campo('Novo dia', data), horarioBloco]
        : [
            campo('Nome do cliente', nome, cliente ? 'É o nome que o cliente vê ao entrar na sala ("Bem-vindo(a), …"). Troque pelo da pessoa, se precisar.' : undefined),
            campo('Empresa (opcional)', empresa),
            el('div', { className: 'crm-grade2' }, campo('E-mail', email), campo('WhatsApp', whatsapp)),
            campo('Dia', data),
            horarioBloco,
            campo('Observação (opcional)', observacao),
          ]),
      erro,
      el('div', { className: 'adm-dialogo__acoes' }, fechar, enviar),
    );
    form.noValidate = true;
    d.append(form);
    document.body.append(d);
    d.addEventListener('close', () => d.remove());

    function pintarHoras(r) {
      const livres = r.horarios.filter((h) => h.estado === 'livre').length;
      const naGrade = r.horarios.find((h) => h.hora === hora);
      if (naGrade && naGrade.estado !== 'livre') hora = ''; // horário de minuto quebrado (fora da grade) fica: quem decide é o servidor
      if (!hora) exata.value = '';
      reunioesDoDia = r.reunioes ?? [];
      grade.replaceChildren(
        ...r.horarios.map((h) => {
          const b = el('button', { type: 'button', className: `adm-encaixe__hora adm-encaixe__hora--${h.estado}`, disabled: h.estado !== 'livre' });
          b.append(el('span', { textContent: h.hora }), ...(h.estado === 'livre' ? [] : [el('small', { textContent: ROTULO_ESTADO[h.estado] })]));
          b.setAttribute('role', 'radio');
          b.setAttribute('aria-checked', String(h.hora === hora));
          b.addEventListener('click', () => {
            hora = h.hora;
            exata.value = h.hora;
            erro.textContent = '';
            for (const x of grade.children) x.setAttribute('aria-checked', String(x === b));
          });
          return b;
        }),
      );
      const partes = [];
      if (r.data === r.hoje) partes.push(livres ? 'Hoje: só aparecem como livres os horários que ainda não começaram.' : 'Não há mais horário livre hoje na grade. Escolha outro dia ou digite um horário exato mais tarde.');
      else if (!livres) partes.push('Esse dia está sem horário livre na grade.');
      if (reunioesDoDia.length) partes.push(`Reuniões já marcadas neste dia: ${reunioesDoDia.join(', ')}.`);
      aviso.textContent = partes.join(' ');
    }

    async function carregarHoras() {
      const meu = ++pedido;
      aviso.textContent = 'Carregando horários…';
      grade.replaceChildren();
      try {
        const r = await chamar(`${rotaHorarios}?data=${encodeURIComponent(dia)}`);
        if (meu === pedido) pintarHoras(r);
      } catch (err) {
        if (meu !== pedido || aoSessaoExpirar(err)) return;
        aviso.textContent = textoDoErro(err);
      }
    }

    exata.addEventListener('input', () => {
      erro.textContent = '';
      hora = /^([01]\d|2[0-3]):[0-5]\d$/.test(exata.value) ? exata.value : '';
      for (const x of grade.children) x.setAttribute('aria-checked', String(x.firstChild?.textContent === hora));
    });

    data.addEventListener('change', () => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(data.value)) return;
      dia = data.value;
      hora = '';
      exata.value = '';
      carregarHoras();
    });

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      erro.textContent = '';
      if (!hora) return (erro.textContent = 'Escolha um horário livre na grade ou digite o horário exato.');
      comTrava(enviar, async () => {
        try {
          const corpo = { nome: nome.value, email: email.value, whatsapp: whatsapp.value, data: dia, hora };
          if (empresa.value.trim()) corpo.empresa = empresa.value;
          if (observacao.value.trim()) corpo.observacao = observacao.value;
          const r = await chamar(rotaCriar, { metodo: 'POST', corpo: remarcar ? { data: dia, hora } : corpo });
          d.close();
          const feita = remarcar ? 'Reunião remarcada' : cliente ? 'Reunião agendada' : 'Reunião encaixada';
          if (remarcar && r.semEmail) avisar(`${feita} para ${bonito(dia)} às ${hora}. Esse cliente não tem e-mail: avise o novo horário pelo WhatsApp (o link da sala é o mesmo).`, 'erro');
          else if (remarcar) avisar(r.emailEnviado ? `${feita} para ${bonito(dia)} às ${hora}. O cliente recebeu o novo horário por e-mail.` : `${feita} para ${bonito(dia)} às ${hora}, mas o e-mail não saiu. Avise o cliente pelo WhatsApp (o link da sala é o mesmo).`, r.emailEnviado ? 'ok' : 'erro');
          else avisar(r.emailEnviado ? `${feita}: ${bonito(dia)} às ${hora}. O cliente recebeu o link por e-mail.` : `${feita}: ${bonito(dia)} às ${hora}, mas o e-mail não saiu. Mande o link pelo WhatsApp (Reuniões → Copiar link).`, r.emailEnviado ? 'ok' : 'erro');
          await aoCriar(dia);
        } catch (err) {
          if (aoSessaoExpirar(err)) return;
          erro.textContent = textoDoErro(err);
          if (err.codigo === 'HORARIO_INDISPONIVEL' || err.codigo === 'HORARIO_PASSOU') carregarHoras();
          if (remarcar && (err.codigo === 'REUNIAO_JA_COMECOU' || err.codigo === 'REUNIAO_CANCELADA')) setTimeout(() => d.close(), 2500); // o quadro de horários mudou: atualiza
        }
      });
    });

    d.showModal();
    (remarcar ? data : cliente && !cliente.email ? email : nome).focus(); // do cliente, só falta o e-mail (quando o cadastro ainda não tem)
    carregarHoras();
  }

  return { abrir };
}

export const botaoEncaixe = (aoClicar, texto = 'Encaixar reunião') => {
  const b = el('button', { className: 'adm-btn adm-btn--laranja', type: 'button', textContent: texto });
  b.addEventListener('click', aoClicar);
  return b;
};
