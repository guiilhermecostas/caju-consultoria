// Formulário passo a passo: 6 perguntas + agenda própria + contato. Valida em cada passo e de novo no servidor.
import { EQUIPES, FATURAMENTOS } from '../../shared/opcoes.js';
import { chamar } from '../lib/http.js';

const reduz = matchMedia('(prefers-reduced-motion: reduce)').matches;
const FUSO_UTC = { timeZone: 'UTC' }; // as datas da API são 'AAAA-MM-DD' puras: formatar em UTC evita virar o dia
const rotuloDia = (data, opcoes) => new Intl.DateTimeFormat('pt-BR', { ...FUSO_UTC, ...opcoes }).format(new Date(`${data}T12:00:00Z`));
const diaCompleto = (data) => rotuloDia(data, { weekday: 'long', day: 'numeric', month: 'long' });

// em qual passo cada campo da API aparece (para voltar ao passo certo quando o servidor recusa algo)
const PASSO_DO_CAMPO = { nome: 'nome', empresa: 'empresa', instagram: 'instagram', equipe: 'equipe', faturamento: 'faturamento', dor: 'dor', data: 'agenda', hora: 'agenda', email: 'contato', whatsapp: 'contato' };

export function iniciarAgendamento(form, { whatsapp = null } = {}) {
  const $ = (s, r = form) => r.querySelector(s);
  const campo = (n) => form.elements[n];
  const passos = [...form.querySelectorAll('[data-passo]')];
  const nomes = passos.map((p) => p.dataset.passo);
  const ultimo = passos.length - 1;
  const txtPasso = $('[data-passo-txt]');
  const btnVoltar = $('[data-voltar]');
  const btnAvancar = $('[data-avancar]');
  const erroGeral = $('[data-erro-geral]');
  const caixaAgenda = $('.marcador');
  const boxDias = $('[data-dias]');
  const boxHoras = $('[data-horas]');
  const textoData = $('[data-agenda-data]');
  const estadoAgenda = $('[data-agenda-estado]');
  const erroAgenda = $('[data-erro-agenda]');

  const estado = { atual: 0, agenda: null, agendaEm: 0, data: null, hora: null, interesse: undefined, enviando: false };

  // selects preenchidos a partir da fonte única (shared/opcoes.js)
  for (const [nome, lista] of [['equipe', EQUIPES], ['faturamento', FATURAMENTOS]]) {
    for (const o of lista) campo(nome).append(new Option(o.rotulo, o.valor));
  }

  /* ───────── validação de cada passo (o servidor valida tudo de novo) ───────── */
  const limpo = (v) => v.trim().replace(/\s+/g, ' ');
  const regras = {
    nome: () => (/^\S+ \S+/.test(limpo(campo('nome').value)) && limpo(campo('nome').value).length >= 3 ? {} : { nome: 'Informe seu nome e sobrenome.' }),
    empresa: () => (limpo(campo('empresa').value).length >= 2 ? {} : { empresa: 'Informe o nome da empresa.' }),
    instagram: () => {
      if (campo('semInstagram').checked) return {};
      const v = campo('instagram').value.trim().replace(/^@/, '');
      return /^(?!\.)[A-Za-z0-9._]{1,30}$/.test(v) ? {} : { instagram: 'Informe o @ da empresa (letras, números, ponto e sublinhado) ou marque N/A.' };
    },
    equipe: () => (campo('equipe').value ? {} : { equipe: 'Escolha o tamanho da equipe.' }),
    faturamento: () => (campo('faturamento').value ? {} : { faturamento: 'Escolha a faixa de faturamento.' }),
    dor: () => (campo('dor').value.trim().length >= 10 ? {} : { dor: 'Conte um pouco mais (mínimo de 10 letras).' }),
    agenda: () => (estado.data && estado.hora ? {} : { hora: 'Escolha um dia e um horário.' }),
    contato: () => {
      const erros = {};
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(campo('email').value.trim())) erros.email = 'Informe um e-mail válido.';
      const digitos = campo('whatsapp').value.replace(/\D/g, '');
      if (digitos.length < 10 || digitos.length > 13) erros.whatsapp = 'Informe o seu WhatsApp com DDD, por exemplo (11) 98888-7777.';
      return erros;
    },
  };

  function mostrarErro(nome, msg) {
    if (nome === 'hora' || nome === 'data') {
      erroAgenda.textContent = msg;
      return;
    }
    const el = campo(nome);
    const box = el?.closest('.campo');
    if (!box) return;
    box.classList.toggle('invalido', !!msg);
    $('.erro', box).textContent = msg;
    el.setAttribute('aria-invalid', String(!!msg));
  }
  const limparErros = () => {
    erroGeral.textContent = '';
    erroAgenda.textContent = '';
    form.querySelectorAll('.campo.invalido').forEach((b) => {
      b.classList.remove('invalido');
      $('.erro', b).textContent = '';
      b.querySelector('[aria-invalid]')?.setAttribute('aria-invalid', 'false');
    });
  };
  // enquanto a pessoa corrige, o aviso some
  form.addEventListener('input', (e) => {
    const box = e.target.closest?.('.campo.invalido');
    if (box) {
      box.classList.remove('invalido');
      $('.erro', box).textContent = '';
      e.target.setAttribute('aria-invalid', 'false');
    }
    erroGeral.textContent = '';
  });

  /* ───────── navegação ───────── */
  function focarNoPasso(p) {
    const alvo = p.querySelector('input:not([disabled]):not([type=checkbox]), select, textarea') ?? $('.passo__q', p);
    alvo.focus({ preventScroll: true });
  }
  function ir(i, { foco = true, voltando = false } = {}) {
    estado.atual = i;
    form.dataset.dir = voltando ? 'volta' : 'avanca';
    passos.forEach((p, k) => (p.hidden = k !== i));
    txtPasso.textContent = `Passo ${i + 1} de ${passos.length}`;
    form.style.setProperty('--p', String((i + 1) / passos.length));
    btnVoltar.hidden = i === 0;
    btnAvancar.textContent = i === ultimo ? 'Confirmar agendamento' : 'Continuar';
    limparErros();
    if (nomes[i] === 'agenda') carregarAgenda();
    if (nomes[i] === 'contato') montarResumo();
    if (foco) {
      focarNoPasso(passos[i]);
      const topo = form.getBoundingClientRect().top;
      if (topo < 70 || topo > innerHeight * 0.5) form.scrollIntoView({ block: 'start', behavior: reduz ? 'auto' : 'smooth' });
    }
  }

  async function avancar() {
    if (estado.enviando) return;
    const erros = regras[nomes[estado.atual]]();
    limparErros();
    const chaves = Object.keys(erros);
    if (chaves.length) {
      chaves.forEach((k) => mostrarErro(k, erros[k]));
      const el = campo(chaves[0]);
      (el ?? $('.passo__q', passos[estado.atual])).focus?.({ preventScroll: true });
      return;
    }
    if (estado.atual === ultimo) return enviar();
    ir(estado.atual + 1);
  }
  form.addEventListener('submit', (e) => {
    e.preventDefault(); // Enter num campo = "Continuar"
    avancar();
  });
  btnVoltar.addEventListener('click', () => estado.atual > 0 && ir(estado.atual - 1, { voltando: true }));

  /* ───────── Instagram: @ automático e opção N/A ───────── */
  campo('instagram').addEventListener('input', (e) => {
    e.target.value = e.target.value.replace(/^@+/, '').replace(/\s/g, '');
  });
  campo('semInstagram').addEventListener('change', (e) => {
    const sem = e.target.checked;
    campo('instagram').disabled = sem;
    if (sem) {
      campo('instagram').value = '';
      mostrarErro('instagram', '');
    } else campo('instagram').focus({ preventScroll: true });
  });

  /* ───────── agenda própria ───────── */
  function estadoAgendaTexto(texto, tentarDeNovo) {
    estadoAgenda.replaceChildren(document.createTextNode(texto));
    if (tentarDeNovo) {
      const b = Object.assign(document.createElement('button'), { type: 'button', className: 'btn btn--contorno', textContent: 'Tentar de novo' });
      b.addEventListener('click', () => carregarAgenda(true));
      estadoAgenda.append(b);
    }
  }
  const livres = (dia) => dia.horarios.filter((h) => h.livre).length;

  async function carregarAgenda(forcar = false) {
    if (!forcar && estado.agenda && Date.now() - estado.agendaEm < 20_000) return desenharAgenda();
    caixaAgenda.classList.add('carregando');
    estadoAgendaTexto('Carregando horários…');
    try {
      estado.agenda = await chamar('/agenda');
      estado.agendaEm = Date.now();
      estadoAgenda.replaceChildren();
      // se o horário escolhido foi ocupado enquanto a pessoa pensava, avisa e limpa
      const dia = estado.agenda.dias.find((d) => d.data === estado.data);
      if (estado.hora && !dia?.horarios.find((h) => h.hora === estado.hora)?.livre) {
        estado.hora = null;
        erroAgenda.textContent = 'Esse horário acabou de ser ocupado. Escolha outro.';
      }
      desenharAgenda();
    } catch (e) {
      estadoAgendaTexto(e.message, true);
    } finally {
      caixaAgenda.classList.remove('carregando');
    }
  }

  function desenharAgenda() {
    const dias = estado.agenda.dias;
    if (!estado.data || !dias.some((d) => d.data === estado.data && livres(d))) estado.data = dias.find((d) => livres(d))?.data ?? dias[0].data;
    boxDias.replaceChildren(
      ...dias.map((d) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'dia';
        b.dataset.data = d.data;
        b.disabled = livres(d) === 0;
        b.setAttribute('aria-pressed', String(d.data === estado.data));
        b.setAttribute('aria-label', `${diaCompleto(d.data)}, ${livres(d)} horários livres`);
        b.innerHTML = '<small></small><b></b><i></i>';
        b.children[0].textContent = rotuloDia(d.data, { weekday: 'short' }).replace('.', '');
        b.children[1].textContent = rotuloDia(d.data, { day: 'numeric' });
        b.children[2].textContent = rotuloDia(d.data, { month: 'short' }).replace('.', '');
        return b;
      }),
    );
    desenharHoras();
  }

  function desenharHoras() {
    const dia = estado.agenda.dias.find((d) => d.data === estado.data);
    textoData.textContent = diaCompleto(dia.data);
    const sub = document.createElement('span');
    sub.textContent = ` · ${livres(dia)} horários livres`;
    textoData.append(sub);
    boxHoras.replaceChildren(
      ...dia.horarios.map((h) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'hora';
        b.dataset.hora = h.hora;
        b.textContent = h.hora;
        b.disabled = !h.livre;
        b.setAttribute('aria-pressed', String(h.livre && h.hora === estado.hora && dia.data === estado.data));
        b.setAttribute('aria-label', h.livre ? h.hora : `${h.hora}, ocupado`);
        return b;
      }),
    );
  }

  boxDias.addEventListener('click', (e) => {
    const b = e.target.closest('.dia');
    if (!b || b.disabled) return;
    if (estado.data !== b.dataset.data) estado.hora = null; // trocar de dia limpa o horário
    estado.data = b.dataset.data;
    erroAgenda.textContent = '';
    boxDias.querySelectorAll('.dia').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    desenharHoras();
  });
  boxHoras.addEventListener('click', (e) => {
    const b = e.target.closest('.hora');
    if (!b || b.disabled) return;
    estado.hora = b.dataset.hora;
    erroAgenda.textContent = '';
    boxHoras.querySelectorAll('.hora').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    btnAvancar.scrollIntoView({ block: 'nearest', behavior: reduz ? 'auto' : 'smooth' }); // o "Continuar" fica à vista
  });

  /* ───────── resumo e envio ───────── */
  const quando = () => `${diaCompleto(estado.data)} às ${estado.hora}`;

  function montarResumo() {
    const b = document.createElement('b');
    b.textContent = quando();
    const l1 = Object.assign(document.createElement('span'), { textContent: '30 minutos · horário de Brasília' });
    const l2 = Object.assign(document.createElement('span'), { textContent: `${limpo(campo('nome').value)} · ${limpo(campo('empresa').value)}` });
    const trocar = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Trocar dia ou horário' });
    trocar.addEventListener('click', () => ir(nomes.indexOf('agenda'), { voltando: true }));
    $('[data-resumo]').replaceChildren(b, l1, l2, trocar);
  }

  function montarCorpo() {
    const sem = campo('semInstagram').checked;
    return {
      nome: limpo(campo('nome').value),
      empresa: limpo(campo('empresa').value),
      instagram: sem ? 'N/A' : `@${campo('instagram').value.trim().replace(/^@/, '')}`,
      equipe: campo('equipe').value,
      faturamento: campo('faturamento').value,
      dor: campo('dor').value.trim(),
      data: estado.data,
      hora: estado.hora,
      email: campo('email').value.trim(),
      whatsapp: campo('whatsapp').value.trim(),
      interesse: estado.interesse,
      site: campo('site').value, // campo-isca: sempre vazio para humanos
    };
  }

  async function enviar() {
    estado.enviando = true;
    btnAvancar.disabled = btnVoltar.disabled = true;
    btnAvancar.textContent = 'Agendando…';
    try {
      const r = await chamar('/agendamentos', { metodo: 'POST', corpo: montarCorpo() });
      concluir(r);
    } catch (e) {
      tratarFalha(e);
    } finally {
      estado.enviando = false;
      btnAvancar.disabled = btnVoltar.disabled = false;
      btnAvancar.textContent = estado.atual === ultimo ? 'Confirmar agendamento' : 'Continuar';
    }
  }

  function tratarFalha(e) {
    if (e.status === 409) {
      estado.hora = null;
      estado.agendaEm = 0;
      ir(nomes.indexOf('agenda'), { voltando: true }); // recarrega os horários (agendaEm = 0)
      erroAgenda.textContent = 'Esse horário acabou de ser ocupado por outra pessoa. Escolha outro.';
      return;
    }
    if (e.status === 422 && e.campos) {
      const [primeiro] = Object.keys(e.campos);
      const i = nomes.indexOf(PASSO_DO_CAMPO[primeiro] ?? '');
      if (i >= 0) {
        if (i !== estado.atual) ir(i, { voltando: i < estado.atual });
        Object.entries(e.campos).forEach(([k, msg]) => PASSO_DO_CAMPO[k] === nomes[i] && mostrarErro(k, msg));
        return;
      }
    }
    erroGeral.textContent = e.message;
  }

  function concluir(r) {
    const email = campo('email').value.trim();
    $('[data-ok-quando]').textContent = quando();
    $('[data-ok-texto]').textContent = r.emailEnviado
      ? `Enviamos a confirmação para ${email}, com o link da sua sala de reunião. Se não encontrar, olhe a caixa de spam.`
      : 'Seu horário está garantido! Só não conseguimos enviar o e-mail de confirmação agora, então anote o dia e o horário acima. Qualquer dúvida, é só chamar a gente.';
    // O link da sala vem do servidor; usamos só o caminho para valer no endereço em que o visitante está.
    const sala = $('[data-ok-sala]');
    const caminho = typeof r.link === 'string' && /^https?:\/\/[^/]+(\/reuniao\/[A-Za-z0-9_-]{32,64})$/.exec(r.link)?.[1];
    if (caminho) {
      const completo = `${location.origin}${caminho}`;
      $('[data-ok-sala-link]').href = caminho;
      const copiar = $('[data-ok-sala-copiar]');
      copiar.onclick = async () => {
        try {
          await navigator.clipboard.writeText(completo);
          copiar.textContent = 'Link copiado!';
        } catch {
          copiar.textContent = completo; // sem permissão para copiar: mostra o link para a pessoa copiar na mão
        }
      };
      sala.hidden = false;
    } else {
      sala.hidden = true;
    }
    const link = $('[data-ok-whats]');
    if (whatsapp) {
      link.href = `https://wa.me/${whatsapp}?text=${encodeURIComponent(`Olá, Caju! Acabei de agendar uma conversa para ${quando()}.`)}`;
      link.hidden = false;
    }
    form.classList.add('concluido');
    $('[data-ok]').hidden = false;
    $('[data-ok]').focus({ preventScroll: true });
    form.scrollIntoView({ block: 'start', behavior: reduz ? 'auto' : 'smooth' });
    form.reset();
    campo('instagram').disabled = false;
  }

  ir(0, { foco: false });

  return {
    /** Os botões "Quero meu site" etc. informam de onde a pessoa veio (vai junto com o agendamento). */
    definirInteresse(valor) {
      estado.interesse = valor;
    },
  };
}
