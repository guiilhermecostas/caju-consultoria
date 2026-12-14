// SDR IA · "Modo SDR": a IA chama 1 empresa nova a cada 10 minutos, sozinha, dizendo que já existe um site pronto, para marcar uma videochamada.
// Esta tela só ESCOLHE a busca (nicho, região e filtros extras) e liga/desliga; quem decide tudo (aberta agora, Instagram, WhatsApp,
// criar o site, encurtar o link, enviar) é o servidor. Os três requisitos fixos aparecem travados: não existe como desligá-los daqui.
// Texto vindo do servidor entra SEMPRE por textContent; o link curto só vira <a> se for http(s).
import { LIMITES_SDR, formatarSeguidores, lerAvaliacoes, lerSeguidores } from '../../shared/sdr.js';
import { chamar } from '../lib/http.js';
import { el, urlSegura } from './dom.js';
import { avisar, comTrava, confirmar, dataHora, textoDoErro } from './ui.js';
import './sdria-modo.css';

const CADA_MS = 20_000; // atualização do painel enquanto está aberto e a página visível
const FASES = { parado: 'Parado', 'procurando empresas': 'Procurando empresas', 'criando o site': 'Criando o site', 'enviando a mensagem': 'Enviando a mensagem', 'aguardando o próximo horário': 'Aguardando o próximo horário' };
const SITE = [['qualquer', 'Tanto faz'], ['com', 'Com site próprio'], ['sem', 'Sem site próprio']];
const TOM_SITUACAO = { enviada: 'ok', 'site-pronto': 'andamento', criando: 'andamento', espera: 'andamento', 'reuniao-marcada': 'ok', conversando: 'ok', recusou: 'neutro', descartada: 'neutro', 'falha-site': 'erro', falhou: 'erro' };

const faixaVazia = () => ({ min: null, max: null, semNumero: true });
const numeroCurto = (n) => (n == null ? '' : n < 1000 ? String(n) : formatarSeguidores(n));

/**
 * `aoSessaoExpirar(err)` devolve true se o erro era sessão vencida (a tela já cuida do login).
 * Devolve o botão da barra, o painel (gaveta à direita) e o fundo; quem monta decide onde pôr cada um.
 */
