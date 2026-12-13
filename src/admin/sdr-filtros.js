// SDR: painel de filtros (presença digital, funcionamento, seguidores do Instagram e avaliações do Google).
// Fica entre a busca e os resultados: vale na hora para as empresas já carregadas (shared/sdr.js é a regra, a mesma do servidor)
// e orienta a pesquisa do Claude nas próximas buscas. Só texto digitado/escolhido entra aqui; nada de terceiros.
import { FILTROS_FUNCIONAMENTO } from '../../shared/funcionamento.js';
import { FILTROS_SDR, descreverFaixa, faixaAtiva, faixaPadrao, filtrosPadrao, formatarSeguidores, lerAvaliacoes, lerSeguidores } from '../../shared/sdr.js';
import { $, $$, el } from './dom.js';

// Régua de seguidores em escala logarítmica: 0 … 100 → "sem mínimo" … 1 milhão ("sem máximo" na ponta). Cada passo ≈ 15%.
const PRESETS_SEGUIDORES = [['Até 1k', null, 1000], ['1k a 10k', 1000, 10_000], ['10k a 50k', 10_000, 50_000], ['50k a 200k', 50_000, 200_000], ['200k ou mais', 200_000, null]];
const PRESETS_AVALIACOES = [['Até 10', null, 10], ['10 a 50', 10, 50], ['50 a 200', 50, 200], ['200 a 1k', 200, 1000], ['1k ou mais', 1000, null]];
const MARCAS_REGUA = [[0, '0'], [50, '1k'], [66.7, '10k'], [83.3, '100k'], [100, '1M+']];
const valorDaPosicao = (p) => {
  if (p <= 0) return 0;
  const n = 10 ** ((p * 6) / 100);
  const passo = 10 ** (Math.floor(Math.log10(n)) - 1); // 2 algarismos significativos: 1.234 → 1.200
  return Math.round(Math.round(n / passo) * passo);
};
const posicaoDoValor = (n) => (n <= 1 ? 0 : Math.min(100, Math.round((Math.log10(n) / 6) * 100)));
const numeroCurto = (n) => (n == null ? '' : n < 1000 ? String(n) : formatarSeguidores(n));

/** Um grupo do painel: título, uma linha de explicação e o conteúdo. */
const cabecalhoDoGrupo = (raiz, titulo, dica) => raiz.append(el('h3', { className: 'adm-grupo__titulo', textContent: titulo }), el('p', { className: 'adm-grupo__dica', textContent: dica }));

/**
 * Faixa "de … até …" (régua opcional + campos digitáveis + atalhos + "incluir quem não tem o número").
 * `ler()` devolve a faixa atual; `gravar(faixa)` guarda a nova e redesenha. Só números: o texto vira inteiro por `lerNumero`.
 */
