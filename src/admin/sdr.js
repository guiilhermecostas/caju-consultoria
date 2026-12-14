// SDR: busca de empresas por região (Claude + pesquisa na web, Google Maps pelo Apify, ou os dois juntos) com filtros de Instagram, site próprio e WhatsApp.
// Todo texto que veio da IA ou de sites de terceiros entra no DOM por textContent; links só se forem http(s).
// Os filtros rodam aqui, na hora, sobre as empresas já carregadas (a regra é a mesma do servidor: shared/sdr.js).
import { podeAcessar } from '../../shared/acesso.js';
import { DISCADOR } from '../../shared/discador.js';
import { descreverFuncionamento, resumoDaSemana } from '../../shared/funcionamento.js';
import { SEGMENTOS_SUGERIDOS, ficaramDeFora, formatarCnpj, formatarSeguidores, passaFiltros } from '../../shared/sdr.js';
import { ErroApi, chamar } from '../lib/http.js';
import { $, $$, copiar, el, urlSegura } from './dom.js';
import { ligarParaCliente, motivoSemLigacaoDoCliente } from './ligacao-cliente.js';
import { baixarCsv, nomeSeguro } from './csv.js';
import { criarPainelFiltros } from './sdr-filtros.js';
import './sdr.css';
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
const FONTES = ['ia', 'maps']; // Claude + web · Google Maps (Apify)
const CHAVE_FONTES = 'caju_sdr_fontes'; // só a escolha de onde buscar (nada de dados) fica neste navegador
const lerFontes = () => {
  try {
    const l = JSON.parse(localStorage.getItem(CHAVE_FONTES) ?? 'null');
    const ok = Array.isArray(l) ? FONTES.filter((f) => l.includes(f)) : [];
    return ok.length ? ok : ['ia'];
  } catch {
    return ['ia']; // navegação privada / armazenamento bloqueado / valor corrompido
  }
};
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
export function empresaParaLead(e, busca = null) {
  const zap = /wa\.me\/(\d{10,15})/.exec(e.whatsapp?.link ?? '')?.[1];
  const reg = e.registro?.status === 'ok' ? e.registro : null;
  const socios = (reg?.socios ?? []).slice(0, 12).map((so) => ({ nome: cortar(so.nome, 120), ...(so.qualificacao ? { qualificacao: cortar(so.qualificacao, 80) } : {}) })).filter((so) => so.nome);
  const campos = {
    nome: cortar(e.nome, 160),
    categoria: cortar(e.categoria, 120),
    endereco: cortar(e.endereco, 300),
    whatsapp: e.whatsapp?.tem ? zap : undefined,
    telefone: cortar(e.telefone?.texto, 40),
    email: typeof e.email === 'string' && e.email.length <= 254 ? e.email : undefined, // o servidor já conferiu o formato ao ler do site
    instagram: e.instagram?.tem ? e.instagram.usuario : undefined,
    seguidores: Number.isInteger(e.instagram?.seguidores) ? e.instagram.seguidores : undefined,
    site: e.site?.tipo === 'proprio' && (e.site.url ?? '').length <= 300 ? e.site.url : undefined,
    cnpj: reg?.cnpj,
    razaoSocial: cortar(reg?.razaoSocial, 200),
    socios: socios.length ? socios : undefined,
    googleStatus: ['on', 'off', 'desconhecido'].includes(e.google?.status) ? e.google.status : undefined,
    // Para os KPIs: o nicho e a região que a pessoa explorou nesta busca e o tamanho da empresa no Google.
    nicho: cortar(busca?.segmento, 80),
    regiao: cortar(busca?.local, 100),
    avaliacoes: Number.isInteger(e.avaliacoes) && e.avaliacoes >= 0 ? e.avaliacoes : undefined,
    nota: typeof e.nota === 'number' && e.nota >= 0 && e.nota <= 5 ? e.nota : undefined,
  };
  return Object.fromEntries(Object.entries(campos).filter(([, v]) => v !== undefined));
}