export function criarModoSdr({ aoSessaoExpirar }) {
  const estado = { dados: null, sujo: false, salvando: false };
  const refs = {};
  let rodada = 0;
  let relogio = null;
  let aberto = false;
  let focoAntes = null;

  const falha = (err) => {
    if (aoSessaoExpirar(err)) return true;
    avisar(textoDoErro(err), 'erro');
    return false;
  };

  /* ───────── montagem ───────── */
  refs.ponto = el('span', { className: 'sdrm-ponto', 'aria-hidden': 'true' });
  refs.botaoTexto = el('span', { textContent: 'Modo SDR' });
  refs.botao = el('button', { className: 'sdrm-botao', type: 'button', 'data-rastro': 'Abrir o modo SDR' }, refs.ponto, refs.botaoTexto);
  refs.botao.setAttribute('aria-haspopup', 'dialog');
  refs.botao.setAttribute('aria-expanded', 'false');
  refs.botao.addEventListener('click', () => alternar(true));

  refs.fundo = el('div', { className: 'sdrm-fundo', hidden: true });
  refs.fundo.addEventListener('click', () => alternar(false));

  refs.fechar = el('button', { className: 'sdria-btn-icone', type: 'button', title: 'Fechar' }, el('span', { textContent: '×', className: 'sdrm-x', 'aria-hidden': 'true' }));
  refs.fechar.setAttribute('aria-label', 'Fechar o modo SDR');
  refs.fechar.addEventListener('click', () => alternar(false));

  refs.indisponivel = el('div', { className: 'sdrm-alerta sdrm-alerta--aviso', role: 'status', hidden: true });
  refs.semZap = el('div', { className: 'sdrm-alerta sdrm-alerta--aviso', role: 'status', hidden: true, textContent: 'O WhatsApp da Caju está desconectado. Conecte na aba Suporte: sem ele o modo SDR espera e não envia nada.' });
  refs.somenteLeitura = el('p', { className: 'sdrm-dica', hidden: true, textContent: 'Só o dono e quem tem acesso total ligam, desligam ou mudam a busca do modo SDR. Você pode acompanhar o que está acontecendo.' });

  // interruptor
  refs.chave = el('button', { className: 'sdrm-chave', type: 'button', 'data-rastro': 'Ligar ou desligar o modo SDR' }, el('span', { className: 'sdrm-chave__bola', 'aria-hidden': 'true' }));
  refs.chave.setAttribute('role', 'switch');
  refs.chave.setAttribute('aria-checked', 'false');
  refs.chave.setAttribute('aria-labelledby', 'sdrm-chave-nome');
  refs.chave.addEventListener('click', alternarModo);
  refs.chaveNome = el('strong', { id: 'sdrm-chave-nome', textContent: 'Modo SDR' });
  refs.chaveEstado = el('span', { className: 'sdrm-chave__estado' });
  const linhaChave = el('div', { className: 'sdrm-linha-chave' }, refs.chave, el('div', {}, refs.chaveNome, refs.chaveEstado));

  // busca
  refs.nicho = el('input', { type: 'text', name: 'nicho', maxLength: LIMITES_SDR.segmento.max, placeholder: 'ex.: barbearia', autocomplete: 'off' });
  refs.regiao = el('input', { type: 'text', name: 'regiao', maxLength: LIMITES_SDR.local.max, placeholder: 'ex.: Tatuapé, São Paulo', autocomplete: 'off' });
  refs.nicho.setAttribute('aria-label', 'Nicho');
  refs.regiao.setAttribute('aria-label', 'Região');
  refs.site = el('div', { className: 'adm-seg', role: 'radiogroup' });
  refs.site.setAttribute('aria-label', 'Site próprio');
  for (const [valor, rotulo] of SITE) {
    const id = `sdrm-site-${valor}`;
    refs.site.append(el('input', { type: 'radio', name: 'sdrm-site', value: valor, id, checked: valor === 'qualquer' }), el('label', { htmlFor: id, textContent: rotulo }));
  }
  refs.fonteIa = caixa('Claude + web: pesquisa na web, acha Instagram e seguidores (custa mais)');
  refs.fonteMaps = caixa('Google Maps (Apify): telefone, nota e horário (custa pouco)');
  refs.fonteMaps.input.checked = false;
  refs.fonteDica = el('p', { className: 'sdrm-dica', role: 'status' });
  refs.seguidoresDe = campoNumero('Seguidores: de', 'ex.: 1k');
  refs.seguidoresAte = campoNumero('até', 'ex.: 10k');
  refs.seguidoresSem = caixa('Incluir quem não tem o número de seguidores achado');
  refs.avaliacoesDe = campoNumero('Avaliações no Google: de', 'ex.: 50');
  refs.avaliacoesAte = campoNumero('até', 'ex.: 500');
  refs.avaliacoesSem = caixa('Incluir quem não tem avaliações achadas');
  refs.erroForm = el('p', { className: 'sdrm-erro', role: 'alert' });
  refs.salvar = el('button', { className: 'adm-btn adm-btn--laranja', type: 'submit', textContent: 'Salvar busca' });

  const regras = el('ul', { className: 'sdrm-regras' });
  refs.regras = regras;

  refs.form = el(
    'form',
    { className: 'sdrm-form' },
    el('h3', { className: 'sdrm-titulo', textContent: 'Quem a IA chama' }),
    el('div', { className: 'sdrm-grade' }, campoTexto('Nicho', refs.nicho), campoTexto('Região', refs.regiao)),
    el('div', { className: 'sdrm-filtro' }, el('span', { className: 'sdrm-filtro__nome', textContent: 'De onde buscar' }), refs.fonteIa.rotulo, refs.fonteMaps.rotulo, refs.fonteDica),
    el('div', { className: 'sdrm-fixas' }, el('span', { className: 'sdrm-fixas__titulo', textContent: 'Sempre (não dá para desligar)' }), regras),
    el('h3', { className: 'sdrm-titulo', textContent: 'Filtros extras (opcional)' }),
    el('div', { className: 'sdrm-filtro' }, el('span', { className: 'sdrm-filtro__nome', textContent: 'Site próprio' }), refs.site),
    el('div', { className: 'sdrm-filtro' }, el('div', { className: 'sdrm-faixa' }, refs.seguidoresDe.rotulo, refs.seguidoresAte.rotulo), refs.seguidoresSem.rotulo),
    el('div', { className: 'sdrm-filtro' }, el('div', { className: 'sdrm-faixa' }, refs.avaliacoesDe.rotulo, refs.avaliacoesAte.rotulo), refs.avaliacoesSem.rotulo),
    refs.erroForm,
    refs.salvar,
  );
  refs.form.noValidate = true;
  refs.form.addEventListener('input', () => {
    desenharFontes();
    estado.sujo = true;
    refs.erroForm.textContent = '';
    desenharBotaoSalvar();
  });
  refs.form.addEventListener('submit', (e) => {
    e.preventDefault();
    comTrava(refs.salvar, () => enviar({ ligado: !!estado.dados?.ligado }, 'Busca salva.'));
  });

  // andamento
  refs.fase = el('strong', { className: 'sdrm-fase' });
  refs.proximo = el('span', { className: 'sdrm-proximo' });
  refs.aviso = el('p', { className: 'sdrm-alerta sdrm-alerta--aviso', role: 'status', hidden: true });
  refs.numeros = el('dl', { className: 'sdrm-numeros' });
  refs.lista = el('ul', { className: 'sdrm-recentes' });
  refs.vazio = el('p', { className: 'sdrm-dica', textContent: 'Quando o modo SDR chamar a primeira empresa, ela aparece aqui.' });
  refs.andamento = el('section', { className: 'sdrm-andamento' }, el('h3', { className: 'sdrm-titulo', textContent: 'O que está acontecendo' }), el('p', { className: 'sdrm-status' }, refs.fase, refs.proximo), refs.aviso, refs.numeros, el('h3', { className: 'sdrm-titulo', textContent: 'Últimas empresas' }), refs.vazio, refs.lista);

  refs.intro = el('p', { className: 'sdrm-intro', textContent: 'Liga a SDR IA no automático: a cada 10 minutos ela chama 1 empresa nova pelo WhatsApp, avisando que já existe um site pronto feito a partir do Instagram dela. O objetivo é marcar uma videochamada.' });

  refs.painel = el(
    'aside',
    { className: 'sdrm', hidden: true, role: 'dialog' },
    el('div', { className: 'sdrm__topo' }, el('h2', { textContent: 'Modo SDR' }), refs.fechar),
    el('div', { className: 'sdrm__corpo' }, refs.intro, refs.indisponivel, refs.semZap, refs.somenteLeitura, linhaChave, refs.form, refs.andamento),
  );
  refs.painel.setAttribute('aria-label', 'Modo SDR');
  refs.painel.setAttribute('aria-modal', 'true');
  refs.painel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') alternar(false);
  });

  function campoTexto(texto, input) {
    return el('label', { className: 'adm-campo' }, el('span', { textContent: texto }), input);
  }
  function campoNumero(texto, dica) {
    const input = el('input', { type: 'text', placeholder: dica, autocomplete: 'off', maxLength: 14 });
    input.setAttribute('autocapitalize', 'none');
    input.spellcheck = false;
    return { input, rotulo: el('label', { className: 'adm-campo' }, el('span', { textContent: texto }), input) };
  }
  function caixa(texto) {
    const input = el('input', { type: 'checkbox', checked: true });
    return { input, rotulo: el('label', { className: 'adm-check' }, input, el('span', { textContent: texto })) };
  }

  /* ───────── formulário ↔ servidor ───────── */
  function lerFaixa(de, ate, sem, ler, nome) {
    const min = ler(de.input.value);
    const max = ler(ate.input.value);
    if (min === undefined || max === undefined) throw new Error(`${nome}: digite só números, como 50, 500, 1,5k ou 2 mil.`);
    if (min != null && max != null && min > max) throw new Error(`${nome}: o mínimo está maior que o máximo.`);
    return { min, max, semNumero: sem.input.checked };
  }

  function lerFontes() {
    const f = [refs.fonteIa.input.checked && 'ia', refs.fonteMaps.input.checked && 'maps'].filter(Boolean);
    if (!f.length) throw new Error('Escolha de onde buscar: o Claude, o Google Maps ou os dois.');
    return f;
  }

  /** Dica da combinação escolhida e trava do Maps quando o servidor não tem o token do Apify. */
  function desenharFontes() {
    const d = estado.dados;
    const mapsOk = d?.fontesDisponiveis?.maps !== false;
    refs.fonteMaps.input.disabled = !mapsOk || !d?.podeGerir;
    if (!mapsOk) refs.fonteMaps.input.checked = false;
    const soMaps = refs.fonteMaps.input.checked && !refs.fonteIa.input.checked;
    refs.fonteDica.textContent = !mapsOk
      ? 'O Google Maps ainda não está ativo no servidor (falta o APIFY_API_TOKEN).'
      : soMaps
        ? 'Só o Google Maps quase nunca traz o Instagram da empresa, e sem Instagram ela não entra. Ligue também o Claude para render mais.'
        : refs.fonteMaps.input.checked
          ? 'As duas juntas: o Maps acha mais empresas e o Claude completa Instagram e seguidores na mesma ficha.'
          : '';
  }

  /** O que vai ao servidor. Só nicho, região e os filtros extras; Instagram, WhatsApp e "aberta agora" nunca saem daqui. */
  function lerFormulario() {
    return {
      segmento: refs.nicho.value.trim(),
      local: refs.regiao.value.trim(),
      filtros: {
        fontes: lerFontes(),
        site: refs.painel.querySelector('input[name="sdrm-site"]:checked')?.value ?? 'qualquer',
        seguidores: lerFaixa(refs.seguidoresDe, refs.seguidoresAte, refs.seguidoresSem, lerSeguidores, 'Seguidores'),
        avaliacoes: lerFaixa(refs.avaliacoesDe, refs.avaliacoesAte, refs.avaliacoesSem, lerAvaliacoes, 'Avaliações'),
      },
    };
  }

  function preencherFormulario(d) {
    refs.nicho.value = d.segmento ?? '';
    refs.regiao.value = d.local ?? '';
    const f = d.filtros ?? {};
    const usadas = Array.isArray(f.fontes) && f.fontes.length ? f.fontes : ['ia'];
    refs.fonteIa.input.checked = usadas.includes('ia');
    refs.fonteMaps.input.checked = usadas.includes('maps');
    const radio = refs.painel.querySelector(`input[name="sdrm-site"][value="${SITE.some(([v]) => v === f.site) ? f.site : 'qualquer'}"]`);
    if (radio) radio.checked = true;
    const s = { ...faixaVazia(), ...(f.seguidores ?? {}) };
    const a = { ...faixaVazia(), ...(f.avaliacoes ?? {}) };
    refs.seguidoresDe.input.value = numeroCurto(s.min);
    refs.seguidoresAte.input.value = numeroCurto(s.max);
    refs.seguidoresSem.input.checked = s.semNumero !== false;
    refs.avaliacoesDe.input.value = numeroCurto(a.min);
    refs.avaliacoesAte.input.value = numeroCurto(a.max);
    refs.avaliacoesSem.input.checked = a.semNumero !== false;
  }

  /** `doForm: false` (desligar) manda a busca já salva: desligar nunca depende do que está meio digitado no formulário. */
  async function enviar({ ligado, doForm = true }, mensagemOk) {
    let corpo;
    try {
      const d = estado.dados;
      corpo = { ligado, ...(doForm ? lerFormulario() : { segmento: d.segmento ?? '', local: d.local ?? '', filtros: d.filtros }) };
    } catch (err) {
      refs.erroForm.textContent = err.message;
      return false;
    }
    if (ligado && (corpo.segmento.length < LIMITES_SDR.segmento.min || corpo.local.length < LIMITES_SDR.local.min)) {
      refs.erroForm.textContent = 'Diga o nicho e a região antes de ligar o modo SDR.';
      (corpo.segmento.length < LIMITES_SDR.segmento.min ? refs.nicho : refs.regiao).focus();
      return false;
    }
    estado.salvando = true;
    try {
      const r = await chamar('/admin/sdria/modo-sdr', { metodo: 'PUT', corpo });
      if (doForm) estado.sujo = false; // desligar não descarta o que a pessoa estava digitando
      aplicar(r, { preencher: doForm });
      avisar(mensagemOk);
      return true;
    } catch (err) {
      if (err?.campos && !aoSessaoExpirar(err)) refs.erroForm.textContent = textoDoErro(err);
      else falha(err);
      return false;
    } finally {
      estado.salvando = false;
      desenharBotaoSalvar();
    }
  }

  async function alternarModo() {
    const d = estado.dados;
    if (!d?.podeGerir || estado.salvando) return;
    if (d.ligado) {
      await comTrava(refs.chave, () => enviar({ ligado: false, doForm: false }, 'Modo SDR desligado. Quem já recebeu mensagem continua sendo atendido.'));
      return;
    }
    const ok = await confirmar({
      titulo: 'Ligar o modo SDR?',
      texto: 'A SDR IA vai chamar 1 empresa nova a cada 10 minutos (das 8h às 20h), pelo WhatsApp da Caju, dizendo que já existe um site pronto para ela. Só entram empresas com Instagram, WhatsApp e abertas na hora do envio. Você pode desligar quando quiser.',
      ok: 'Ligar agora',
    });
    if (!ok) return;
    await comTrava(refs.chave, () => enviar({ ligado: true }, 'Modo SDR ligado.'));
  }

  /* ───────── desenho ───────── */
  function desenharBotaoSalvar() {
    const d = estado.dados;
    refs.salvar.hidden = !d?.podeGerir;
    refs.salvar.textContent = d?.ligado ? 'Salvar alterações' : 'Salvar busca';
    refs.salvar.disabled = estado.salvando || !estado.sujo;
  }

  function quando(iso) {
    if (!iso) return '';
    const ms = Date.parse(iso) - Date.now();
    if (!Number.isFinite(ms)) return '';
    if (ms <= 0) return 'agora';
    const min = Math.ceil(ms / 60_000);
    return min <= 1 ? 'em menos de 1 minuto' : `em ${min} min`;
  }

  function desenharAndamento(d) {
    refs.fase.textContent = d.ligado ? (FASES[d.fase] ?? d.fase ?? 'Ligado') : 'Desligado';
    const foraDoHorario = d.ligado && /^fora do horário/.test(d.fase ?? '');
    refs.proximo.textContent = d.ligado && d.proximoEm && !foraDoHorario ? ` · próxima empresa ${quando(d.proximoEm)} (${dataHora(d.proximoEm)})` : '';
    refs.aviso.hidden = !d.aviso;
    refs.aviso.textContent = d.aviso ? `${d.aviso.texto}` : '';
    const linhas = [
      ['Enviadas hoje', `${d.hoje.enviadas} de ${d.hoje.limite}`],
      ['Buscas hoje', `${d.hoje.buscas} de ${d.hoje.limiteBuscas}`],
      ['Esperando na fila', String(d.fila.espera)],
      ['Com site pronto', String(d.fila.prontos)],
    ];
    refs.numeros.replaceChildren(...linhas.flatMap(([t, v]) => [el('dt', { textContent: t }), el('dd', { textContent: v })]));
    refs.vazio.hidden = d.recentes.length > 0;
    refs.lista.replaceChildren(
      ...d.recentes.map((r) => {
        const link = urlSegura(r.link);
        const corpo = el('div', { className: 'sdrm-rec__corpo' }, el('strong', { className: 'sdrm-rec__nome', textContent: r.nome }));
        const sub = [r.instagram ? `@${r.instagram}` : null, r.motivo || null].filter(Boolean).join(' · ');
        if (sub) corpo.append(el('span', { className: 'sdrm-rec__sub', textContent: sub }));
        const meta = el('div', { className: 'sdrm-rec__meta' }, el('span', { className: `sdrm-selo sdrm-selo--${TOM_SITUACAO[r.situacao] ?? 'neutro'}`, textContent: r.rotulo || r.situacao }), el('span', { className: 'sdrm-rec__quando', textContent: dataHora(r.em) }));
        if (link) meta.append(el('a', { className: 'sdrm-rec__link', href: link, target: '_blank', rel: 'noopener noreferrer', textContent: `${link.replace(/^https?:\/\//, '')}${r.cliques ? ` · ${r.cliques} ${r.cliques === 1 ? 'clique' : 'cliques'}` : ''}` }));
        return el('li', { className: 'sdrm-rec' }, corpo, meta);
      }),
    );
  }

  function desenhar() {
    const d = estado.dados;
    if (!d) return;
    refs.ponto.dataset.estado = d.ligado ? 'ligado' : 'desligado';
    refs.botaoTexto.textContent = d.ligado ? 'Modo SDR · ligado' : 'Modo SDR';
    refs.botao.setAttribute('aria-label', d.ligado ? 'Modo SDR ligado: abrir o painel' : 'Modo SDR desligado: abrir o painel');
    refs.chave.setAttribute('aria-checked', String(d.ligado));
    refs.chave.disabled = !d.podeGerir || (!d.ligado && !d.disponivel); // desligar sempre pode; ligar só com tudo configurado
    refs.chaveEstado.textContent = !d.ligado ? 'Desligado.' : /^fora do horário/.test(d.fase ?? '') ? 'Ligado, mas agora é fora do horário de envio. Volta sozinho às 8h (horário de Brasília).' : 'Ligado: chamando 1 empresa nova a cada 10 minutos.';
    refs.indisponivel.hidden = d.disponivel;
    refs.indisponivel.replaceChildren(...(d.disponivel ? [] : [el('strong', { textContent: 'O modo SDR ainda não pode ser ligado:' }), el('ul', {}, ...d.pendencias.map((p) => el('li', { textContent: p })))]));
    refs.semZap.hidden = d.whatsappConectado || !d.ligado;
    refs.somenteLeitura.hidden = d.podeGerir;
    refs.regras.replaceChildren(...d.regrasFixas.map((r) => el('li', { textContent: r })));
    for (const c of [refs.fonteIa.input, refs.nicho, refs.regiao, refs.seguidoresDe.input, refs.seguidoresAte.input, refs.seguidoresSem.input, refs.avaliacoesDe.input, refs.avaliacoesAte.input, refs.avaliacoesSem.input, ...refs.site.querySelectorAll('input')]) c.disabled = !d.podeGerir;
    desenharFontes();
    desenharAndamento(d);
    desenharBotaoSalvar();
  }

  function aplicar(d, { preencher = false } = {}) {
    estado.dados = d;
    if (preencher || !estado.sujo) preencherFormulario(d); // nunca apaga o que a pessoa está digitando
    desenhar();
  }

  /* ───────── dados ───────── */
  async function carregar({ silencioso = true } = {}) {
    const minha = ++rodada;
    try {
      const d = await chamar('/admin/sdria/modo-sdr');
      if (minha !== rodada) return;
      aplicar(d);
    } catch (err) {
      if (minha === rodada && !silencioso) falha(err);
      else if (minha === rodada) aoSessaoExpirar(err);
    }
  }

  function agendar() {
    clearInterval(relogio);
    relogio = setInterval(() => {
      if (!document.hidden) carregar();
    }, CADA_MS);
  }

  function alternar(abrir) {
    aberto = abrir;
    refs.painel.hidden = !abrir;
    refs.fundo.hidden = !abrir;
    refs.botao.setAttribute('aria-expanded', String(abrir));
    if (abrir) {
      focoAntes = document.activeElement;
      carregar({ silencioso: false });
      refs.fechar.focus();
    } else {
      (focoAntes && focoAntes !== document.body ? focoAntes : refs.botao).focus?.();
    }
  }

  return {
    botao: refs.botao,
    painel: refs.painel,
    fundo: refs.fundo,
    /** Chamado ao entrar na aba SDR IA: mostra o estado do botão e passa a atualizar sozinho. */
    iniciar() {
      carregar();
      agendar();
    },
    /** Chamado ao sair da aba: para de consultar e fecha o painel. */
    parar() {
      rodada += 1;
      clearInterval(relogio);
      relogio = null;
      if (aberto) alternar(false);
    },
  };
}