function criarFaixa({ raiz, titulo, dica, unidade, presets, lerNumero, exemploMax, regua = null, textoSem, ler, gravar }) {
  cabecalhoDoGrupo(raiz, titulo, dica);
  const w = {};
  w.resumo = el('output', { className: 'adm-grupo__resumo' });
  const partes = [w.resumo];

  if (regua) {
    const slider = () => el('input', { type: 'range', min: 0, max: 100, step: 1 });
    w.rMin = slider();
    w.rMax = slider();
    w.rMin.value = 0;
    w.rMax.value = 100;
    w.rMin.setAttribute('aria-label', `Mínimo de ${unidade} (régua)`);
    w.rMax.setAttribute('aria-label', `Máximo de ${unidade} (régua)`);
    w.faixa = el('div', { className: 'adm-faixa' }, el('div', { className: 'adm-faixa__trilho' }), el('div', { className: 'adm-faixa__cheio' }), w.rMin, w.rMax);
    const marcas = el('div', { className: 'adm-faixa__marcas' }, ...regua.marcas.map(([p, t]) => {
      const m = el('span', { textContent: t });
      m.style.left = `${p}%`;
      return m;
    }));
    marcas.setAttribute('aria-hidden', 'true');
    partes.push(w.faixa, marcas);
    const daRegua = () => {
      let a = +w.rMin.value;
      let b = +w.rMax.value;
      if (a > b) {
        [a, b] = [b, a]; // as duas alças se cruzaram: troca de lugar
        w.rMin.value = a;
        w.rMax.value = b;
      }
      definir({ min: a === 0 ? null : regua.valorDaPosicao(a), max: b === 100 ? null : regua.valorDaPosicao(b) }, 'regua');
    };
    w.rMin.addEventListener('input', daRegua);
    w.rMax.addEventListener('input', daRegua);
  }

  const campo = (rotulo, dicaCampo) => {
    const input = el('input', { type: 'text', placeholder: dicaCampo, autocomplete: 'off', inputMode: 'text', maxLength: 14 });
    input.setAttribute('autocapitalize', 'none');
    input.spellcheck = false;
    return { input, rotulo: el('label', { className: 'adm-campo' }, el('span', { textContent: rotulo }), input) };
  };
  const de = campo('De', 'ex.: 50');
  const ate = campo('Até', exemploMax);
  w.tMin = de.input;
  w.tMax = ate.input;
  w.tMin.setAttribute('aria-label', `Mínimo de ${unidade}`);
  w.tMax.setAttribute('aria-label', `Máximo de ${unidade}`);
  w.limpar = el('button', { type: 'button', className: 'adm-btn adm-btn--fantasma adm-btn--mini', textContent: 'Limpar' });
  w.presets = presets.map(([rotulo, min, max]) => {
    const b = el('button', { type: 'button', className: 'adm-pilula', textContent: rotulo });
    b.addEventListener('click', () => {
      const f = ler();
      definir(f.min === min && f.max === max ? { min: null, max: null } : { min, max }, 'atalho');
    });
    return b;
  });
  w.erro = el('p', { className: 'adm-erro', role: 'alert' });
  w.sem = el('input', { type: 'checkbox' });
  w.semRotulo = el('label', { className: 'adm-check' }, w.sem, el('span', {}, `${textoSem.titulo} `, el('small', { textContent: textoSem.dica })));
  const grupoPilulas = el('div', { className: 'adm-pilulas', role: 'group' }, ...w.presets);
  grupoPilulas.setAttribute('aria-label', 'Faixas prontas');
  partes.push(el('div', { className: 'adm-faixa-campos' }, de.rotulo, ate.rotulo, w.limpar), grupoPilulas, w.semRotulo, w.erro);
  raiz.append(...partes);

  const doTexto = () => {
    const min = lerNumero(w.tMin.value);
    const max = lerNumero(w.tMax.value);
    if (min === undefined || max === undefined) return (w.erro.textContent = 'Digite só números, como 50, 500, 1,5k ou 2 mil.');
    if (min != null && max != null && min > max) return (w.erro.textContent = 'O mínimo está maior que o máximo.');
    definir({ min, max }, 'texto');
  };
  for (const t of [w.tMin, w.tMax]) {
    t.addEventListener('input', doTexto);
    t.addEventListener('change', () => {
      // ao sair do campo: se o mínimo ficou maior que o máximo, troca; e arruma o texto ("10000" → "10k")
      const min = lerNumero(w.tMin.value);
      const max = lerNumero(w.tMax.value);
      if (min === undefined || max === undefined) return;
      const [a, b] = min != null && max != null && min > max ? [max, min] : [min, max];
      definir({ min: a, max: b }, 'ajuste');
    });
  }
  w.limpar.addEventListener('click', () => definir({ min: null, max: null }, 'atalho'));
  w.sem.addEventListener('change', () => gravar({ ...ler(), semNumero: w.sem.checked }));

  function definir({ min, max }, origem) {
    gravar({ ...ler(), min, max }, origem);
  }

  /** Deixa régua, campos, atalhos, resumo e "incluir quem não tem o número" coerentes com a faixa guardada. */
  w.sincronizar = (origem = '') => {
    const f = ler();
    if (regua) {
      const posMin = f.min == null ? 0 : regua.posicaoDoValor(f.min);
      const posMax = f.max == null ? 100 : regua.posicaoDoValor(f.max);
      if (origem !== 'regua') {
        w.rMin.value = posMin;
        w.rMax.value = posMax;
      }
      w.rMin.style.zIndex = posMin > 90 ? 3 : 1; // alças juntas no fim: a de baixo continua alcançável
      w.faixa.style.setProperty('--de', `${w.rMin.value}%`);
      w.faixa.style.setProperty('--ate', `${w.rMax.value}%`);
    }
    if (origem !== 'texto') {
      w.tMin.value = numeroCurto(f.min);
      w.tMax.value = numeroCurto(f.max);
    }
    w.erro.textContent = '';
    w.resumo.textContent = faixaAtiva(f) ? `${descreverFaixa(f)} ${unidade}` : 'qualquer quantidade';
    w.presets.forEach((b, i) => b.setAttribute('aria-pressed', String(f.min === presets[i][1] && f.max === presets[i][2])));
    w.sem.checked = f.semNumero;
    w.sem.disabled = !faixaAtiva(f);
    w.semRotulo.classList.toggle('adm-check--off', w.sem.disabled);
  };
  return w;
}

