// SDR: busca inteligente de empresas por região (Claude + pesquisa na web) com filtros de Instagram, site próprio e WhatsApp.
// Todo texto que veio da IA ou de sites de terceiros entra no DOM por textContent; links só se forem http(s).
// Os filtros rodam aqui, na hora, sobre as empresas já carregadas (a regra é a mesma do servidor: shared/sdr.js).
import { podeAcessar } from '../../shared/acesso.js';
import { DISCADOR } from '../../shared/discador.js';
import { FILTROS_FUNCIONAMENTO, descreverFuncionamento, resumoDaSemana } from '../../shared/funcionamento.js';
import { FILTROS_SDR, SEGMENTOS_SUGERIDOS, descreverFaixa, formatarCnpj, faixaAtiva, faixaPadrao, filtrosPadrao, formatarSeguidores, lerSeguidores, passaFiltros } from '../../shared/sdr.js';
import { ErroApi, chamar } from '../lib/http.js';
import { $, $$, copiar, el, urlSegura } from './dom.js';
import { ligarParaCliente, motivoSemLigacaoDoCliente } from './ligacao-cliente.js';
import { avisar, comTrava, confirmar, textoDoErro } from './ui.js';

const LOTE_CNPJ = 4; // empresas por pesquisa de CNPJ (cada pesquisa é um pedido à IA: poucas por vez dão resultado melhor)
const MAX_PAGINAS = 3; // até 3 rodadas por busca (cada rodada traz até ~10 empresas e custa uma busca)
const fNota = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const reduzMovimento = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

const SITE_ROTULO = {
  proprio: 'Site próprio',
  'rede-social': 'Só rede social',
  agregador: 'Só link (Linktree/WhatsApp)',
  terceiro: 'Só página de terceiros',
  nenhum: 'Sem site',
};
// Régua de seguidores em escala logarítmica: 0 … 100 → "sem mínimo" … 1 milhão ("sem máximo" na ponta). Cada passo ≈ 15%.
const PRESETS_SEGUIDORES = [['Até 1k', null, 1000], ['1k a 10k', 1000, 10_000], ['10k a 50k', 10_000, 50_000], ['50k a 200k', 50_000, 200_000], ['200k ou mais', 200_000, null]];
const MARCAS_REGUA = [[0, '0'], [50, '1k'], [66.7, '10k'], [83.3, '100k'], [100, '1M+']];
const valorDaPosicao = (p) => {
  if (p <= 0) return 0;
  const n = 10 ** ((p * 6) / 100);
  const passo = 10 ** (Math.floor(Math.log10(n)) - 1); // 2 algarismos significativos: 1.234 → 1.200
  return Math.round(Math.round(n / passo) * passo);
};
const posicaoDoValor = (n) => (n <= 1 ? 0 : Math.min(100, Math.round((Math.log10(n) / 6) * 100)));
const numeroCurto = (n) => (n == null ? '' : n < 1000 ? String(n) : formatarSeguidores(n));
const CHAVE_VISTA = 'caju_sdr_vista'; // só a preferência "cartões ou lista" (nada de dados) fica neste navegador
const lerVista = () => {
  try {
    return localStorage.getItem(CHAVE_VISTA) === 'lista' ? 'lista' : 'cartoes';
  } catch {
    return 'cartoes'; // navegação privada / armazenamento bloqueado
  }
};
const WHATS_ROTULO = { confirmado: 'WhatsApp confirmado', provavel: 'Celular (provável WhatsApp)', nenhum: 'Sem WhatsApp' };

const cortar = (t, n) => String(t ?? '').trim().slice(0, n) || undefined;
const formatarTelefoneBr = (d) => {
  const m = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(d ?? '');
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : d ? `+${d}` : '';
};

/** A empresa do cartão → os campos de contato que o servidor aceita (estrito: nada além disto passa). Só manda o que existe. */
export function empresaParaLead(e) {
  const zap = /wa\.me\/(\d{10,15})/.exec(e.whatsapp?.link ?? '')?.[1];
  const reg = e.registro?.status === 'ok' ? e.registro : null;
  const socios = (reg?.socios ?? []).slice(0, 12).map((so) => ({ nome: cortar(so.nome, 120), ...(so.qualificacao ? { qualificacao: cortar(so.qualificacao, 80) } : {}) })).filter((so) => so.nome);
  const campos = {
    nome: cortar(e.nome, 160),
    categoria: cortar(e.categoria, 120),
    endereco: cortar(e.endereco, 300),
    whatsapp: e.whatsapp?.tem ? zap : undefined,
    telefone: cortar(e.telefone?.texto, 40),
    instagram: e.instagram?.tem ? e.instagram.usuario : undefined,
    seguidores: Number.isInteger(e.instagram?.seguidores) ? e.instagram.seguidores : undefined,
    site: e.site?.tipo === 'proprio' && (e.site.url ?? '').length <= 300 ? e.site.url : undefined,
    cnpj: reg?.cnpj,
    razaoSocial: cortar(reg?.razaoSocial, 200),
    socios: socios.length ? socios : undefined,
    googleStatus: ['on', 'off', 'desconhecido'].includes(e.google?.status) ? e.google.status : undefined,
  };
  return Object.fromEntries(Object.entries(campos).filter(([, v]) => v !== undefined));
}

