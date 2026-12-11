// SDR: busca de empresas por região com sinais de Instagram, site próprio e WhatsApp.
// Fonte única: Claude com busca na web (entende o perfil desejado; cada busca custa tokens + pesquisas).
// Custo e abuso: limite diário, no máximo 2 buscas ao mesmo tempo e limite por minuto por IP (nas rotas).
import { baixarHtml as baixarHtmlSeguro, comLimite } from '../lib/rede-segura.js';
import { ErroHttp } from '../lib/erros.js';
import { aplicarContatosDoSite, cnpjDaIa, contatosDoHtml, montarEmpresaIa, nomesCompativeis } from './sdr-analise.js';
import { criarClienteCnpj } from './cnpj.js';
import { ErroIa, chaveUrl, criarClienteIa } from './claude-leads.js';

const FUSO = 'America/Sao_Paulo';
const PRAZO_VERIFICACAO_MS = 10_000; // teto para olhar os sites de uma página de resultados
const SITES_AO_MESMO_TEMPO = 8;
const CNPJ_AO_MESMO_TEMPO = 3; // a BrasilAPI é gratuita: consultamos com educação
const PRAZO_CNPJ_MS = 15_000;
const IA_SIMULTANEAS = 2; // cada busca da IA dura dezenas de segundos e custa dinheiro: poucas ao mesmo tempo

