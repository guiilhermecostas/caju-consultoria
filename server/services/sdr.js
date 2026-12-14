// SDR: busca de empresas por região com sinais de Instagram, site próprio e WhatsApp.
// Duas fontes, que a pessoa liga como quiser (uma, outra ou as duas juntas):
//  · Claude com busca na web (entende o perfil desejado; cada busca custa tokens + pesquisas);
//  · Google Maps pelo Apify (sem IA; telefone, nota, avaliações e horário estruturados; cobra por lugar).
// Com as duas, a mesma empresa vira UMA ficha com o melhor de cada fonte.
// Custo e abuso: limite diário, no máximo 2 buscas ao mesmo tempo e limite por minuto por IP (nas rotas).
import { baixarHtml as baixarHtmlSeguro, comLimite } from '../lib/rede-segura.js';
import { ErroHttp } from '../lib/erros.js';
import { aplicarContatosDoSite, cnpjDaIa, contatosDoHtml, mesclarEmpresas, mesmaEmpresa, montarEmpresaIa, montarEmpresaMaps, motivoDeDescarteMaps, paginasParaCnpj } from './sdr-analise.js';
import { escolherRegistro } from './sdr-registro.js';
import { criarClienteCnpj } from './cnpj.js';
import { ErroIa, chaveUrl, criarClienteIa } from './claude-leads.js';
import { ErroMaps, criarClienteMaps, traduzirErroMaps } from './maps-apify.js';

const FUSO = 'America/Sao_Paulo';
const PRAZO_VERIFICACAO_MS = 16_000; // teto para olhar os sites de uma página de resultados (página inicial + até 3 institucionais cada)
const PAGINAS_EXTRAS_POR_SITE = 3; // política de privacidade, termos, contato…: é onde o CNPJ costuma estar
const SITES_AO_MESMO_TEMPO = 8;
const CNPJ_AO_MESMO_TEMPO = 3; // a BrasilAPI é gratuita: consultamos com educação
const PRAZO_CNPJ_MS = 20_000;
const CACHE_CNPJ_MS = 60 * 60_000; // CNPJ consultado fica em memória por 1 h (a Receita não muda e a API pública é gratuita)
const CACHE_CNPJ_MAX = 500;
const CNPJ_IA_SIMULTANEAS = 2;
const IA_SIMULTANEAS = 2; // cada busca da IA dura dezenas de segundos e custa dinheiro: poucas ao mesmo tempo
const MAPS_SIMULTANEAS = 2; // idem para o Apify (cada busca leva ~30 s e cobra por lugar)
const MAPS_MAX_LUGARES = 100;