export function criarSdr({ aoSessaoExpirar, usuario = () => null, irPara = () => {}, ligacao = null, discador = null }) {
  const estado = { empresas: new Map(), acoes: new Map(), mais: false, consulta: null, filtros: filtrosPadrao(), buscando: false, rodadas: 0, diagnostico: null, configurado: true, recolhido: false, vista: lerVista(), geracao: 0, selecionadas: new Set(), cnpjAtivo: false, cnpjAndamento: new Set(), uso: null, usoCnpj: null };
  let montado = false;

  /* ───────── montagem (uma vez) ───────── */
  function montar() {
    if (montado) return;
    montado = true;
    $('[data-sdr-segmentos]').replaceChildren(...SEGMENTOS_SUGERIDOS.map((s) => el('option', { value: s })));

    const grade = $('[data-sdr-filtros]');
    for (const f of FILTROS_SDR) {
      const seg = el('div', { className: 'adm-seg' });
      for (const [valor, rotulo] of [['qualquer', 'Tanto faz'], ['com', f.com], ['sem', f.sem]]) {
        const id = `sdr-${f.chave}-${valor}`;
        seg.append(el('input', { type: 'radio', name: `sdr-f-${f.chave}`, value: valor, id, checked: valor === 'qualquer' }), el('label', { htmlFor: id, textContent: rotulo }));
      }
      const grupo = el('div', { className: 'adm-filtro', role: 'radiogroup' }, el('span', { className: 'adm-filtro__nome', textContent: f.rotulo }), seg);
      grupo.setAttribute('aria-label', f.rotulo);
      grade.append(grupo);
    }
    montarFuncionamento();
    montarSeguidores();
    grade.addEventListener('change', (e) => {
      const m = /^sdr-f-(\w+)$/.exec(e.target.name ?? '');
      if (!m || !FILTROS_SDR.some((f) => f.chave === m[1])) return;
      estado.filtros[m[1]] = e.target.value;
      if (m[1] === 'instagram') {
        // A faixa só existe com "Com Instagram". Ao sair desse estado ela é limpa (senão filtraria sem ninguém ver).
        if (e.target.value !== 'com') estado.filtros.seguidores = faixaPadrao();
        sincronizarSeguidores();
      }
      desenhar();
    });

    $('[data-sdr-form]').addEventListener('submit', (e) => {
      e.preventDefault();
      buscar(false);
    });
    $('[data-sdr-mais]').addEventListener('click', () => buscar(true));
    $('[data-sdr-csv]').addEventListener('click', exportarCsv);
    $('[data-sdr-sel-todas]').addEventListener('click', selecionarTodas);
    $('[data-sdr-sel-limpar]').addEventListener('click', () => {
      estado.selecionadas.clear();
      desenhar();
    });
    $('[data-sdr-sel-lista]').addEventListener('click', (ev) => comTrava(ev.currentTarget, criarListaDeLigacoes));
    $('[data-sdr-alternar]').addEventListener('click', () => recolher(!estado.recolhido));
    for (const b of $$('[data-sdr-vista]')) b.addEventListener('click', () => trocarVista(b.dataset.sdrVista));
    aplicarVista();
  }

  /* ───────── funcionamento: a empresa está aberta? (horário lido pela IA; a regra é a mesma do servidor: shared/funcionamento.js) ───────── */
  const func = {};

  function montarFuncionamento() {
    const raiz = $('[data-sdr-funcionamento]');
    const grupo = el('div', { className: 'adm-seg adm-seg--5', role: 'radiogroup' });
    grupo.setAttribute('aria-label', 'Funcionamento');
    for (const f of FILTROS_FUNCIONAMENTO) {
      const id = `sdr-func-${f.id}`;
      grupo.append(el('input', { type: 'radio', name: 'sdr-funcionamento', value: f.id, id, checked: f.id === estado.filtros.funcionamento }), el('label', { htmlFor: id, textContent: f.rotulo }));
    }
    func.radios = grupo;
    func.sem = el('input', { type: 'checkbox', name: 'semHorario' });
    func.semRotulo = el('label', { className: 'adm-check' }, func.sem, el('span', {}, 'Incluir quem não tem horário achado ', el('small', { textContent: 'a pesquisa nem sempre encontra o horário; sem marcar, essas empresas ficam de fora (feriados não entram na conta)' })));
    raiz.append(
      el('div', { className: 'adm-funcionamento__topo' }, el('span', { className: 'adm-filtro__nome', textContent: 'Funcionamento' }), el('small', { className: 'adm-pequeno', textContent: 'no fim de semana nem todo comércio abre' })),
      grupo,
      func.semRotulo,
    );
    grupo.addEventListener('change', (e) => {
      if (e.target.name !== 'sdr-funcionamento') return;
      estado.filtros.funcionamento = e.target.value;
      sincronizarFuncionamento();
      desenhar();
    });
    func.sem.addEventListener('change', () => {
      estado.filtros.semHorario = func.sem.checked;
      desenhar();
    });
    sincronizarFuncionamento();
  }

  function sincronizarFuncionamento() {
    for (const r of func.radios.querySelectorAll('input')) r.checked = r.value === estado.filtros.funcionamento;
    func.sem.checked = estado.filtros.semHorario;
    func.sem.disabled = estado.filtros.funcionamento === 'qualquer';
    func.semRotulo.classList.toggle('adm-check--off', func.sem.disabled);
  }

  /* ───────── busca recolhida: uma faixa com o resumo e uma seta para editar ───────── */
  /** "Com Instagram · até 6k seguidores · sites conferidos": o perfil escolhido, em uma linha. */
  function resumoDoPerfil() {
    const f = estado.filtros;
    const partes = FILTROS_SDR.filter((x) => f[x.chave] !== 'qualquer').map((x) => (f[x.chave] === 'com' ? x.com : x.sem));
    if (faixaAtiva(f.seguidores)) partes.push(`${descreverFaixa(f.seguidores)} seguidores${f.seguidores.semNumero ? ' (inclui sem número)' : ''}`);
    const fn = FILTROS_FUNCIONAMENTO.find((x) => x.id === f.funcionamento);
    if (fn && fn.id !== 'qualquer') partes.push(`${fn.rotulo}${f.semHorario ? ' (inclui sem horário)' : ''}`);
    return partes.length ? partes.join(' · ') : 'Sem filtros de perfil';
  }

  function recolher(sim) {
    estado.recolhido = sim;
    const form = $('[data-sdr-form]');
    const campos = form.elements;
    const segmento = campos.segmento.value.replace(/\s+/g, ' ').trim();
    const local = campos.local.value.replace(/\s+/g, ' ').trim();
    const sub = $('[data-sdr-cab-sub]');
    form.classList.toggle('adm-sdr__form--recolhido', sim);
    $('[data-sdr-form-corpo]').hidden = sim;
    $('[data-sdr-alternar]').setAttribute('aria-expanded', String(!sim));
    $('[data-sdr-cab-titulo]').textContent = sim && (segmento || local) ? [segmento, local].filter(Boolean).join(' · ') : 'Buscar empresas';
    sub.textContent = sim ? resumoDoPerfil() : '';
    sub.hidden = !sim;
    $('[data-sdr-cab-acao]').textContent = sim ? 'Editar busca' : 'Recolher';
  }

  /* ───────── cartões ou lista ───────── */
  function aplicarVista() {
    for (const b of $$('[data-sdr-vista]')) b.setAttribute('aria-pressed', String(b.dataset.sdrVista === estado.vista));
    $('[data-sdr-lista]').classList.toggle('adm-sdr__lista--linhas', estado.vista === 'lista');
  }

  function trocarVista(vista) {
    if (!['cartoes', 'lista'].includes(vista) || vista === estado.vista) return;
    estado.vista = vista;
    try {
      localStorage.setItem(CHAVE_VISTA, vista);
    } catch {
      /* sem armazenamento: vale só nesta sessão */
    }
    aplicarVista();
    desenhar();
  }

  /* ───────── faixa de seguidores (régua + campos digitáveis + atalhos) ───────── */
  const seg = {};

  function montarSeguidores() {
    const raiz = $('[data-sdr-seguidores]');
    seg.raiz = raiz;
    const regua = (nome, rotulo) => el('input', { type: 'range', min: 0, max: 100, step: 1, className: `adm-faixa__${nome}` });
    seg.rMin = regua('min');
    seg.rMax = regua('max');
    seg.rMin.value = 0;
    seg.rMax.value = 100;
    seg.rMin.setAttribute('aria-label', 'Mínimo de seguidores (régua)');
    seg.rMax.setAttribute('aria-label', 'Máximo de seguidores (régua)');
    seg.faixa = el('div', { className: 'adm-faixa' }, el('div', { className: 'adm-faixa__trilho' }), el('div', { className: 'adm-faixa__cheio' }), seg.rMin, seg.rMax);
    const marcas = el('div', { className: 'adm-faixa__marcas', ariaHidden: 'true' }, ...MARCAS_REGUA.map(([p, t]) => {
      const m = el('span', { textContent: t });
      m.style.left = `${p}%`;
      return m;
    }));
    marcas.setAttribute('aria-hidden', 'true');

    const campo = (rotulo, dica, nome) => {
      const input = el('input', { type: 'text', name: nome, placeholder: dica, autocomplete: 'off', inputMode: 'text', maxLength: 14 });
      input.setAttribute('autocapitalize', 'none');
      input.spellcheck = false;
      return { input, rotulo: el('label', { className: 'adm-campo' }, el('span', { textContent: rotulo }), input) };
    };
    const de = campo('De', 'ex.: 500', 'segMin');
    const ate = campo('Até', 'ex.: 5k ou 50 mil', 'segMax');
    seg.tMin = de.input;
    seg.tMax = ate.input;
    seg.limpar = el('button', { type: 'button', className: 'adm-btn adm-btn--fantasma adm-btn--mini', textContent: 'Limpar' });
    seg.presets = PRESETS_SEGUIDORES.map(([rotulo, min, max]) => {
      const b = el('button', { type: 'button', className: 'adm-pilula', textContent: rotulo });
      b.addEventListener('click', () => {
        const ativo = estado.filtros.seguidores.min === min && estado.filtros.seguidores.max === max;
        definirFaixa(ativo ? { min: null, max: null } : { min, max }, 'atalho');
      });
      return b;
    });
    seg.resumo = el('output', { className: 'adm-seguidores__resumo' });
    seg.erro = el('p', { className: 'adm-erro', role: 'alert' });
    seg.sem = el('input', { type: 'checkbox', name: 'segSemNumero' });
    const semRotulo = el('label', { className: 'adm-check' }, seg.sem, el('span', {}, 'Incluir quem tem Instagram mas sem número de seguidores achado ', el('small', { textContent: 'a pesquisa nem sempre encontra o número; sem marcar, essas empresas ficam de fora da faixa' })));
    seg.semRotulo = semRotulo;

    raiz.append(
      el('div', { className: 'adm-seguidores__topo' }, el('span', { className: 'adm-filtro__nome', textContent: 'Seguidores no Instagram' }), seg.resumo),
      seg.faixa,
      marcas,
      el('div', { className: 'adm-seguidores__campos' }, de.rotulo, ate.rotulo, seg.limpar),
      el('div', { className: 'adm-pilulas', role: 'group', ariaLabel: 'Faixas prontas' }, ...seg.presets),
      semRotulo,
      seg.erro,
    );
    raiz.querySelector('[role=group]').setAttribute('aria-label', 'Faixas prontas');

    const daRegua = () => {
      let a = +seg.rMin.value;
      let b = +seg.rMax.value;
      if (a > b) {
        [a, b] = [b, a]; // as duas alças se cruzaram: troca de lugar
        seg.rMin.value = a;
        seg.rMax.value = b;
      }
      definirFaixa({ min: a === 0 ? null : valorDaPosicao(a), max: b === 100 ? null : valorDaPosicao(b) }, 'regua');
    };
    seg.rMin.addEventListener('input', daRegua);
    seg.rMax.addEventListener('input', daRegua);

    const doTexto = () => {
      const min = lerSeguidores(seg.tMin.value);
      const max = lerSeguidores(seg.tMax.value);
      if (min === undefined || max === undefined) return (seg.erro.textContent = 'Digite só números, como 500, 10k, 1,5k ou 50 mil.');
      if (min != null && max != null && min > max) return (seg.erro.textContent = 'O mínimo está maior que o máximo.');
      definirFaixa({ min, max }, 'texto');
    };
    seg.tMin.addEventListener('input', doTexto);
    seg.tMax.addEventListener('input', doTexto);
    for (const t of [seg.tMin, seg.tMax]) {
      t.addEventListener('change', () => {
        // ao sair do campo: se o mínimo ficou maior que o máximo, troca; e arruma o texto ("10000" → "10k")
        const min = lerSeguidores(seg.tMin.value);
        const max = lerSeguidores(seg.tMax.value);
        if (min === undefined || max === undefined) return;
        const [a, b] = min != null && max != null && min > max ? [max, min] : [min, max];
        definirFaixa({ min: a, max: b }, 'ajuste');
      });
    }
    seg.limpar.addEventListener('click', () => definirFaixa({ min: null, max: null }, 'atalho'));
    seg.sem.addEventListener('change', () => {
      estado.filtros.seguidores = { ...estado.filtros.seguidores, semNumero: seg.sem.checked };
      desenhar();
    });
    sincronizarSeguidores();
  }

  function definirFaixa({ min, max }, origem) {
    estado.filtros.seguidores = { ...estado.filtros.seguidores, min, max };
    sincronizarSeguidores(origem);
    desenhar();
  }

  /** Deixa régua, campos, atalhos, resumo e "incluir sem número" coerentes com estado.filtros.seguidores. */
  function sincronizarSeguidores(origem = '') {
    const f = estado.filtros.seguidores;
    seg.raiz.hidden = estado.filtros.instagram !== 'com';
    const posMin = f.min == null ? 0 : posicaoDoValor(f.min);
    const posMax = f.max == null ? 100 : posicaoDoValor(f.max);
    if (origem !== 'regua') {
      seg.rMin.value = posMin;
      seg.rMax.value = posMax;
    }
    seg.rMin.style.zIndex = posMin > 90 ? 3 : 1; // alças juntas no fim: a de baixo continua alcançável
    seg.faixa.style.setProperty('--de', `${seg.rMin.value}%`);
    seg.faixa.style.setProperty('--ate', `${seg.rMax.value}%`);
    if (origem !== 'texto') {
      seg.tMin.value = numeroCurto(f.min);
      seg.tMax.value = numeroCurto(f.max);
    }
    seg.erro.textContent = '';
    seg.resumo.textContent = faixaAtiva(f) ? `${descreverFaixa(f)} seguidores` : 'qualquer quantidade';
    seg.presets.forEach((b, i) => b.setAttribute('aria-pressed', String(f.min === PRESETS_SEGUIDORES[i][1] && f.max === PRESETS_SEGUIDORES[i][2])));
    seg.sem.checked = f.semNumero;
    seg.sem.disabled = !faixaAtiva(f);
    seg.semRotulo.classList.toggle('adm-check--off', seg.sem.disabled);
  }

  /* ───────── estado do servidor (chave do Claude configurada? quanto já gastou hoje?) ───────── */
  async function carregarEstado() {
    try {
      const e = await chamar('/admin/sdr/estado');
      estado.configurado = !!e.ia?.configurado;
      estado.cnpjAtivo = !!e.ia?.cnpj?.ativo;
      mostrarUso(e.ia?.uso, e.ia?.cnpj?.uso);
      aplicarConfigurado();
    } catch (err) {
      if (err instanceof ErroApi && err.status === 401) aoSessaoExpirar();
    }
  }

  function aplicarConfigurado() {
    $('[data-sdr-config]').hidden = estado.configurado;
    $('[data-sdr-buscar]').disabled = !estado.configurado || estado.buscando;
  }

  function mostrarUso(uso, usoCnpj) {
    if (uso) estado.uso = uso;
    if (usoCnpj) estado.usoCnpj = usoCnpj;
    const partes = [];
    if (estado.uso) partes.push(`Buscas de hoje: ${estado.uso.hoje} de ${estado.uso.limite}`);
    if (estado.cnpjAtivo && estado.usoCnpj) partes.push(`Pesquisas de CNPJ: ${estado.usoCnpj.hoje} de ${estado.usoCnpj.limite}`);
    $('[data-sdr-uso]').textContent = partes.join(' · ');
  }

  /* ───────── busca ───────── */
  async function buscar(maisPaginas) {
    if (estado.buscando) return;
    const form = $('[data-sdr-form]');
    const erro = $('[data-sdr-erro]');
    erro.textContent = '';
    let corpo;
    if (maisPaginas) {
      // O perfil (filtros) orienta a pesquisa; a lista "excluir" evita repetir o que já veio.
      corpo = { ...estado.consulta, filtros: { ...estado.filtros }, excluir: [...estado.empresas.values()].map((e) => e.nome).slice(-60), rodada: estado.rodadas + 1 };
    } else {
      const segmento = form.elements.segmento.value.replace(/\s+/g, ' ').trim();
      const local = form.elements.local.value.replace(/\s+/g, ' ').trim();
      if (segmento.length < 2) return falhaCampo(erro, form.elements.segmento, 'Diga o que você procura (ex.: clínica odontológica).');
      if (local.length < 2) return falhaCampo(erro, form.elements.local, 'Diga a região (bairro, cidade ou estado).');
      corpo = { segmento, local, verificarSites: form.elements.verificarSites.checked, fonte: 'ia', filtros: { ...estado.filtros } };
    }

    if (!maisPaginas) {
      recolher(true); // a busca vira uma faixa; o foco vai para a seta (o botão "Buscar" sumiu da tela)
      $('[data-sdr-alternar]').focus({ preventScroll: true });
    }
    ocupado(true, maisPaginas);
    try {
      const r = await chamar('/admin/sdr/buscar', { metodo: 'POST', corpo, tempoMs: 330_000 }); // a pesquisa na web leva de 20 s a ~2 min (se vier vazia, o servidor tenta de novo uma vez)
      if (!maisPaginas) {
        estado.empresas = new Map();
        estado.consulta = { segmento: corpo.segmento, local: corpo.local, verificarSites: corpo.verificarSites, fonte: 'ia' };
        estado.rodadas = 0;
        estado.geracao += 1; // pesquisas de CNPJ da busca anterior param de mexer na tela
        estado.selecionadas = new Set();
        estado.cnpjAndamento = new Set();
      }
      estado.rodadas += 1;
      estado.diagnostico = r.diagnostico ?? null;
      for (const e of r.empresas) estado.empresas.set(e.id, e); // repete id entre rodadas? fica uma só
      estado.mais = estado.rodadas < MAX_PAGINAS && r.podeContinuar;
      mostrarUso(r.uso);
      desenhar();
      if (!maisPaginas) $('[data-sdr-resultados]').scrollIntoView({ block: 'start', behavior: reduzMovimento() ? 'auto' : 'smooth' });
      completarCnpjs(r.empresas.map((e) => estado.empresas.get(e.id)).filter(Boolean)); // sem esperar: a lista já está na tela
    } catch (err) {
      if (err instanceof ErroApi && err.status === 401) return aoSessaoExpirar();
      if (err instanceof ErroApi && err.codigo === 'IA_NAO_CONFIGURADA') {
        estado.configurado = false;
        aplicarConfigurado();
      }
      const msg = err instanceof ErroApi ? err.message : 'Algo deu errado. Tente de novo.';
      if (maisPaginas) $('[data-sdr-vazio]').textContent = msg;
      else {
        recolher(false); // reabre a busca para o erro aparecer e dar para corrigir
        erro.textContent = err.campos ? String(Object.values(err.campos)[0]) : msg;
        desenhar(); // volta a mostrar a busca anterior (ou esconde o painel de resultados)
      }
    } finally {
      ocupado(false, maisPaginas);
    }
  }

  function falhaCampo(erro, campo, mensagem) {
    erro.textContent = mensagem;
    campo.focus();
  }

  function ocupado(sim, maisPaginas) {
    estado.buscando = sim;
    const b = $('[data-sdr-buscar]');
    const mais = $('[data-sdr-mais]');
    b.disabled = sim || !estado.configurado;
    mais.disabled = sim;
    if (maisPaginas) mais.textContent = sim ? 'Buscando…' : 'Carregar mais empresas';
    else b.textContent = sim ? 'Buscando…' : 'Buscar empresas';
    if (sim && !maisPaginas) {
      $('[data-sdr-resultados]').hidden = false;
      $('[data-sdr-resumo]').textContent = 'O Claude está pesquisando na web (Instagram, mapas e diretórios) e conferindo as fontes… pode levar de 1 a 3 minutos.';
      $('[data-sdr-vazio]').textContent = '';
      $('[data-sdr-lista]').replaceChildren();
      $('[data-sdr-mais]').hidden = true;
    }
    $('[data-sdr-resultados]').setAttribute('aria-busy', String(sim));
  }

  /* ───────── CNPJ: 2ª pesquisa só para quem a 1ª não achou (o servidor confere tudo na Receita) ───────── */
  const pedidoCnpj = (e) => ({
    id: e.id,
    nome: cortar(e.nome, 120),
    endereco: cortar(e.endereco, 200),
    site: e.site?.tipo === 'proprio' ? cortar(e.site.url, 300) : undefined,
    instagram: e.instagram?.tem ? cortar(e.instagram.usuario, 40) : undefined,
    telefone: cortar(e.telefone?.texto, 40),
  });

  async function completarCnpjs(empresas) {
    if (!estado.cnpjAtivo || !estado.consulta) return;
    const geracao = estado.geracao;
    const andamento = estado.cnpjAndamento; // o conjunto DESTA busca (uma busca nova cria outro)
    const fila = empresas.filter((e) => e.registro?.status === 'sem-registro' && !andamento.has(e.id));
    if (!fila.length) return;
    for (const e of fila) andamento.add(e.id);
    desenhar();
    const local = estado.consulta.local;
    for (let i = 0; i < fila.length; i += LOTE_CNPJ) {
      const lote = fila.slice(i, i + LOTE_CNPJ);
      try {
        const r = await chamar('/admin/sdr/cnpj', { metodo: 'POST', corpo: { local, empresas: lote.map(pedidoCnpj) }, tempoMs: 240_000 });
        if (geracao !== estado.geracao) return;
        for (const e of lote) {
          const atual = estado.empresas.get(e.id);
          if (atual && r.registros?.[e.id]) atual.registro = r.registros[e.id];
        }
        mostrarUso(null, r.uso);
      } catch (err) {
        if (geracao !== estado.geracao) return;
        if (err instanceof ErroApi && err.status === 401) return aoSessaoExpirar();
        if (err instanceof ErroApi && err.codigo === 'CNPJ_BUSCA_DESLIGADA') estado.cnpjAtivo = false;
        else avisar(`Não deu para procurar o CNPJ agora: ${textoDoErro(err)}`, 'erro');
        for (const e of fila.slice(i)) andamento.delete(e.id); // o resto do lote não será pesquisado: volta o botão manual
        desenhar();
        return;
      } finally {
        for (const e of lote) andamento.delete(e.id);
      }
      if (geracao === estado.geracao) desenhar();
    }
  }

  /* ───────── resultados ───────── */
  const filtradas = () => [...estado.empresas.values()].filter((e) => passaFiltros(e, estado.filtros));

  function desenhar() {
    $('[data-sdr-resultados]').hidden = !estado.consulta;
    if (!estado.consulta) return;
    const todas = [...estado.empresas.values()];
    const lista = filtradas();
    const parciais = lista.filter((e) => e.verificacao === 'parcial' && e.site.tipo === 'proprio').length;
    // Quantas ficaram de fora só porque a pesquisa não achou o número de seguidores (o usuário pode querer incluí-las).
    const f = estado.filtros;
    const semNumero = faixaAtiva(f.seguidores) && !f.seguidores.semNumero ? todas.filter((e) => passaFiltros(e, { ...f, seguidores: { ...f.seguidores, semNumero: true } }) && !passaFiltros(e, f)).length : 0;
    // O mesmo para o horário de funcionamento: quem ficou de fora só porque a pesquisa não achou o horário.
    const semHorario = f.funcionamento !== 'qualquer' && !f.semHorario ? todas.filter((e) => passaFiltros(e, { ...f, semHorario: true }) && !passaFiltros(e, f)).length : 0;
    const procurando = estado.cnpjAndamento.size;
    $('[data-sdr-resumo]').textContent = `${lista.length} de ${todas.length} ${todas.length === 1 ? 'empresa combina' : 'empresas combinam'} com os filtros${parciais ? ` · ${parciais} com site não verificado` : ''}${semNumero ? ` · ${semNumero} com Instagram sem número de seguidores (fora da faixa)` : ''}${semHorario ? ` · ${semHorario} sem horário achado (fora do filtro de funcionamento)` : ''}${procurando ? ` · procurando o CNPJ de ${procurando} ${procurando === 1 ? 'empresa' : 'empresas'}…` : ''}`;
    const d = estado.diagnostico;
    const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
    $('[data-sdr-vazio]').textContent = !todas.length
      ? `O Claude pesquisou${d?.ampliada ? ' duas vezes' : ''} e não achou empresas com fonte confiável para essa busca${d?.semFonte ? ` (${plural(d.semFonte, 'descartada por não ter fonte verificável', 'descartadas por não terem fonte verificável')})` : ''}. Tente um bairro ou uma cidade específica, ou um termo mais comum do segmento.`
      : !lista.length
        ? `Achamos ${plural(todas.length, 'empresa', 'empresas')}, mas nenhuma combina com os filtros atuais.`
        : '';
    desenharSaidas(todas, lista, semNumero, semHorario);
    $('[data-sdr-lista]').replaceChildren(...lista.map((e) => (estado.vista === 'lista' ? linhaEmpresa(e) : cartaoEmpresa(e))));
    $('[data-sdr-csv]').disabled = !lista.length;
    pintarSelecao(lista);
    const mais = $('[data-sdr-mais]');
    mais.hidden = !estado.mais;
    mais.disabled = false;
    mais.textContent = 'Carregar mais empresas';
  }

  /** Sem resultado na tela: botões de um toque para sair do beco (nunca deixa a pessoa olhando uma lista vazia). */
  function desenharSaidas(todas, lista, semNumero, semHorario) {
    const caixa = $('[data-sdr-vazio-acoes]');
    const botoes = [];
    const botao = (texto, aoClicar, primario = false) => {
      const b = el('button', { className: `adm-btn ${primario ? 'adm-btn--laranja' : 'adm-btn--fantasma'} adm-btn--mini`, type: 'button', textContent: texto });
      b.addEventListener('click', aoClicar);
      botoes.push(b);
    };
    if (!todas.length) {
      botao('Tentar de novo', () => buscar(false), true);
    } else if (!lista.length) {
      if (semNumero) botao(`Incluir os ${semNumero} sem número de seguidores`, incluirSemNumero, true);
      if (semHorario) botao(`Incluir os ${semHorario} sem horário achado`, incluirSemHorario, !semNumero);
      botao('Limpar os filtros', limparFiltros, !semNumero && !semHorario); // "Carregar mais empresas" já fica logo abaixo da lista
    }
    caixa.replaceChildren(...botoes);
    caixa.hidden = !botoes.length;
  }

  function incluirSemNumero() {
    estado.filtros.seguidores = { ...estado.filtros.seguidores, semNumero: true };
    sincronizarSeguidores();
    desenhar();
  }

  function incluirSemHorario() {
    estado.filtros.semHorario = true;
    sincronizarFuncionamento();
    desenhar();
  }

  function limparFiltros() {
    estado.filtros = filtrosPadrao();
    for (const r of $$('[data-sdr-filtros] input[type="radio"]')) r.checked = r.value === 'qualquer';
    sincronizarFuncionamento();
    sincronizarSeguidores();
    desenhar();
  }

  /* ───────── lista de ligações: selecionar empresas → salvar no CRM (Primeiro contato) → discador ───────── */
  const lerContato = (e) => {
    const lead = empresaParaLead(e);
    return { lead, motivo: motivoSemLigacaoDoCliente(lead) };
  };

  /** As selecionadas que estão na tela agora (os filtros escondem algumas; o que não se vê não entra na lista). */
  const selecionadasVisiveis = (lista = filtradas()) => lista.filter((e) => estado.selecionadas.has(e.id));

  function pintarSelecao(lista) {
    const barra = $('[data-sdr-selecao]');
    barra.hidden = !ligacao || !discador || !lista.length;
    if (barra.hidden) return;
    const n = selecionadasVisiveis(lista).length;
    const escondidas = estado.selecionadas.size - n;
    $('[data-sdr-sel-txt]').textContent = n ? `${n} ${n === 1 ? 'empresa selecionada' : 'empresas selecionadas'}${escondidas > 0 ? ` (+${escondidas} escondida${escondidas === 1 ? '' : 's'} pelos filtros, fora da lista)` : ''}` : 'Marque as empresas para ligar em sequência.';
    $('[data-sdr-sel-lista]').disabled = !n;
    $('[data-sdr-sel-limpar]').disabled = !estado.selecionadas.size;
  }

  function selecionarTodas() {
    const candidatas = filtradas().filter((e) => !lerContato(e).motivo);
    for (const e of candidatas.slice(0, DISCADOR.maxItens)) estado.selecionadas.add(e.id);
    if (candidatas.length > DISCADOR.maxItens) avisar(`Uma lista tem no máximo ${DISCADOR.maxItens} contatos: marquei os ${DISCADOR.maxItens} primeiros.`);
    else if (!candidatas.length) avisar('Nenhuma empresa da tela tem telefone brasileiro que dê para ligar.', 'erro');
    desenhar();
  }

  function caixaSelecao(e) {
    const { motivo } = lerContato(e);
    const caixa = el('input', { type: 'checkbox', checked: estado.selecionadas.has(e.id), disabled: !!motivo });
    caixa.setAttribute('aria-label', `Escolher ${e.nome} para a lista de ligações`);
    caixa.addEventListener('change', () => {
      if (caixa.checked) estado.selecionadas.add(e.id);
      else estado.selecionadas.delete(e.id);
      pintarSelecao(filtradas());
    });
    const rotulo = el('label', { className: 'adm-emp__sel', title: motivo ?? 'Escolher para a lista de ligações' }, caixa);
    return rotulo;
  }

  async function criarListaDeLigacoes() {
    if (discador.aberto()) return avisar('Já existe uma lista de ligações aberta. Termine ou feche ela antes de criar outra.', 'erro');
    const escolhidas = selecionadasVisiveis().filter((e) => !lerContato(e).motivo).slice(0, DISCADOR.maxItens);
    if (!escolhidas.length) return;
    const ok = await confirmar({
      titulo: `Criar lista com ${escolhidas.length} ${escolhidas.length === 1 ? 'empresa' : 'empresas'}?`,
      texto: 'As empresas serão salvas no CRM na etapa “Primeiro contato” (quem já está no CRM continua onde está) e a lista liga para uma de cada vez.',
      ok: 'Criar lista',
    });
    if (!ok) return;
    const contatos = [];
    let novas = 0;
    let falhas = 0;
    for (let i = 0; i < escolhidas.length; i += 50) {
      const bloco = escolhidas.slice(i, i + 50);
      let r;
      try {
        r = await chamar('/admin/sdr/salvar-lote', { metodo: 'POST', corpo: { empresas: bloco.map(empresaParaLead) }, tempoMs: 60_000 });
      } catch (err) {
        falhaAcao(err);
        falhas += bloco.length;
        continue;
      }
      bloco.forEach((e, n) => {
        const salvo = r.leads?.[n];
        if (!salvo?.leadId) {
          falhas += 1;
          return;
        }
        if (!salvo.jaExistia) novas += 1;
        estado.acoes.set(e.id, { ...estado.acoes.get(e.id), leadId: salvo.leadId });
        const lead = empresaParaLead(e);
        contatos.push({ chave: e.id, leadId: salvo.leadId, nome: e.nome, sub: e.categoria ?? '', whatsapp: lead.whatsapp ?? '', telefone: lead.telefone ?? '' });
      });
    }
    if (!contatos.length) return avisar('Não consegui salvar as empresas no CRM, então a lista não foi criada.', 'erro');
    avisar(`${novas} ${novas === 1 ? 'empresa salva' : 'empresas salvas'} no CRM como Primeiro contato${contatos.length - novas ? ` · ${contatos.length - novas} já estavam lá` : ''}${falhas ? ` · ${falhas} não puderam ser salvas e ficaram fora da lista` : ''}.`, falhas ? 'erro' : 'ok');
    estado.selecionadas.clear();
    desenhar();
    discador.abrir({ titulo: `${estado.consulta.segmento} · ${estado.consulta.local}`, subtitulo: 'Busca do SDR', contatos });
  }

  /** Links das páginas em que a IA se baseou (só http/https, abrem em outra aba sem passar a origem). */
  function fontesDaEmpresa(urls) {
    const links = urls.filter(urlSegura).map((u, i) => {
      let rotulo = `Fonte ${i + 1}`;
      try { rotulo = new URL(u).hostname.replace(/^www\./, ''); } catch { /* mantém "Fonte n" */ }
      return el('a', { href: u, target: '_blank', rel: 'noopener noreferrer', textContent: rotulo });
    });
    return el('p', { className: 'adm-emp__fontes' }, el('span', { textContent: 'Fontes: ' }), ...links.flatMap((a, i) => (i ? [', ', a] : [a])));
  }

  /** Quadradinho de status: rótulo pequeno em cima, valor embaixo, cor pelo estado (tem / não tem / incerto / atenção). */
  function bloco(rotulo, valor, tipo, { href, titulo, larga = false } = {}) {
    const v = href && urlSegura(href)
      ? el('a', { className: 'adm-bloco__valor', href, target: '_blank', rel: 'noopener noreferrer', textContent: valor })
      : el('span', { className: 'adm-bloco__valor', textContent: valor });
    const b = el('div', { className: `adm-bloco adm-bloco--${tipo}${larga ? ' adm-bloco--larga' : ''}` }, el('span', { className: 'adm-bloco__rotulo', textContent: rotulo }), v);
    if (titulo) b.title = titulo;
    return b;
  }

  const SITUACAO_OK = /^ativa$/i;
  const GOOGLE_BLOCO = {
    on: ['ON', 'tem', 'A empresa tem ficha no Google (Google Meu Negócio): aparece quando pesquisam por ela'],
    off: ['OFF', 'nao', 'O Claude procurou o nome da empresa com a cidade e não achou ficha no Google (Google Meu Negócio)'],
    desconhecido: ['?', 'meio', 'Não deu para conferir se a empresa tem ficha no Google'],
  };

  /** Bloco "Empresa": CNPJ + razão social + situação + sócios, ou "Empresa sem registro" (com a saída de procurar de novo). */
  function blocoRegistro(e) {
    const reg = e.registro;
    if (!reg) return null;
    if (reg.status !== 'ok' && estado.cnpjAndamento.has(e.id)) {
      const caixa = el('div', { className: 'adm-reg adm-reg--vazio adm-reg--procurando', role: 'status' }, el('span', { className: 'adm-reg__titulo', textContent: 'Empresa' }), el('strong', { textContent: 'Procurando o CNPJ em cadastros públicos…' }));
      caixa.append(el('small', { className: 'adm-pequeno', textContent: 'Leva de 30 s a 2 min. Você pode continuar usando a lista.' }));
      return caixa;
    }
    if (reg.status === 'sem-registro') {
      const caixa = el('div', { className: 'adm-reg adm-reg--vazio', title: 'Não encontramos um CNPJ para esta empresa. Ela pode ter registro, mas ele não apareceu na pesquisa.' }, el('span', { className: 'adm-reg__titulo', textContent: 'Empresa' }), el('strong', { textContent: 'Empresa sem registro' }));
      if (estado.cnpjAtivo) {
        const b = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Procurar o CNPJ' });
        b.title = 'A IA pesquisa o CNPJ na web (rodapé do site, cadastros públicos) e a Receita confere. Conta nas pesquisas de CNPJ do dia.';
        b.addEventListener('click', () => comTrava(b, () => completarCnpjs([e])));
        caixa.append(b);
      }
      return caixa;
    }
    if (reg.status !== 'ok') return el('div', { className: 'adm-reg adm-reg--vazio' }, el('span', { className: 'adm-reg__titulo', textContent: 'Empresa' }), el('strong', { textContent: 'Registro não consultado agora' }));

    const cnpjTexto = formatarCnpj(reg.cnpj);
    const copia = el('button', { className: 'adm-reg__copiar', type: 'button', textContent: 'Copiar' });
    copia.setAttribute('aria-label', `Copiar CNPJ ${cnpjTexto}`);
    copia.addEventListener('click', () => copiar(cnpjTexto, copia, 'Copiado!'));
    const situacao = reg.situacao ? el('span', { className: `adm-reg__situacao ${SITUACAO_OK.test(reg.situacao) ? 'adm-reg__situacao--ok' : 'adm-reg__situacao--alerta'}`, textContent: reg.situacao }) : null;
    const socios = reg.socios?.length
      ? el('p', { className: 'adm-reg__socios' }, el('span', { textContent: reg.socios.length === 1 ? 'Sócio: ' : 'Sócios: ' }), ...reg.socios.flatMap((so, i) => [...(i ? ['; '] : []), el('b', { textContent: so.nome }), ...(so.qualificacao ? [` (${so.qualificacao})`] : [])]))
      : el('p', { className: 'adm-reg__socios adm-pequeno', textContent: 'Sócios não informados na Receita (empresa individual/MEI).' });
    return el(
      'div', { className: 'adm-reg' },
      el('span', { className: 'adm-reg__titulo', textContent: 'Empresa' }),
      el('div', { className: 'adm-reg__linha' }, el('strong', { className: 'adm-reg__cnpj', textContent: cnpjTexto }), copia, ...(situacao ? [situacao] : [])),
      ...(reg.razaoSocial ? [el('p', { className: 'adm-reg__razao', textContent: reg.razaoSocial })] : []),
      ...(reg.confianca === 'media' ? [el('p', { className: 'adm-reg__aviso', textContent: 'Confira: o nome do CNPJ não parece o da empresa (pode ser o nome do dono ou de quem fez o site).' })] : []),
      ...(reg.municipio ? [el('p', { className: 'adm-reg__local adm-pequeno', textContent: `${[reg.bairro, reg.municipio && reg.uf ? `${reg.municipio}/${reg.uf}` : reg.municipio].filter(Boolean).join(' · ')}${reg.matriz === true ? ' · matriz' : reg.matriz === false ? ' · filial' : ''}${{ site: ' · CNPJ do site da empresa', busca: ' · achado na pesquisa de CNPJ', ia: ' · achado na pesquisa' }[reg.fonte] ?? ''}` })] : []),
      socios,
    );
  }

  const falhaAcao = (err) => {
    if (err instanceof ErroApi && err.status === 401) return aoSessaoExpirar();
    const msg = {
      WHATSAPP_DESCONECTADO: 'O WhatsApp não está conectado. Conecte na aba Suporte (leia o QR code) e tente de novo.',
      SEM_WHATSAPP: 'Este número não tem WhatsApp.',
    }[err.codigo] ?? textoDoErro(err);
    avisar(msg, 'erro');
  };

  async function abordar(e, lead, botao) {
    try {
      const r = await chamar('/admin/sdr/abordar', { metodo: 'POST', corpo: { empresa: lead }, tempoMs: 30_000 });
      estado.acoes.set(e.id, { ...estado.acoes.get(e.id), abordado: true, leadId: r.leadId, chatId: r.chatId ?? `${lead.whatsapp}-s` });
      avisar(r.enviada ? `Mensagem enviada: “${r.texto}”` : 'Esta empresa já tinha sido abordada antes. Nada foi enviado de novo.');
      desenhar();
    } catch (err) {
      falhaAcao(err);
      botao.disabled = false;
    }
  }

  async function salvarNoCrm(e, lead, { silencioso = false } = {}) {
    try {
      const r = await chamar('/admin/sdr/salvar', { metodo: 'POST', corpo: { empresa: lead } });
      estado.acoes.set(e.id, { ...estado.acoes.get(e.id), leadId: r.lead.id });
      if (!silencioso) avisar(r.jaExistia ? 'Este contato já estava no CRM.' : 'Salvo no CRM (Primeiro contato).');
      desenhar();
      return r.lead.id;
    } catch (err) {
      falhaAcao(err);
      return null;
    }
  }

  /**
   * Ligar para a empresa: o contato é guardado no CRM primeiro (idempotente: se já estiver lá, reaproveita) e a ligação é feita
   * para o CLIENTE do CRM, cujo telefone o servidor escolhe. Assim a ligação e o resultado ficam no histórico do cliente.
   */
  function botaoLigar(e, lead) {
    const b = el('button', { className: 'adm-btn adm-btn--laranja adm-btn--mini adm-btn--ligar', type: 'button', textContent: 'Ligar', 'data-rastro': 'Ligar para a empresa' });
    const motivo = motivoSemLigacaoDoCliente(lead);
    b.setAttribute('aria-disabled', motivo ? 'true' : 'false');
    b.title = motivo ?? 'Salva no CRM e liga pelo painel';
    const iniciar = ligarParaCliente({
      ligacao,
      cliente: () => ({ ...lead, nome: e.nome }),
      antes: async () => estado.acoes.get(e.id)?.leadId ?? salvarNoCrm(e, lead, { silencioso: true }),
    });
    b.addEventListener('click', () => comTrava(b, iniciar));
    return b;
  }

  /** Os pedaços de uma empresa (status, contato e botões), usados tanto no cartão quanto na linha da lista. */
  function partesDaEmpresa(e) {
    const ig = e.instagram.tem
      ? bloco('Instagram', `@${e.instagram.usuario}${e.instagram.seguidores != null ? ` · ${formatarSeguidores(e.instagram.seguidores)}` : ' · nº de seguidores não achado'}`, 'tem', { href: e.instagram.url, titulo: { site: 'Encontrado dentro do site da empresa', ia: 'Encontrado pelo Claude na web: confira nas fontes' }[e.instagram.fonte] ?? 'Encontrado na pesquisa' })
      : bloco('Instagram', 'Não encontrado', 'nao', { titulo: 'O Claude não encontrou Instagram na web nem no site' });
    const site = e.site.tipo === 'proprio'
      ? bloco('Site', 'Site próprio', e.verificacao === 'parcial' ? 'meio' : 'tem', { href: e.site.url, titulo: e.verificacao === 'parcial' ? 'Não conseguimos abrir o site: Instagram e WhatsApp podem existir lá dentro' : e.site.url })
      : bloco('Site', SITE_ROTULO[e.site.tipo] ?? 'Sem site', 'nao');
    const zap = e.whatsapp.tem
      ? bloco('WhatsApp', e.whatsapp.nivel === 'confirmado' ? 'Confirmado' : 'Provável (celular)', e.whatsapp.nivel === 'confirmado' ? 'tem' : 'meio', { titulo: e.whatsapp.nivel === 'provavel' ? 'Número de celular: provavelmente tem WhatsApp, mas não é confirmado' : 'Link ou número de WhatsApp encontrado' })
      : bloco('WhatsApp', 'Sem WhatsApp', 'nao');
    const g = GOOGLE_BLOCO[e.google?.status] ?? GOOGLE_BLOCO.desconhecido;
    const google = bloco('Google Meu Negócio', g[0], g[1], { href: e.google?.url, titulo: g[2] });

    const fn = descreverFuncionamento(e.horarios ?? null, new Date());
    const funcionamento = bloco('Funcionamento', fn.texto, { aberta: 'tem', fechada: 'nao', desconhecido: 'meio' }[fn.tipo], {
      larga: true,
      titulo: resumoDaSemana(e.horarios) || 'A pesquisa não achou o horário de funcionamento: confirme ao ligar. Feriados não são considerados.',
    });
    const semana = e.horarios ? el('p', { className: 'adm-emp__semana adm-pequeno', textContent: `Horário: ${resumoDaSemana(e.horarios)}` }) : null;

    const acoes = el('div', { className: 'adm-emp__acoes' });
    const lead = empresaParaLead(e);
    const feito = estado.acoes.get(e.id) ?? {};
    const eu = usuario();
    if (e.whatsapp.tem && lead.whatsapp) {
      // Clicar no número NÃO abre o wa.me: o servidor manda "Olá, bom dia! Tudo bem?" pelo WhatsApp conectado na aba Suporte.
      const zap = el('button', { className: 'adm-btn adm-btn--laranja adm-btn--mini', type: 'button', textContent: feito.abordado ? 'Mensagem enviada ✓' : `Enviar “Olá” · ${formatarTelefoneBr(lead.whatsapp)}` });
      zap.title = 'Envia uma saudação (bom dia/boa tarde/boa noite + “Tudo bem?”) pelo WhatsApp conectado no sistema';
      zap.disabled = !!feito.abordado;
      zap.addEventListener('click', () => comTrava(zap, () => abordar(e, lead, zap)));
      acoes.append(zap);
      if (feito.abordado && podeAcessar(eu, 'suporte') && feito.chatId) {
        const ver = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Abrir conversa' });
        ver.addEventListener('click', () => irPara('suporte', { chat: feito.chatId }));
        acoes.append(ver);
      }
    }
    if (ligacao && (lead.telefone || lead.whatsapp)) acoes.append(botaoLigar(e, lead));
    if (podeAcessar(eu, 'crm')) {
      if (feito.leadId) {
        const ver = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Ver no CRM' });
        ver.addEventListener('click', () => irPara('crm', { lead: feito.leadId }));
        acoes.append(ver);
      } else {
        const guardar = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Salvar no CRM' });
        guardar.addEventListener('click', () => comTrava(guardar, () => salvarNoCrm(e, lead)));
        acoes.append(guardar);
      }
    }
    if (e.telefone?.texto) {
      const copia = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Copiar telefone' });
      copia.addEventListener('click', () => copiar(e.telefone.texto, copia, 'Telefone copiado!'));
      acoes.append(copia);
    }

    const nota = e.nota == null ? null : el('span', { className: 'adm-emp__nota', textContent: `★ ${fNota.format(e.nota)}${e.avaliacoes != null ? ` · ${e.avaliacoes.toLocaleString('pt-BR')} avaliações` : ''}` });
    const telefone = e.telefone?.texto && /^\d{8,15}$/.test(e.telefone.digitos ?? '')
      ? el('a', { className: 'adm-emp__tel', href: `tel:+${e.telefone.digitos}`, textContent: e.telefone.texto })
      : el('span', { className: 'adm-pequeno', textContent: e.telefone?.texto ?? 'Sem telefone encontrado' });

    return { ig, site, zap, google, funcionamento, semana, acoes, nota, telefone };
  }

  function cartaoEmpresa(e) {
    const { ig, site, zap, google, funcionamento, semana, acoes, nota, telefone } = partesDaEmpresa(e);
    return el(
      'li',
      { className: 'adm-item adm-emp' },
      el('div', { className: 'adm-emp__topo' }, ...(ligacao && discador ? [caixaSelecao(e)] : []), el('h3', { className: 'adm-emp__nome', textContent: e.nome }), ...(nota ? [nota] : [])),
      el('p', { className: 'adm-pequeno', textContent: [e.categoria, e.endereco].filter(Boolean).join(' · ') }),
      el('div', { className: 'adm-blocos' }, ig, site, zap, google, funcionamento),
      ...(semana ? [semana] : []),
      ...[blocoRegistro(e)].filter(Boolean),
      ...(e.observacao ? [el('p', { className: 'adm-emp__obs', textContent: e.observacao })] : []),
      ...(e.evidencias?.length ? [fontesDaEmpresa(e.evidencias)] : []),
      el('div', { className: 'adm-emp__contato' }, telefone, acoes),
    );
  }

  /** Uma linha compacta por empresa; CNPJ/sócios, observação e fontes ficam em "Detalhes". */
  function linhaEmpresa(e) {
    const { ig, site, zap, google, funcionamento, semana, acoes, nota, telefone } = partesDaEmpresa(e);
    const detalhes = [semana, blocoRegistro(e), e.observacao ? el('p', { className: 'adm-emp__obs', textContent: e.observacao }) : null, e.evidencias?.length ? fontesDaEmpresa(e.evidencias) : null].filter(Boolean);
    return el(
      'li',
      { className: 'adm-item adm-emp adm-emp--linha' },
      el(
        'div',
        { className: 'adm-emp__id' },
        el('div', { className: 'adm-emp__topo' }, ...(ligacao && discador ? [caixaSelecao(e)] : []), el('h3', { className: 'adm-emp__nome', textContent: e.nome }), ...(nota ? [nota] : [])),
        el('p', { className: 'adm-pequeno', textContent: [e.categoria, e.endereco].filter(Boolean).join(' · ') }),
      ),
      el('div', { className: 'adm-blocos adm-blocos--linha' }, ig, site, zap, google, funcionamento),
      el('div', { className: 'adm-emp__contato' }, telefone, acoes),
      ...(detalhes.length ? [el('details', { className: 'adm-emp__mais' }, el('summary', { textContent: 'Detalhes: empresa, observações e fontes' }), ...detalhes)] : []),
    );
  }

  /* ───────── exportar CSV (só o que está filtrado na tela) ───────── */
  // Planilhas executam texto que começa com = + - @ como fórmula: um nome de empresa malicioso viraria ataque. Neutralizamos.
  const celula = (v) => {
    let t = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
    return /[";\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };

  function exportarCsv() {
    const lista = filtradas();
    if (!lista.length) return;
    const agoraCsv = new Date();
    const cab = ['Empresa', 'Categoria', 'Endereço', 'Telefone', 'WhatsApp', 'Tipo de WhatsApp', 'Instagram', 'Seguidores', 'Site próprio', 'Verificação do site', 'Google Meu Negócio', 'Funcionamento', 'Horários da semana', 'CNPJ', 'Razão social', 'Situação do CNPJ', 'Sócios', 'Observação', 'Fontes'];
    const linhas = lista.map((e) => [e.nome, e.categoria, e.endereco, e.telefone?.texto, e.whatsapp.tem ? e.whatsapp.link : '', e.whatsapp.tem ? WHATS_ROTULO[e.whatsapp.nivel] : '', e.instagram.tem ? e.instagram.url : '', e.instagram.seguidores, e.site.tipo === 'proprio' ? e.site.url : '', e.verificacao === 'parcial' && e.site.tipo === 'proprio' ? 'parcial' : 'completa', { on: 'ON', off: 'OFF' }[e.google?.status] ?? 'não verificado', descreverFuncionamento(e.horarios ?? null, agoraCsv).texto, resumoDaSemana(e.horarios), e.registro?.status === 'ok' ? formatarCnpj(e.registro.cnpj) : e.registro ? 'Empresa sem registro' : '', e.registro?.razaoSocial, e.registro?.situacao, (e.registro?.socios ?? []).map((so) => so.nome).join(' | '), e.observacao, (e.evidencias ?? []).join(' ')]);
    const texto = `﻿${[cab, ...linhas].map((l) => l.map(celula).join(';')).join('\r\n')}\r\n`; // BOM + ";" = abre certo no Excel em português
    const url = URL.createObjectURL(new Blob([texto], { type: 'text/csv;charset=utf-8' }));
    const slug = `${estado.consulta.segmento}-${estado.consulta.local}`.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);
    const a = el('a', { href: url, download: `sdr-${slug || 'busca'}-${new Date().toISOString().slice(0, 10)}.csv` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  return {
    /** Chamado sempre que a seção SDR é aberta. */
    abrir() {
      montar();
      carregarEstado();
    },
  };
}