export function criarServicoSdr({ config, fetchFn = fetch, baixarHtml = baixarHtmlSeguro, relogio = () => new Date(), log = console, clienteIa = null, clienteCnpj = null }) {
  const { permitirLoopback, anthropicKey, iaModelo, iaEsforco, iaBuscasPorDia, iaMaxPesquisas } = config.sdr;
  // clienteIa: só os testes injetam um falso; em produção vem da chave do .env.
  const ia = clienteIa ?? (anthropicKey ? criarClienteIa({ chave: anthropicKey, modelo: iaModelo, esforco: iaEsforco, maxPesquisas: iaMaxPesquisas }) : null);
  const cnpj = clienteCnpj ?? criarClienteCnpj({ baseUrl: config.sdr.cnpjUrl, fetchFn });
  const dia = () => new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(relogio());
  let contagemIa = { dia: dia(), n: 0 };
  let iaEmAndamento = 0;

  function usoIa() {
    if (contagemIa.dia !== dia()) contagemIa = { dia: dia(), n: 0 };
    return { hoje: contagemIa.n, limite: iaBuscasPorDia };
  }

  /** O que a tela precisa saber ao abrir a aba: se a busca inteligente está configurada e quanto já gastou hoje. */
  const estado = () => ({ ia: { configurado: !!ia, uso: usoIa() } });

  /** Abre cada site próprio e procura Instagram e WhatsApp nos links. Falha de um site nunca derruba a busca. */
  async function verificarSites(empresas, cnpjsDosSites = null) {
    const alvo = empresas.filter((e) => e.site.tipo === 'proprio');
    let acabou = false;
    const trabalho = comLimite(alvo, SITES_AO_MESMO_TEMPO, async (e) => {
      try {
        const { html } = await baixarHtml(e.site.url, { permitirLoopback });
        if (acabou) return;
        if (html) {
          const achados = contatosDoHtml(html);
          aplicarContatosDoSite(e, achados);
          if (achados.cnpj && cnpjsDosSites) cnpjsDosSites.set(e.id, achados.cnpj); // CNPJ escrito no rodapé do próprio site
        }
        else e.verificacao = 'parcial'; // site respondeu, mas não é uma página HTML legível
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

  /**
   * CNPJ e sócios. Candidatos: o CNPJ escrito no site da própria empresa e o que a IA viu em alguma página.
   * Cada um é conferido na Receita (BrasilAPI): CNPJ que não existe é descartado; o da IA só vale se a razão social /
   * nome fantasia combina com o nome da empresa (a IA pode pegar o CNPJ de outra empresa ou da agência do site).
   * Sem candidato → "sem registro". Falha de rede → "indisponível" (a busca nunca falha por isso).
   */
  async function enriquecerRegistros(empresas, candidatos) {
    let acabou = false;
    const trabalho = comLimite(empresas, CNPJ_AO_MESMO_TEMPO, async (e) => {
      const c = candidatos.get(e.id) ?? {};
      const lista = [c.site && { cnpj: c.site, de: 'site' }, c.ia && c.ia !== c.site && { cnpj: c.ia, de: 'ia' }].filter(Boolean);
      if (!lista.length) {
        e.registro = { status: 'sem-registro' };
        return;
      }
      let falhou = false;
      for (const cand of lista) {
        try {
          const r = await cnpj.consultar(cand.cnpj);
          if (!r) continue; // não existe na Receita
          const compativel = nomesCompativeis(e.nome, r.razaoSocial, r.nomeFantasia);
          if (cand.de === 'ia' && !compativel) continue;
          if (!acabou) e.registro = { status: 'ok', ...r, fonte: cand.de, confianca: compativel ? 'alta' : 'media' };
          return;
        } catch {
          falhou = true;
        }
      }
      if (!acabou) e.registro = { status: falhou ? 'indisponivel' : 'sem-registro' };
    });
    let prazo;
    await Promise.race([trabalho, new Promise((ok) => (prazo = setTimeout(ok, PRAZO_CNPJ_MS)))]);
    clearTimeout(prazo);
    acabou = true;
    for (const e of empresas) e.registro ??= { status: 'indisponivel' };
  }

  /**
   * Busca inteligente. Defesas contra o que a IA escreve:
   *  1) só vale empresa com pelo menos UMA fonte que a própria busca na web de fato retornou (corta empresa inventada);
   *  2) cada campo passa pelos formatos estritos (usuário de Instagram, número, URL http/https);
   *  3) o site próprio é aberto (com defesa SSRF) para confirmar/achar Instagram e WhatsApp lá dentro.
   */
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
      candidatos.set(e.id, { ia: cnpjDaIa(item) });
    }
  }

  /**
   * Busca inteligente. Defesas contra o que a IA escreve:
   *  1) só vale empresa com evidência que a própria busca na web de fato retornou (corta empresa inventada);
   *  2) cada campo passa pelos formatos estritos (usuário de Instagram, número, URL http/https);
   *  3) o site próprio é aberto (com defesa SSRF) para confirmar/achar Instagram, WhatsApp e telefone lá dentro.
   * Se a primeira tentativa não rende nenhuma empresa, tenta uma vez mais com o pedido mais aberto (sem perfil desejado).
   */
  async function buscarIa({ segmento, local, filtros, excluir = [], rodada = 1, verificarSites: verificar }) {
    if (!ia) throw new ErroHttp(503, 'IA_NAO_CONFIGURADA', 'A busca inteligente ainda não está ativa: falta a chave do Claude (ANTHROPIC_API_KEY) no servidor.');
    usoIa(); // vira o dia, se for o caso
    if (contagemIa.n >= iaBuscasPorDia) throw new ErroHttp(429, 'SDR_LIMITE_DIARIO', `Você chegou ao limite de ${iaBuscasPorDia} buscas inteligentes de hoje (protege o custo). Volte amanhã ou aumente SDR_IA_BUSCAS_POR_DIA.`);
    if (iaEmAndamento >= IA_SIMULTANEAS) throw new ErroHttp(429, 'IA_OCUPADA', 'Já há buscas inteligentes em andamento. Aguarde terminarem e tente de novo.');

    const diag = { encontradas: 0, malformadas: 0, semFonte: 0, repetidas: 0, tentativas: 1, ampliada: false };
    const empresas = [];
    const candidatos = new Map(); // id → { site, ia }: CNPJs a conferir na Receita
    const uso = { entrada: 0, saida: 0, pesquisas: 0 };
    const somarUso = (u) => {
      for (const k of Object.keys(uso)) uso[k] += u?.[k] ?? 0;
    };

    const r = await chamarIa({ segmento, local, filtros, excluir, rodada });
    somarUso(r.uso);
    aceitar(r, excluir, diag, empresas, candidatos);

    if (!empresas.length && contagemIa.n < iaBuscasPorDia) {
      // Nada aproveitável: tenta de novo, sem preferência de perfil, avisando que a lista não pode vir vazia.
      diag.tentativas = 2;
      diag.ampliada = true;
      const r2 = await chamarIa({ segmento, local, filtros: {}, excluir, rodada, ampliar: true });
      somarUso(r2.uso);
      aceitar(r2, excluir, diag, empresas, candidatos);
    }

    const cnpjsDosSites = new Map();
    if (verificar) await verificarSites(empresas, cnpjsDosSites);
    else for (const e of empresas) if (e.verificacao === 'pendente') e.verificacao = 'parcial';
    for (const [id, c] of cnpjsDosSites) candidatos.get(id).site = c;
    await enriquecerRegistros(empresas, candidatos);
    log.info?.(`[sdr] busca inteligente: ${empresas.length}/${diag.encontradas} empresas aceitas (${diag.semFonte} sem fonte, ${diag.malformadas} malformadas, ${diag.tentativas} tentativa(s)) · ${uso.entrada}+${uso.saida} tokens · ${uso.pesquisas} pesquisas`);
    return { fonte: 'ia', empresas, proximaPagina: null, podeContinuar: empresas.length > 0, diagnostico: diag, uso: usoIa() };
  }

  return { estado, buscar: buscarIa };
}