export function criarServicoSdr({ config, fetchFn = fetch, baixarHtml = baixarHtmlSeguro, relogio = () => new Date(), log = console, clienteIa = null, clienteCnpj = null, clienteMaps = null }) {
  const { permitirLoopback, anthropicKey, iaModelo, iaEsforco, iaBuscasPorDia, iaMaxPesquisas, cnpjBuscasPorDia, cnpjMaxPesquisas, cnpjModelo, apifyToken, mapsAtor, mapsBuscasPorDia, mapsPorBusca } = config.sdr;
  // clienteIa: só os testes injetam um falso; em produção vem da chave do .env.
  const ia = clienteIa ?? (anthropicKey ? criarClienteIa({ chave: anthropicKey, modelo: iaModelo, esforco: iaEsforco, maxPesquisas: iaMaxPesquisas, modeloCnpj: cnpjModelo, maxPesquisasCnpj: cnpjMaxPesquisas }) : null);
  // clienteMaps: idem (só os testes injetam); em produção vem do APIFY_API_TOKEN do .env.
  const maps = clienteMaps ?? (apifyToken ? criarClienteMaps({ token: apifyToken, ator: mapsAtor, fetchFn }) : null);
  const cnpj = clienteCnpj ?? criarClienteCnpj({ baseUrl: config.sdr.cnpjUrl, reservaUrl: config.sdr.cnpjUrlReserva, fetchFn });
  const dia = () => new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(relogio());
  let contagemIa = { dia: dia(), n: 0 };
  let contagemCnpj = { dia: dia(), n: 0 };
  let contagemMaps = { dia: dia(), n: 0 };
  let mapsEmAndamento = 0;
  let iaEmAndamento = 0;
  let cnpjEmAndamento = 0;
  const cacheCnpj = new Map(); // cnpj → { ate, dados } (dados null = não existe na Receita)

  function usoIa() {
    if (contagemIa.dia !== dia()) contagemIa = { dia: dia(), n: 0 };
    return { hoje: contagemIa.n, limite: iaBuscasPorDia };
  }

  function usoMaps() {
    if (contagemMaps.dia !== dia()) contagemMaps = { dia: dia(), n: 0 };
    return { hoje: contagemMaps.n, limite: mapsBuscasPorDia };
  }

  function usoCnpj() {
    if (contagemCnpj.dia !== dia()) contagemCnpj = { dia: dia(), n: 0 };
    return { hoje: contagemCnpj.n, limite: cnpjBuscasPorDia };
  }

  const cnpjPorIaAtivo = () => !!ia && typeof ia.resolverCnpj === 'function' && cnpjBuscasPorDia > 0;

  /** O que a tela precisa saber ao abrir a aba: quais fontes estão configuradas e quanto já gastou hoje. */
  const estado = () => ({
    ia: { configurado: !!ia, uso: usoIa(), cnpj: { ativo: cnpjPorIaAtivo(), uso: usoCnpj() } },
    maps: { configurado: !!maps, uso: usoMaps(), porBusca: mapsPorBusca },
  });

  /**
   * Abre cada site próprio e procura Instagram, WhatsApp, telefone, e-mail e CNPJ nos links e no texto. Se a página inicial não tem CNPJ ou e-mail,
   * olha até 3 páginas institucionais do MESMO site (privacidade, termos, contato…). Falha de um site nunca derruba a busca.
   */
  async function verificarSites(empresas, cnpjsDosSites = null) {
    const alvo = empresas.filter((e) => e.site.tipo === 'proprio');
    let acabou = false;
    const trabalho = comLimite(alvo, SITES_AO_MESMO_TEMPO, async (e) => {
      try {
        const { html } = await baixarHtml(e.site.url, { permitirLoopback });
        if (acabou) return;
        if (!html) {
          e.verificacao = 'parcial'; // site respondeu, mas não é uma página HTML legível
          return;
        }
        const achados = contatosDoHtml(html);
        if (!achados.cnpj || !achados.email) {
          for (const pagina of paginasParaCnpj(html, e.site.url, PAGINAS_EXTRAS_POR_SITE)) {
            if (acabou) return;
            try {
              const extra = await baixarHtml(pagina, { permitirLoopback });
              if (!extra.html) continue;
              const mais = contatosDoHtml(extra.html);
              for (const campo of ['cnpj', 'instagram', 'whatsapp', 'telefone', 'email']) achados[campo] ??= mais[campo];
              if (achados.cnpj && achados.email) break;
            } catch {
              /* página institucional fora do ar: segue para a próxima */
            }
          }
        }
        if (acabou) return;
        aplicarContatosDoSite(e, achados);
        if (achados.cnpj && cnpjsDosSites) cnpjsDosSites.set(e.id, achados.cnpj); // CNPJ escrito no site da própria empresa
      } catch {
        if (!acabou) e.verificacao = 'parcial'; // fora do ar, certificado ruim, lento ou destino bloqueado
      }
    });
    let prazo;
    await Promise.race([trabalho, new Promise((ok) => (prazo = setTimeout(ok, PRAZO_VERIFICACAO_MS)))]);
    clearTimeout(prazo);
    acabou = true;
    for (const e of alvo) if (e.verificacao === 'pendente') e.verificacao = 'parcial';
  }

  function traduzirErroIa(e) {
    if (!(e instanceof ErroIa)) return e;
    switch (e.tipo) {
      case 'autenticacao': return new ErroHttp(502, 'IA_RECUSOU_CHAVE', 'A Anthropic recusou a chave do Claude. Confira a ANTHROPIC_API_KEY no .env do servidor.');
      case 'credito': return new ErroHttp(502, 'IA_SEM_CREDITO', 'A conta da Anthropic está sem crédito. Adicione saldo no console da Anthropic e tente de novo.');
      case 'limite': return new ErroHttp(429, 'IA_LIMITE', 'A Anthropic pediu para esperar um pouco. Tente de novo em instantes.');
      case 'recusa': return new ErroHttp(422, 'IA_RECUSOU_PEDIDO', 'A IA não aceitou essa busca. Tente descrever o segmento de outra forma.');
      case 'resposta': return new ErroHttp(502, 'IA_RESPOSTA_INVALIDA', 'A IA não conseguiu montar a lista desta vez. Tente de novo.');
      default: return new ErroHttp(502, 'IA_INDISPONIVEL', 'Não conseguimos falar com o Claude agora. Tente de novo em instantes.');
    }
  }

  /** Consulta a Receita (BrasilAPI, com a Minha Receita de reserva), com cache curto. null = não existe; lança se as duas fontes falharem. */
  async function consultarReceita(numero) {
    const agora = relogio().getTime();
    const guardado = cacheCnpj.get(numero);
    if (guardado && guardado.ate > agora) return guardado.dados;
    const dados = await cnpj.consultar(numero);
    if (cacheCnpj.size >= CACHE_CNPJ_MAX) cacheCnpj.delete(cacheCnpj.keys().next().value); // o mais antigo sai
    cacheCnpj.set(numero, { ate: agora + CACHE_CNPJ_MS, dados });
    return dados;
  }

  const juntarCandidato = (candidatos, id, numero, origem) => {
    if (!numero) return;
    const porEmpresa = candidatos.get(id) ?? new Map();
    const origens = porEmpresa.get(numero) ?? new Set();
    origens.add(origem);
    porEmpresa.set(numero, origens);
    candidatos.set(id, porEmpresa);
  };

  /**
   * CNPJ e sócios, cruzando fontes. Candidatos de cada empresa: o CNPJ escrito no site dela (origem "site"), o que a IA viu na
   * 1ª pesquisa ("ia") e o da pesquisa dedicada ("busca"). TODO candidato é conferido na Receita: o que não existe cai fora, e entre
   * os que existem vale o que combina com o nome da empresa, a cidade e a situação, com mais fontes concordando (sdr-registro.js).
   * Sem candidato → "sem registro". Falha de rede nas duas fontes públicas → "indisponível" (a busca nunca falha por isso).
   * Muta e.registro de cada empresa que tiver candidato (as demais ficam como estão).
   */
  async function enriquecerRegistros(empresas, candidatos, local = '') {
    let acabou = false;
    const trabalho = comLimite(empresas, CNPJ_AO_MESMO_TEMPO, async (e) => {
      const porEmpresa = candidatos.get(e.id);
      if (!porEmpresa?.size) {
        e.registro ??= { status: 'sem-registro' };
        return;
      }
      let falhou = false;
      const consultados = [];
      for (const [numero, origens] of porEmpresa) {
        try {
          consultados.push({ cnpj: numero, origens, receita: await consultarReceita(numero) });
        } catch {
          falhou = true;
        }
      }
      if (acabou) return;
      const escolhido = escolherRegistro(e, consultados, { local });
      if (escolhido) e.registro = { status: 'ok', ...escolhido.receita, fonte: escolhido.origens.includes('site') ? 'site' : escolhido.origens[0], origens: escolhido.origens, confianca: escolhido.confianca };
      else e.registro = { status: falhou ? 'indisponivel' : 'sem-registro' };
    });
    let prazo;
    await Promise.race([trabalho, new Promise((ok) => (prazo = setTimeout(ok, PRAZO_CNPJ_MS)))]);
    clearTimeout(prazo);
    acabou = true;
    for (const e of empresas) e.registro ??= { status: 'indisponivel' };
  }

  /** Uma chamada ao Claude, já contada no teto diário e na fila de simultâneas. Falha antes de cobrar devolve a cota. */
  async function chamarIa(pedido) {
    if (contagemIa.n >= iaBuscasPorDia) throw new ErroHttp(429, 'SDR_LIMITE_DIARIO', `Você chegou ao limite de ${iaBuscasPorDia} buscas inteligentes de hoje (protege o custo). Volte amanhã ou aumente SDR_IA_BUSCAS_POR_DIA.`);
    contagemIa.n += 1;
    iaEmAndamento += 1;
    try {
      return await ia.buscar(pedido);
    } catch (e) {
      if (e instanceof ErroIa && (e.tipo === 'rede' || e.tipo === 'servidor' || e.tipo === 'autenticacao' || e.tipo === 'credito')) contagemIa.n -= 1; // nada foi cobrado
      log.error(`[sdr] falha na busca inteligente (${e.tipo ?? 'erro'} ${e.status ?? ''})`); // sem texto da busca, sem chave
      throw traduzirErroIa(e);
    } finally {
      iaEmAndamento -= 1;
    }
  }

  /**
   * Evidência de que a empresa existe: alguma fonte citada OU o próprio perfil de Instagram OU o próprio site
   * apareceu de verdade nos resultados da busca na web (a IA não consegue "inventar" uma URL que a busca não retornou).
   */
  const temEvidencia = (item, empresa, urls) => [...item.fontes, empresa.instagram.url, empresa.site.url].some((u) => typeof u === 'string' && urls.has(chaveUrl(u)));

  /** Filtra o que a IA devolveu: descarta o que não tem evidência e o que repete; conta cada motivo para a tela explicar. */
  function aceitar(r, excluir, diag, empresas, candidatos) {
    const vistos = new Set(excluir.map((n) => n.toLowerCase()));
    diag.encontradas += r.itens.length;
    diag.malformadas += r.malformadas ?? 0;
    for (const item of r.itens) {
      const e = montarEmpresaIa(item, { urlVista: (u) => r.urls.has(chaveUrl(u)) });
      if (!temEvidencia(item, e, r.urls)) {
        diag.semFonte += 1; // sem evidência na busca → descartada
        continue;
      }
      if (vistos.has(e.nome.toLowerCase()) || empresas.some((x) => x.id === e.id)) {
        diag.repetidas += 1;
        continue;
      }
      empresas.push(e);
      juntarCandidato(candidatos, e.id, cnpjDaIa(item), 'ia');
    }
  }

  /**
   * Fonte 1 · Claude + web. Defesas contra o que a IA escreve:
   *  1) só vale empresa com evidência que a própria busca na web de fato retornou (corta empresa inventada);
   *  2) cada campo passa pelos formatos estritos (usuário de Instagram, número, URL http/https);
   *  3) (mais adiante, em `buscar`) o site próprio é aberto, com defesa SSRF, para confirmar/achar Instagram, WhatsApp e telefone.
   * Se a primeira tentativa não rende nenhuma empresa, tenta uma vez mais com o pedido mais aberto (sem perfil desejado).
   */
  async function coletarIa({ segmento, local, filtros, excluir, rodada }) {
    if (!ia) throw new ErroHttp(503, 'IA_NAO_CONFIGURADA', 'A busca inteligente ainda não está ativa: falta a chave do Claude (ANTHROPIC_API_KEY) no servidor.');
    usoIa(); // vira o dia, se for o caso
    if (contagemIa.n >= iaBuscasPorDia) throw new ErroHttp(429, 'SDR_LIMITE_DIARIO', `Você chegou ao limite de ${iaBuscasPorDia} buscas inteligentes de hoje (protege o custo). Volte amanhã ou aumente SDR_IA_BUSCAS_POR_DIA.`);
    if (iaEmAndamento >= IA_SIMULTANEAS) throw new ErroHttp(429, 'IA_OCUPADA', 'Já há buscas inteligentes em andamento. Aguarde terminarem e tente de novo.');

    const diag = { encontradas: 0, malformadas: 0, semFonte: 0, repetidas: 0, tentativas: 1, ampliada: false };
    const empresas = [];
    const candidatos = new Map(); // id → Map<cnpj, Set<origem>>: CNPJs a conferir na Receita
    const uso = { entrada: 0, saida: 0, pesquisas: 0 };
    const somarUso = (u) => {
      for (const k of Object.keys(uso)) uso[k] += u?.[k] ?? 0;
    };

    const r = await chamarIa({ segmento, local, filtros, excluir, rodada });
    somarUso(r.uso);
    aceitar(r, excluir, diag, empresas, candidatos);

    if (!empresas.length && contagemIa.n < iaBuscasPorDia) { // só repete a pesquisa se a IA não trouxe NADA (empresa já no CRM não é "nada")
      // Nada aproveitável: tenta de novo, sem preferência de perfil, avisando que a lista não pode vir vazia.
      diag.tentativas = 2;
      diag.ampliada = true;
      const r2 = await chamarIa({ segmento, local, filtros: {}, excluir, rodada, ampliar: true });
      somarUso(r2.uso);
      aceitar(r2, excluir, diag, empresas, candidatos);
    }
    return { empresas, candidatos, diag, uso, podeContinuar: empresas.length > 0 };
  }

  /**
   * Fonte 2 · Google Maps (Apify). Sem IA: o Apify devolve os lugares que o Maps lista; cada campo passa pelos formatos estritos.
   * "Carregar mais" pede `porBusca × rodada` lugares (o Maps não tem paginação) e tira os nomes já vistos (`excluir`).
   * Tem teto diário e fila próprios; falha antes de cobrar devolve a cota.
   */
  async function coletarMaps({ segmento, local, excluir, rodada }) {
    if (!maps) throw new ErroHttp(503, 'MAPS_NAO_CONFIGURADO', 'A busca no Google Maps ainda não está ativa: falta o token do Apify (APIFY_API_TOKEN) no servidor.');
    usoMaps(); // vira o dia, se for o caso
    if (contagemMaps.n >= mapsBuscasPorDia) throw new ErroHttp(429, 'MAPS_LIMITE_DIARIO', `Você chegou ao limite de ${mapsBuscasPorDia} buscas no Google Maps de hoje (protege o custo). Volte amanhã ou aumente SDR_MAPS_BUSCAS_POR_DIA.`);
    if (mapsEmAndamento >= MAPS_SIMULTANEAS) throw new ErroHttp(429, 'MAPS_OCUPADA', 'Já há buscas no Google Maps em andamento. Aguarde terminarem e tente de novo.');
    const limite = Math.min(MAPS_MAX_LUGARES, mapsPorBusca * rodada);
    contagemMaps.n += 1;
    mapsEmAndamento += 1;
    let itens;
    try {
      itens = await maps.buscar({ segmento, local, limite });
    } catch (e) {
      if (e instanceof ErroMaps && ['rede', 'servidor', 'autenticacao', 'credito', 'limite'].includes(e.tipo)) contagemMaps.n -= 1; // nada foi cobrado
      log.error(`[sdr] falha na busca no Google Maps (${e.tipo ?? 'erro'} ${e.status ?? ''})`); // sem texto da busca, sem token
      throw traduzirErroMaps(e);
    } finally {
      mapsEmAndamento -= 1;
    }

    const diag = { encontradas: itens.length, fechadas: 0, anuncios: 0, malformadas: 0, repetidas: 0 };
    const vistos = new Set(excluir.map((n) => n.toLowerCase()));
    const empresas = [];
    for (const item of itens) {
      const descarte = motivoDeDescarteMaps(item);
      if (descarte) {
        diag[descarte === 'fechada' ? 'fechadas' : 'anuncios'] += 1;
        continue;
      }
      const e = montarEmpresaMaps(item);
      if (!e) {
        diag.malformadas += 1;
        continue;
      }
      if (vistos.has(e.nome.toLowerCase()) || empresas.some((x) => x.id === e.id)) {
        diag.repetidas += 1;
        continue;
      }
      empresas.push(e);
    }
    return { empresas, candidatos: new Map(), diag, uso: { lugares: itens.length }, podeContinuar: itens.length >= Math.ceil(limite * 0.9) };
  }

  /** Uma falha de uma das fontes, em forma que a tela mostra (nunca o texto do provedor). */
  const falhaDaFonte = (fonte, motivo) => (motivo instanceof ErroHttp ? { fonte, codigo: motivo.codigo, mensagem: motivo.message } : { fonte, codigo: 'FALHA_INESPERADA', mensagem: 'Algo deu errado nesta fonte.' });

  /**
   * Busca de empresas nas fontes escolhidas (`fontes`: 'ia', 'maps' ou as duas). Com as duas, rodam ao mesmo tempo, a mesma empresa
   * vira uma ficha só (Maps traz telefone/nota/avaliações/horário; o Claude traz Instagram, seguidores e WhatsApp) e, se UMA falhar,
   * a outra segue e a falha vai em `falhas` para a tela avisar. Só lança erro se TODAS as fontes pedidas falharem.
   * Depois: tira quem já é cliente do CRM, abre os sites e confere o CNPJ, uma vez só para a lista inteira.
   */
  async function buscar({ segmento, local, filtros, excluir = [], rodada = 1, verificarSites: verificar, fontes = ['ia'] }, { conhecida = null } = {}) {
    const fontesPedidas = [...new Set(fontes)];
    const pedido = { segmento, local, filtros, excluir, rodada };
    const execucoes = fontesPedidas.map((f) => (f === 'maps' ? coletarMaps(pedido) : coletarIa(pedido)));
    const resultados = await Promise.allSettled(execucoes);
    const ok = {};
    const falhas = [];
    resultados.forEach((r, i) => {
      if (r.status === 'fulfilled') ok[fontesPedidas[i]] = r.value;
      else falhas.push({ fonte: fontesPedidas[i], motivo: r.reason });
    });
    if (!Object.keys(ok).length) throw falhas[0].motivo; // nada deu certo: o mesmo erro que a fonte teria dado sozinha
    for (const f of falhas) if (!(f.motivo instanceof ErroHttp)) log.error?.(`[sdr] falha inesperada na fonte ${f.fonte}: ${f.motivo?.message ?? f.motivo}`);

    // Junta: a ficha do Maps é a base (dado estruturado) e recebe o que o Claude achou da mesma empresa.
    const empresas = [...(ok.maps?.empresas ?? [])];
    const candidatos = new Map();
    const novoId = new Map(); // id da ficha do Claude → id da ficha final (muda quando ela foi fundida numa do Maps)
    let mescladas = 0;
    for (const c of ok.ia?.empresas ?? []) {
      const i = empresas.findIndex((m) => m.origem !== 'ia' && mesmaEmpresa(m, c));
      if (i >= 0) {
        empresas[i] = mesclarEmpresas(empresas[i], c);
        novoId.set(c.id, empresas[i].id);
        mescladas += 1;
      } else empresas.push(c);
    }
    for (const [id, porEmpresa] of ok.ia?.candidatos ?? []) {
      for (const [numero, origens] of porEmpresa) for (const o of origens) juntarCandidato(candidatos, novoId.get(id) ?? id, numero, o);
    }
    const ORDEM = { 'ia+maps': 0, ia: 1, maps: 2 }; // as achadas pelas duas fontes primeiro: são as mais confiáveis
    empresas.sort((a, b) => ORDEM[a.origem] - ORDEM[b.origem]);

    // Já é cliente do CRM? Essas ficam FORA da lista (ninguém é contatado duas vezes) e, por sair aqui, nem gastam abertura de site nem
    // consulta de CNPJ. A lista delas (só os nomes) volta para a tela não pedir as mesmas na próxima rodada.
    const ocultas = [];
    if (conhecida) {
      for (let i = empresas.length - 1; i >= 0; i -= 1) {
        if (!conhecida(empresas[i])) continue;
        ocultas.unshift(empresas[i].nome);
        candidatos.delete(empresas[i].id);
        empresas.splice(i, 1);
      }
    }

    const cnpjsDosSites = new Map();
    if (verificar) await verificarSites(empresas, cnpjsDosSites);
    else for (const e of empresas) if (e.verificacao === 'pendente') e.verificacao = 'parcial';
    for (const [id, c] of cnpjsDosSites) juntarCandidato(candidatos, id, c, 'site');
    await enriquecerRegistros(empresas, candidatos, local);

    const diag = {
      encontradas: 0, malformadas: 0, semFonte: 0, repetidas: 0, tentativas: 0, ampliada: false, // do Claude (zeros se ele não rodou)
      ...(ok.ia?.diag ?? {}),
      jaNoCrm: ocultas.length,
      ...(ok.maps ? { mescladas, maps: ok.maps.diag } : {}), // só aparece quando o Google Maps rodou
    };
    const rodaram = ['ia', 'maps'].filter((f) => ok[f]);
    const uso = ok.ia?.uso ?? { entrada: 0, saida: 0, pesquisas: 0 };
    log.info?.(`[sdr] busca (${rodaram.join('+')}): ${empresas.length} empresas (${mescladas} nas duas fontes${ok.ia ? `, Claude: ${ok.ia.diag.semFonte} sem fonte, ${ok.ia.diag.tentativas} tentativa(s), ${uso.entrada}+${uso.saida} tokens, ${uso.pesquisas} pesquisas` : ''}${ok.maps ? `, Maps: ${ok.maps.diag.encontradas} lugares` : ''})`);
    return {
      fonte: rodaram.join('+'), // 'ia', 'maps' ou 'ia+maps' (compatível com quem só lê um valor)
      fontes: rodaram,
      empresas,
      ocultas: ocultas.slice(0, 60),
      proximaPagina: null,
      podeContinuar: Object.values(ok).some((r) => r.podeContinuar) || ocultas.length > 0,
      diagnostico: diag,
      falhas: falhas.map((f) => falhaDaFonte(f.fonte, f.motivo)),
      uso: usoIa(),
      usoMaps: usoMaps(),
    };
  }

  /**
   * Pesquisa dedicada de CNPJ (2º pedido, só para quem ficou sem registro). A IA procura o número em cadastros públicos e no
   * rodapé/política de privacidade dos sites; o servidor confere TUDO na Receita e cruza nome/cidade antes de aceitar.
   * Tem teto diário e fila próprios (cada pedido custa dinheiro). Falha antes de cobrar devolve a cota.
   */
  async function procurarCnpjs({ local, empresas }) {
    if (!cnpjPorIaAtivo()) throw new ErroHttp(503, 'CNPJ_BUSCA_DESLIGADA', 'A busca de CNPJ pela IA está desligada neste servidor (SDR_CNPJ_BUSCAS_POR_DIA=0 ou sem chave do Claude).');
    usoCnpj(); // vira o dia, se for o caso
    if (contagemCnpj.n >= cnpjBuscasPorDia) throw new ErroHttp(429, 'CNPJ_LIMITE_DIARIO', `Você chegou ao limite de ${cnpjBuscasPorDia} pesquisas de CNPJ de hoje (protege o custo). Volte amanhã ou aumente SDR_CNPJ_BUSCAS_POR_DIA.`);
    if (cnpjEmAndamento >= CNPJ_IA_SIMULTANEAS) throw new ErroHttp(429, 'IA_OCUPADA', 'Já há pesquisas de CNPJ em andamento. Aguarde terminarem e tente de novo.');
    contagemCnpj.n += 1;
    cnpjEmAndamento += 1;
    let r;
    try {
      r = await ia.resolverCnpj({ local, empresas });
    } catch (e) {
      if (e instanceof ErroIa && (e.tipo === 'rede' || e.tipo === 'servidor' || e.tipo === 'autenticacao' || e.tipo === 'credito')) contagemCnpj.n -= 1; // nada foi cobrado
      log.error(`[sdr] falha na pesquisa de CNPJ (${e.tipo ?? 'erro'} ${e.status ?? ''})`);
      throw traduzirErroIa(e);
    } finally {
      cnpjEmAndamento -= 1;
    }
    const candidatos = new Map();
    for (const [id, lista] of r.candidatos) for (const c of lista) juntarCandidato(candidatos, id, c.cnpj, 'busca');
    const alvo = empresas.map((e) => ({ id: e.id, nome: e.nome, endereco: e.endereco ?? null, registro: null }));
    await enriquecerRegistros(alvo, candidatos, local);
    const registros = {};
    let achados = 0;
    for (const e of alvo) {
      registros[e.id] = e.registro;
      if (e.registro.status === 'ok') achados += 1;
    }
    log.info?.(`[sdr] pesquisa de CNPJ: ${achados}/${empresas.length} encontrados · ${r.uso.entrada}+${r.uso.saida} tokens · ${r.uso.pesquisas} pesquisas`);
    return { registros, diagnostico: { pedidas: empresas.length, encontradas: achados, parcial: !!r.parcial }, uso: usoCnpj() };
  }

  return { estado, buscar, procurarCnpjs };
}