/**
 * O painel inteiro. `aoMudar()` é chamado a cada alteração (a tela redesenha a lista).
 * O objeto de filtros é sempre o mesmo formato de `filtrosPadrao()` (shared/sdr.js), e é o que vai ao servidor.
 */
export function criarPainelFiltros({ aoMudar }) {
  let filtros = filtrosPadrao();
  let montado = false;
  let aberto = false;
  const p = {};

  const mudou = (origem = '') => {
    sincronizar(origem);
    aoMudar();
  };

  /* ── presença digital: Instagram, site próprio e WhatsApp ── */
  function montarPresenca(raiz) {
    cabecalhoDoGrupo(raiz, 'Presença digital', 'Quem tem (ou não tem) cada canal.');
    for (const f of FILTROS_SDR) {
      const seg = el('div', { className: 'adm-seg', role: 'radiogroup' });
      seg.setAttribute('aria-label', f.rotulo);
      for (const [valor, rotulo] of [['qualquer', 'Tanto faz'], ['com', f.com], ['sem', f.sem]]) {
        const id = `sdr-${f.chave}-${valor}`;
        seg.append(el('input', { type: 'radio', name: `sdr-f-${f.chave}`, value: valor, id, checked: valor === 'qualquer' }), el('label', { htmlFor: id, textContent: rotulo }));
      }
      raiz.append(el('div', { className: 'adm-filtro' }, el('span', { className: 'adm-filtro__nome', textContent: f.rotulo }), seg));
    }
    raiz.addEventListener('change', (e) => {
      const m = /^sdr-f-(\w+)$/.exec(e.target.name ?? '');
      if (!m || !FILTROS_SDR.some((f) => f.chave === m[1])) return;
      filtros[m[1]] = e.target.value;
      // A faixa de seguidores só existe com "Com Instagram". Ao sair desse estado ela é limpa (senão filtraria sem ninguém ver).
      if (m[1] === 'instagram' && e.target.value !== 'com') filtros.seguidores = faixaPadrao();
      mudou();
    });
  }

  /* ── funcionamento: a empresa está aberta? (horário lido pela IA; regra em shared/funcionamento.js) ── */
  function montarFuncionamento(raiz) {
    cabecalhoDoGrupo(raiz, 'Funcionamento', 'No fim de semana nem todo comércio abre.');
    const grupo = el('div', { className: 'adm-sdr__opcoes', role: 'radiogroup' });
    grupo.setAttribute('aria-label', 'Funcionamento');
    for (const f of FILTROS_FUNCIONAMENTO) {
      const id = `sdr-func-${f.id}`;
      grupo.append(el('input', { type: 'radio', name: 'sdr-funcionamento', value: f.id, id, checked: f.id === filtros.funcionamento }), el('label', { htmlFor: id, textContent: f.rotulo }));
    }
    p.func = { radios: grupo, sem: el('input', { type: 'checkbox' }) };
    p.func.semRotulo = el('label', { className: 'adm-check' }, p.func.sem, el('span', {}, 'Incluir quem não tem horário achado ', el('small', { textContent: 'a pesquisa nem sempre encontra o horário; sem marcar, essas empresas ficam de fora (feriados não entram na conta)' })));
    raiz.append(grupo, p.func.semRotulo);
    grupo.addEventListener('change', (e) => {
      if (e.target.name !== 'sdr-funcionamento') return;
      filtros.funcionamento = e.target.value;
      mudou();
    });
    p.func.sem.addEventListener('change', () => {
      filtros.semHorario = p.func.sem.checked;
      mudou();
    });
  }

  function sincronizarFuncionamento() {
    for (const r of p.func.radios.querySelectorAll('input')) r.checked = r.value === filtros.funcionamento;
    p.func.sem.checked = filtros.semHorario;
    p.func.sem.disabled = filtros.funcionamento === 'qualquer';
    p.func.semRotulo.classList.toggle('adm-check--off', p.func.sem.disabled);
  }

  /* ── seguidores (só com "Com Instagram") e avaliações do Google ── */
  function montarFaixas(raizSeg, raizAval) {
    p.seg = criarFaixa({
      raiz: raizSeg,
      titulo: 'Seguidores no Instagram',
      dica: 'Vale só para quem tem Instagram.',
      unidade: 'seguidores',
      presets: PRESETS_SEGUIDORES,
      lerNumero: lerSeguidores,
      exemploMax: 'ex.: 5k',
      regua: { marcas: MARCAS_REGUA, valorDaPosicao, posicaoDoValor },
      textoSem: { titulo: 'Incluir quem tem Instagram mas sem número de seguidores achado', dica: 'a pesquisa nem sempre encontra o número; sem marcar, essas empresas ficam de fora da faixa' },
      ler: () => filtros.seguidores,
      gravar: (f, origem) => {
        filtros.seguidores = f;
        mudou(origem);
      },
    });
    p.seg.aviso = el('p', { className: 'adm-grupo__aviso', textContent: 'Escolha “Com Instagram” em Presença digital para filtrar por seguidores.' });
    raizSeg.append(p.seg.aviso);
    p.segRaiz = raizSeg;

    p.aval = criarFaixa({
      raiz: raizAval,
      titulo: 'Avaliações no Google',
      dica: 'Avaliações da ficha no Google Meu Negócio.',
      unidade: 'avaliações',
      presets: PRESETS_AVALIACOES,
      lerNumero: lerAvaliacoes,
      exemploMax: 'ex.: 200',
      textoSem: { titulo: 'Incluir quem não tem avaliações achadas', dica: 'sem ficha no Google, ou ficha que a pesquisa não conseguiu ler; sem marcar, essas empresas ficam de fora da faixa' },
      ler: () => filtros.avaliacoes,
      gravar: (f, origem) => {
        filtros.avaliacoes = f;
        mudou(origem);
      },
    });
  }

  /* ── cabeçalho do painel (resumo + quantos filtros ativos + abrir/fechar) ── */
  function alternar(abrir) {
    aberto = abrir;
    $('[data-sdr-filtros-corpo]').hidden = !abrir;
    $('[data-sdr-filtros-alternar]').setAttribute('aria-expanded', String(abrir));
    $('[data-sdr-filtros-acao]').textContent = abrir ? 'Recolher' : 'Abrir filtros';
  }

  function atualizarCabecalho() {
    const n = quantosAtivos();
    const selo = $('[data-sdr-filtros-n]');
    selo.hidden = n === 0;
    selo.textContent = `${n} ${n === 1 ? 'ativo' : 'ativos'}`;
    $('[data-sdr-filtros-resumo]').textContent = resumo() || 'Sem filtros: todas as empresas aparecem';
    $('[data-sdr-filtros-limpar]').disabled = n === 0;
  }

  function sincronizar(origem = '') {
    sincronizarFuncionamento();
    const comInstagram = filtros.instagram === 'com';
    p.segRaiz.classList.toggle('adm-grupo--off', !comInstagram);
    p.segRaiz.inert = !comInstagram; // desligado: nada de foco nem clique até escolher "Com Instagram"
    p.seg.aviso.hidden = comInstagram;
    p.seg.sincronizar(origem);
    p.aval.sincronizar(origem);
    for (const r of $$('input[type="radio"]', p.presenca)) r.checked = r.value === filtros[/^sdr-f-(\w+)$/.exec(r.name)[1]];
    atualizarCabecalho();
  }

  /** Quantos grupos de filtro estão ligados (cada faixa conta uma vez). */
  function quantosAtivos() {
    return FILTROS_SDR.filter((f) => filtros[f.chave] !== 'qualquer').length + (faixaAtiva(filtros.seguidores) ? 1 : 0) + (faixaAtiva(filtros.avaliacoes) ? 1 : 0) + (filtros.funcionamento !== 'qualquer' ? 1 : 0);
  }

  /** "Com Instagram · 10k a 50k seguidores · Aberta agora": o perfil escolhido, em uma linha (vazio se não há filtro). */
  function resumo() {
    const partes = FILTROS_SDR.filter((x) => filtros[x.chave] !== 'qualquer').map((x) => (filtros[x.chave] === 'com' ? x.com : x.sem));
    if (faixaAtiva(filtros.seguidores)) partes.push(`${descreverFaixa(filtros.seguidores)} seguidores`);
    if (faixaAtiva(filtros.avaliacoes)) partes.push(`${descreverFaixa(filtros.avaliacoes)} avaliações no Google`);
    const fn = FILTROS_FUNCIONAMENTO.find((x) => x.id === filtros.funcionamento);
    if (fn && fn.id !== 'qualquer') partes.push(fn.rotulo);
    return partes.join(' · ');
  }

  return {
    /** O objeto de filtros atual (mesmo formato de shared/sdr.js). Troca a cada "limpar": não guarde a referência. */
    get filtros() {
      return filtros;
    },
    resumo,
    quantosAtivos,
    montar() {
      if (montado) return;
      montado = true;
      p.presenca = $('[data-sdr-presenca]');
      montarPresenca(p.presenca);
      montarFuncionamento($('[data-sdr-funcionamento]'));
      montarFaixas($('[data-sdr-seguidores]'), $('[data-sdr-avaliacoes]'));
      $('[data-sdr-filtros-alternar]').addEventListener('click', () => alternar(!aberto));
      $('[data-sdr-filtros-limpar]').addEventListener('click', () => this.limpar());
      $('[data-sdr-filtros-fechar]').addEventListener('click', () => {
        alternar(false);
        const res = $('[data-sdr-resultados]');
        if (!res.hidden) res.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      });
      alternar(false);
      sincronizar();
    },
    limpar() {
      filtros = filtrosPadrao();
      mudou();
    },
    /** "Incluir os N sem número": liga o "incluir quem não tem" da faixa de seguidores ou de avaliações. */
    incluirSemNumero(chave) {
      if (chave !== 'seguidores' && chave !== 'avaliacoes') return;
      filtros[chave] = { ...filtros[chave], semNumero: true };
      mudou();
    },
    incluirSemHorario() {
      filtros.semHorario = true;
      mudou();
    },
    /** Abre o painel (ex.: quando a lista está vazia por causa dos filtros). */
    abrir() {
      alternar(true);
    },
  };
}