export function criarSdr({ aoSessaoExpirar, usuario = () => null, irPara = () => {}, ligacao = null, discador = null }) {
  const estado = { empresas: new Map(), acoes: new Map(), mais: false, consulta: null, buscando: false, rodadas: 0, diagnostico: null, disponiveis: { ia: true, maps: true }, estadoCarregado: false, fontes: lerFontes(), falhas: [], usoMaps: null, mapsPorBusca: 0, recolhido: false, vista: lerVista(), geracao: 0, selecionadas: new Set(), ocultas: [], cnpjAtivo: false, cnpjAndamento: new Set(), uso: null, usoCnpj: null };
  let montado = false;
  const painel = criarPainelFiltros({ aoMudar: () => desenhar() });
  const leadDe = (e) => empresaParaLead(e, estado.consulta); // leva o nicho e a região desta busca (base dos KPIs)

  /* ───────── montagem (uma vez) ───────── */
  function montar() {
    if (montado) return;
    montado = true;
    $('[data-sdr-segmentos]').replaceChildren(...SEGMENTOS_SUGERIDOS.map((s) => el('option', { value: s })));

    painel.montar();

    $('[data-sdr-form]').addEventListener('submit', (e) => {
      e.preventDefault();
      buscar(false);
    });
    $('[data-sdr-mais]').addEventListener('click', () => buscar(true));
    for (const c of $$('[data-sdr-fonte] input')) c.addEventListener('change', aoMudarFonte);
    aplicarFontes();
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

  /* ───────── busca recolhida: uma faixa com o resumo e uma seta para editar ───────── */
  function recolher(sim) {
    estado.recolhido = sim;
    const form = $('[data-sdr-form]');
    const campos = form.elements;
    const segmento = campos.segmento.value.replace(/\s+/g, ' ').trim();
    const local = campos.local.value.replace(/\s+/g, ' ').trim();
    form.classList.toggle('adm-sdr__form--recolhido', sim);
    $('[data-sdr-form-corpo]').hidden = sim;
    $('[data-sdr-alternar]').setAttribute('aria-expanded', String(!sim));
    $('[data-sdr-cab-titulo]').textContent = sim && (segmento || local) ? [segmento, local].filter(Boolean).join(' · ') : 'Buscar empresas';
    $('[data-sdr-cab-sub]').hidden = sim; // recolhida, a faixa só mostra "segmento · local"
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

  /* ───────── estado do servidor (quais fontes estão configuradas? quanto já gastou hoje?) ───────── */
  async function carregarEstado() {
    try {
      const e = await chamar('/admin/sdr/estado');
      estado.disponiveis = { ia: !!e.ia?.configurado, maps: !!e.maps?.configurado };
      estado.estadoCarregado = true;
      estado.mapsPorBusca = e.maps?.porBusca ?? 0;
      estado.cnpjAtivo = !!e.ia?.cnpj?.ativo;
      mostrarUso(e.ia?.uso, e.ia?.cnpj?.uso, e.maps?.uso);
      aplicarFontes();
    } catch (err) {
      if (err instanceof ErroApi && err.status === 401) aoSessaoExpirar();
    }
  }

  /** As fontes que valem agora: as escolhidas que o servidor tem configuradas. */
  const fontesAtivas = () => FONTES.filter((f) => estado.fontes.includes(f) && estado.disponiveis[f]);

  const AVISO_FONTE = { ia: 'Ainda não ativada no servidor (falta a ANTHROPIC_API_KEY).', maps: 'Ainda não ativada no servidor (falta o APIFY_API_TOKEN).' };
  const CAMPO_FONTE = { ia: 'fonteIa', maps: 'fonteMaps' };

  function aoMudarFonte(ev) {
    const form = $('[data-sdr-form]');
    const marcadas = FONTES.filter((f) => form.elements[CAMPO_FONTE[f]].checked && estado.disponiveis[f]);
    if (!marcadas.length) {
      ev.target.checked = true; // sempre fica ao menos uma
      $('[data-sdr-fontes-dica]').textContent = 'Deixe pelo menos uma fonte ligada.';
      return;
    }
    estado.fontes = marcadas;
    try {
      localStorage.setItem(CHAVE_FONTES, JSON.stringify(marcadas));
    } catch {
      /* armazenamento bloqueado: a escolha vale só nesta tela */
    }
    aplicarFontes();
  }

  /** Marca/desmarca as chaves, explica as que o servidor não tem e mostra a dica da combinação escolhida. */
  function aplicarFontes() {
    if (estado.estadoCarregado && !fontesAtivas().length) { // só depois de saber o que o servidor tem (senão apagava a escolha guardada)
      const primeira = FONTES.find((f) => estado.disponiveis[f]);
      if (primeira) estado.fontes = [primeira]; // a escolha guardada não existe mais no servidor: usa a que existe
    }
    const form = $('[data-sdr-form]');
    const ativas = fontesAtivas();
    for (const f of FONTES) {
      const campo = form.elements[CAMPO_FONTE[f]];
      const rotulo = campo.closest('[data-sdr-fonte]');
      const aviso = $('[data-sdr-fonte-aviso]', rotulo);
      campo.checked = ativas.includes(f);
      campo.disabled = !estado.disponiveis[f] || estado.buscando;
      rotulo.classList.toggle('adm-fonte--off', !estado.disponiveis[f]);
      aviso.hidden = estado.disponiveis[f];
      aviso.textContent = estado.disponiveis[f] ? '' : AVISO_FONTE[f];
    }
    $('[data-sdr-fontes-dica]').textContent = ativas.length === 2
      ? 'As duas juntas: a mesma empresa vira uma ficha só, com o melhor de cada fonte (Maps: telefone, nota, avaliações e horário; Claude: Instagram, seguidores e WhatsApp).'
      : ativas[0] === 'maps'
        ? 'Só o Google Maps: o Instagram quase nunca aparece no Maps. Para achar Instagram e seguidores, ligue também o Claude.'
        : '';
    $('[data-sdr-config]').hidden = FONTES.some((f) => estado.disponiveis[f]);
    $('[data-sdr-buscar]').disabled = !ativas.length || estado.buscando;
  }

  function mostrarUso(uso, usoCnpj, usoMaps) {
    if (uso) estado.uso = uso;
    if (usoCnpj) estado.usoCnpj = usoCnpj;
    if (usoMaps) estado.usoMaps = usoMaps;
    const partes = [];
    if (estado.uso && estado.disponiveis.ia) partes.push(`Buscas com o Claude hoje: ${estado.uso.hoje} de ${estado.uso.limite}`);
    if (estado.usoMaps && estado.disponiveis.maps) partes.push(`Buscas no Maps hoje: ${estado.usoMaps.hoje} de ${estado.usoMaps.limite}`);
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
      corpo = { ...estado.consulta, filtros: structuredClone(painel.filtros), excluir: [...estado.empresas.values()].map((e) => e.nome).concat(estado.ocultas).slice(-60), rodada: estado.rodadas + 1 }; // as que já estão no CRM também não se repetem
    } else {
      const segmento = form.elements.segmento.value.replace(/\s+/g, ' ').trim();
      const local = form.elements.local.value.replace(/\s+/g, ' ').trim();
      if (segmento.length < 2) return falhaCampo(erro, form.elements.segmento, 'Diga o que você procura (ex.: clínica odontológica).');
      if (local.length < 2) return falhaCampo(erro, form.elements.local, 'Diga a região (bairro, cidade ou estado).');
      if (!fontesAtivas().length) return falhaCampo(erro, form.elements.segmento, 'Nenhuma fonte de busca está ativa no servidor. Veja o aviso acima.');
      corpo = { segmento, local, verificarSites: form.elements.verificarSites.checked, fontes: fontesAtivas(), filtros: structuredClone(painel.filtros) };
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
        estado.consulta = { segmento: corpo.segmento, local: corpo.local, verificarSites: corpo.verificarSites, fontes: corpo.fontes };
        estado.rodadas = 0;
        estado.geracao += 1; // pesquisas de CNPJ da busca anterior param de mexer na tela
        estado.selecionadas = new Set();
        estado.cnpjAndamento = new Set();
        estado.ocultas = [];
      }
      estado.falhas = r.falhas ?? []; // fonte que falhou enquanto a outra deu certo
      estado.rodadas += 1;
      estado.diagnostico = r.diagnostico ?? null;
      for (const e of r.empresas) estado.empresas.set(e.id, e); // repete id entre rodadas? fica uma só
      estado.ocultas = [...new Set([...estado.ocultas, ...(r.ocultas ?? [])])]; // quem já é cliente do CRM: o servidor tirou da lista
      estado.mais = estado.rodadas < MAX_PAGINAS && r.podeContinuar;
      mostrarUso(r.uso, null, r.usoMaps);
      desenhar();
      if (!maisPaginas) $('[data-sdr-resultados]').scrollIntoView({ block: 'start', behavior: reduzMovimento() ? 'auto' : 'smooth' });
      completarCnpjs(r.empresas.map((e) => estado.empresas.get(e.id)).filter(Boolean)); // sem esperar: a lista já está na tela
    } catch (err) {
      if (err instanceof ErroApi && err.status === 401) return aoSessaoExpirar();
      if (err instanceof ErroApi && (err.codigo === 'IA_NAO_CONFIGURADA' || err.codigo === 'MAPS_NAO_CONFIGURADO')) {
        estado.disponiveis[err.codigo === 'IA_NAO_CONFIGURADA' ? 'ia' : 'maps'] = false;
        aplicarFontes();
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
    b.disabled = sim || !fontesAtivas().length;
    mais.disabled = sim;
    if (maisPaginas) mais.textContent = sim ? 'Buscando…' : 'Carregar mais empresas';
    else b.textContent = sim ? 'Buscando…' : 'Buscar empresas';
    if (sim && !maisPaginas) {
      $('[data-sdr-resultados]').hidden = false;
      const f = fontesAtivas();
      $('[data-sdr-resumo]').textContent = f.length === 2
        ? 'O Claude e o Google Maps estão pesquisando ao mesmo tempo e juntando as fichas… pode levar de 1 a 3 minutos.'
        : f[0] === 'maps'
          ? 'Buscando no Google Maps (Apify)… leva cerca de 30 segundos.'
          : 'O Claude está pesquisando na web (Instagram, mapas e diretórios) e conferindo as fontes… pode levar de 1 a 3 minutos.';
      $('[data-sdr-vazio]').textContent = '';
      $('[data-sdr-lista]').replaceChildren();
      $('[data-sdr-mais]').hidden = true;
    }
    $('[data-sdr-resultados]').setAttribute('aria-busy', String(sim));
    aplicarFontes(); // as chaves de fonte travam enquanto busca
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
  const filtradas = () => [...estado.empresas.values()].filter((e) => passaFiltros(e, painel.filtros));

  const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

  function desenhar() {
    $('[data-sdr-resultados]').hidden = !estado.consulta;
    if (!estado.consulta) return;
    const todas = [...estado.empresas.values()];
    const lista = filtradas();
    const f = painel.filtros;
    const parciais = lista.filter((e) => e.verificacao === 'parcial' && e.site.tipo === 'proprio').length;
    // Quem ficou de fora SÓ porque a pesquisa não achou um dado (seguidores, avaliações, horário): a pessoa pode querer incluir.
    const fora = ficaramDeFora(todas, f);
    const procurando = estado.cnpjAndamento.size;
    $('[data-sdr-filtros-contagem]').textContent = `${lista.length} de ${todas.length} ${todas.length === 1 ? 'empresa' : 'empresas'} na lista`; // o painel de filtros mostra o efeito sem precisar rolar
    $('[data-sdr-filtros-fechar]').textContent = 'Ver resultados';

    // Resumo: o número grande é o que está na tela; o resto é contexto.
    const filtrando = lista.length !== todas.length;
    $('[data-sdr-resumo]').replaceChildren(el('strong', { textContent: plural(lista.length, 'empresa', 'empresas') }), el('span', { textContent: filtrando ? ` de ${todas.length} achadas, de acordo com os filtros` : todas.length ? ' achadas' : '' }));

    const notas = [];
    const nota = (texto, acao) => notas.push({ texto, acao });
    if (fora.seguidores) nota(`${plural(fora.seguidores, 'empresa com Instagram sem número de seguidores ficou', 'empresas com Instagram sem número de seguidores ficaram')} fora da faixa.`, ['Incluir', () => painel.incluirSemNumero('seguidores')]);
    if (fora.avaliacoes) nota(`${plural(fora.avaliacoes, 'empresa sem avaliações achadas no Google ficou', 'empresas sem avaliações achadas no Google ficaram')} fora da faixa.`, ['Incluir', () => painel.incluirSemNumero('avaliacoes')]);
    if (fora.horario) nota(`${plural(fora.horario, 'empresa sem horário achado ficou', 'empresas sem horário achado ficaram')} fora do filtro de funcionamento.`, ['Incluir', () => painel.incluirSemHorario()]);
    if (parciais) nota(`${plural(parciais, 'empresa com site não verificado', 'empresas com site não verificado')}: Instagram e WhatsApp podem existir dentro dele.`);
    if (estado.ocultas.length) nota(`${plural(estado.ocultas.length, 'empresa que já está no CRM foi ocultada', 'empresas que já estão no CRM foram ocultadas')}: assim você não contata o mesmo cliente duas vezes.`);
    for (const falha of estado.falhas) nota(`${NOME_FONTE[falha.fonte] ?? 'Uma fonte'} não respondeu: ${falha.mensagem} A lista abaixo vem só da outra fonte.`);
    const soMaps = estado.consulta.fontes?.length === 1 && estado.consulta.fontes[0] === 'maps';
    if (soMaps && todas.length && todas.filter((e) => !e.instagram.tem).length * 2 >= todas.length) nota('O Google Maps quase nunca mostra o Instagram da empresa. Para achar Instagram e seguidores, busque de novo com o Claude ligado.');
    if (procurando) nota(`Procurando o CNPJ de ${plural(procurando, 'empresa', 'empresas')}…`);
    const caixaNotas = $('[data-sdr-notas]');
    caixaNotas.hidden = !notas.length;
    caixaNotas.replaceChildren(
      ...notas.map(({ texto, acao }) => {
        const li = el('li', {}, el('span', { textContent: texto }));
        if (acao) {
          const b = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: acao[0] });
          b.addEventListener('click', acao[1]);
          li.append(b);
        }
        return li;
      }),
    );

    const d = estado.diagnostico;
    const comIa = !estado.consulta.fontes || estado.consulta.fontes.includes('ia');
    $('[data-sdr-fonte-aviso-res]').textContent = comIa
      ? 'Parte destes dados foi lida da web por uma IA. Abra as fontes e confirme o contato antes de abordar.'
      : 'Estes dados vêm do Google Maps (via Apify), não de uma IA. Mesmo assim, confirme o contato antes de abordar.';
    $('[data-sdr-vazio]').textContent = !todas.length && estado.ocultas.length
      ? `Achamos ${plural(estado.ocultas.length, 'empresa', 'empresas')}, mas ${estado.ocultas.length === 1 ? 'ela já está' : 'todas já estão'} no CRM e ${estado.ocultas.length === 1 ? 'foi ocultada' : 'foram ocultadas'}. Use “Carregar mais empresas” para procurar em outros bairros ou tente outra região.`
      : !todas.length && !comIa
      ? `O Google Maps não trouxe empresas para essa busca${d?.maps?.fechadas ? ` (${plural(d.maps.fechadas, 'fechada', 'fechadas')})` : ''}. Tente um bairro ou uma cidade específica, ou um termo mais comum do segmento.`
      : !todas.length
      ? `${d?.maps ? 'O Claude e o Google Maps pesquisaram' : 'O Claude pesquisou'}${d?.ampliada ? ' duas vezes' : ''} e não acharam empresas com fonte confiável para essa busca${d?.semFonte ? ` (${plural(d.semFonte, 'descartada por não ter fonte verificável', 'descartadas por não terem fonte verificável')})` : ''}. Tente um bairro ou uma cidade específica, ou um termo mais comum do segmento.`
      : !lista.length
        ? `Achamos ${plural(todas.length, 'empresa', 'empresas')}, mas nenhuma combina com os filtros atuais.`
        : '';
    desenharSaidas(todas, lista);
    $('[data-sdr-lista]').replaceChildren(...lista.map((e) => (estado.vista === 'lista' ? linhaEmpresa(e) : cartaoEmpresa(e))));
    $('[data-sdr-csv]').disabled = !lista.length;
    pintarSelecao(lista);
    const mais = $('[data-sdr-mais]');
    mais.hidden = !estado.mais;
    mais.disabled = false;
    mais.textContent = 'Carregar mais empresas';
  }

  /** Sem resultado na tela: botões de um toque para sair do beco (nunca deixa a pessoa olhando uma lista vazia). */
  function desenharSaidas(todas, lista) {
    const caixa = $('[data-sdr-vazio-acoes]');
    const botoes = [];
    const botao = (texto, aoClicar, primario = false) => {
      const b = el('button', { className: `adm-btn ${primario ? 'adm-btn--laranja' : 'adm-btn--fantasma'} adm-btn--mini`, type: 'button', textContent: texto });
      b.addEventListener('click', aoClicar);
      botoes.push(b);
    };
    if (!todas.length && estado.ocultas.length) {
      // todas já estão no CRM: o caminho é "Carregar mais empresas" (logo abaixo), não repetir a mesma busca
    } else if (!todas.length) {
      botao('Tentar de novo', () => buscar(false), true);
    } else if (!lista.length) {
      botao('Limpar os filtros', () => painel.limpar(), true); // "Carregar mais empresas" já fica logo abaixo da lista
      botao('Ver os filtros', () => {
        painel.abrir();
        $('[data-sdr-filtros-alternar]').scrollIntoView({ block: 'center', behavior: reduzMovimento() ? 'auto' : 'smooth' });
      });
    }
    caixa.replaceChildren(...botoes);
    caixa.hidden = !botoes.length;
  }

  /* ───────── lista de ligações: selecionar empresas → salvar no CRM (Primeiro contato) → discador ───────── */
  const lerContato = (e) => {
    const lead = leadDe(e);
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
        r = await chamar('/admin/sdr/salvar-lote', { metodo: 'POST', corpo: { empresas: bloco.map(leadDe) }, tempoMs: 60_000 });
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
        const lead = leadDe(e);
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

  const NOME_FONTE = { ia: 'A busca do Claude', maps: 'A busca no Google Maps' };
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
      ? bloco('Instagram', `@${e.instagram.usuario}${e.instagram.seguidores != null ? ` · ${formatarSeguidores(e.instagram.seguidores)}` : ' · nº de seguidores não achado'}`, 'tem', { href: e.instagram.url, titulo: { site: 'Encontrado dentro do site da empresa', ia: 'Encontrado pelo Claude na web: confira nas fontes', maps: 'Está no campo "site" da ficha do Google Maps' }[e.instagram.fonte] ?? 'Encontrado na pesquisa' })
      : bloco('Instagram', 'Não encontrado', 'nao', { titulo: 'Não achamos Instagram na pesquisa nem no site da empresa' });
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
    const lead = leadDe(e);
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

    // Nota e nº de avaliações da ficha no Google (só existem quando a pesquisa leu a ficha).
    const notaTxt = [e.nota == null ? '' : `★ ${fNota.format(e.nota)}`, e.avaliacoes == null ? '' : `${e.avaliacoes.toLocaleString('pt-BR')} ${e.avaliacoes === 1 ? 'avaliação' : 'avaliações'}`].filter(Boolean).join(' · ');
    const nota = notaTxt ? el('span', { className: 'adm-emp__nota', title: 'Nota e avaliações da ficha no Google', textContent: notaTxt }) : null;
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
  function exportarCsv() {
    const lista = filtradas();
    if (!lista.length) return;
    const agoraCsv = new Date();
    const cab = ['Empresa', 'Categoria', 'Endereço', 'Telefone', 'WhatsApp', 'Tipo de WhatsApp', 'Instagram', 'Seguidores', 'Site próprio', 'Verificação do site', 'Google Meu Negócio', 'Nota no Google', 'Avaliações no Google', 'Funcionamento', 'Horários da semana', 'CNPJ', 'Razão social', 'Situação do CNPJ', 'Sócios', 'Observação', 'Fontes'];
    const linhas = lista.map((e) => [e.nome, e.categoria, e.endereco, e.telefone?.texto, e.whatsapp.tem ? e.whatsapp.link : '', e.whatsapp.tem ? WHATS_ROTULO[e.whatsapp.nivel] : '', e.instagram.tem ? e.instagram.url : '', e.instagram.seguidores, e.site.tipo === 'proprio' ? e.site.url : '', e.verificacao === 'parcial' && e.site.tipo === 'proprio' ? 'parcial' : 'completa', { on: 'ON', off: 'OFF' }[e.google?.status] ?? 'não verificado', e.nota == null ? '' : fNota.format(e.nota), e.avaliacoes, descreverFuncionamento(e.horarios ?? null, agoraCsv).texto, resumoDaSemana(e.horarios), e.registro?.status === 'ok' ? formatarCnpj(e.registro.cnpj) : e.registro ? 'Empresa sem registro' : '', e.registro?.razaoSocial, e.registro?.situacao, (e.registro?.socios ?? []).map((so) => so.nome).join(' | '), e.observacao, (e.evidencias ?? []).join(' ')]);
    baixarCsv(`sdr-${nomeSeguro(`${estado.consulta.segmento}-${estado.consulta.local}`) || 'busca'}-${new Date().toISOString().slice(0, 10)}.csv`, cab, linhas);
  }

  return {
    /** Chamado sempre que a seção SDR é aberta. */
    abrir() {
      montar();
      carregarEstado();
    },
  };
}
