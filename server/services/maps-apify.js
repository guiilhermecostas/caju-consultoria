// SDR · busca no Google Maps pelo Apify (ator "Google Maps Scraper"): devolve os lugares que o Maps lista para "segmento + região",
// com telefone, endereço, nota, nº de avaliações, site e horários de funcionamento. Não usa IA.
// O Apify é só um FORNECEDOR DE DADOS: o que ele devolve é tratado como não confiável (cada campo passa pelos formatos estritos
// de sdr-analise.js). O token (APIFY_API_TOKEN) só existe no servidor e só viaja no cabeçalho Authorization para api.apify.com:
// nunca em URL, log, resposta ou mensagem de erro.
import { ErroHttp } from '../lib/erros.js';

export class ErroMaps extends Error {
  constructor(status, tipo, mensagem) {
    super(mensagem);
    this.status = status; // status HTTP do Apify (0 = nem chegou lá)
    this.tipo = tipo; // 'autenticacao' | 'credito' | 'limite' | 'rede' | 'tempo' | 'servidor' | 'resposta' | 'pedido'
  }
}

const BASE = 'https://api.apify.com/v2'; // fixo: o token nunca vai para outro endereço
const ATOR_PADRAO = 'compass~crawler-google-places';
export const ATOR_VALIDO = /^[A-Za-z0-9_.-]{1,60}(?:~|\/)[A-Za-z0-9_.-]{1,100}$/;
const MAX_BYTES = 12 * 1024 * 1024; // resposta maior que isto é recusada (20 lugares ≈ 100 KB; 100 lugares ≈ 600 KB)
const CUSTO_POR_LUGAR_USD = 0.008; // teto de gasto por lugar (o preço real é US$ 0,004 no plano grátis): protege a conta de um erro
const TETO_MIN_USD = 0.5; // o Apify recusa teto abaixo de US$ 0,50 por execução

/** Lê o corpo da resposta com limite de bytes (não confia no Content-Length). */
async function lerCorpoLimitado(resposta) {
  if (!resposta.body?.getReader) {
    const texto = await resposta.text();
    if (Buffer.byteLength(texto) > MAX_BYTES) throw new ErroMaps(502, 'resposta', 'Resposta grande demais.');
    return texto;
  }
  const leitor = resposta.body.getReader();
  const pedacos = [];
  let total = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await leitor.cancel().catch(() => {});
      throw new ErroMaps(502, 'resposta', 'Resposta grande demais.');
    }
    pedacos.push(value);
  }
  return Buffer.concat(pedacos).toString('utf8');
}

const tipoDoStatus = (s) => {
  if (s === 401) return 'autenticacao';
  if (s === 402) return 'credito';
  if (s === 403) return 'credito'; // o Apify usa 403 quando o limite de uso do plano acaba
  if (s === 408) return 'tempo';
  if (s === 429) return 'limite';
  if (s >= 500) return 'servidor';
  return 'pedido';
};

/**
 * @param {{ token: string, ator?: string, fetchFn?: typeof fetch, tempoMs?: number }} opcoes
 * @returns {{ buscar: (p: { segmento: string, local: string, limite: number }) => Promise<object[]> }}
 */
export function criarClienteMaps({ token, ator = ATOR_PADRAO, fetchFn = fetch, tempoMs = 200_000 }) {
  if (!token) throw new Error('criarClienteMaps: falta o token do Apify.');
  if (!ATOR_VALIDO.test(ator)) throw new Error('criarClienteMaps: nome de ator inválido.');
  const atorNaUrl = ator.replace('/', '~');

  return {
    async buscar({ segmento, local, limite }) {
      const teto = Math.max(TETO_MIN_USD, Number((limite * CUSTO_POR_LUGAR_USD).toFixed(2)));
      const url = `${BASE}/acts/${atorNaUrl}/run-sync-get-dataset-items?${new URLSearchParams({
        timeout: String(Math.floor(tempoMs / 1000) - 10), // o Apify desliga o ator antes de a nossa espera acabar
        memory: '1024',
        maxTotalChargeUsd: String(teto), // o ator para sozinho se o gasto passar disto
      })}`;
      const corpo = {
        searchStringsArray: [segmento],
        locationQuery: `${local}, Brasil`,
        maxCrawledPlacesPerSearch: limite,
        language: 'pt-BR',
        countryCode: 'br',
        skipClosedPlaces: true,
        scrapeContacts: false, // o site da empresa a gente abre por conta própria (de graça): ver verificarSites em sdr.js
      };
      let resposta;
      let texto;
      try {
        resposta = await fetchFn(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(corpo),
          signal: AbortSignal.timeout(tempoMs),
          redirect: 'error', // o token não segue para outro lugar
        });
        texto = await lerCorpoLimitado(resposta);
      } catch (e) {
        if (e instanceof ErroMaps) throw e;
        throw new ErroMaps(0, e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'tempo' : 'rede', 'Sem resposta do Apify.');
      }
      if (!resposta.ok) throw new ErroMaps(resposta.status, tipoDoStatus(resposta.status), `O Apify respondeu ${resposta.status}.`); // sem repetir o texto dele
      let dados;
      try {
        dados = JSON.parse(texto);
      } catch {
        throw new ErroMaps(502, 'resposta', 'Resposta do Apify não é JSON.');
      }
      if (!Array.isArray(dados)) throw new ErroMaps(502, 'resposta', 'Resposta do Apify em formato inesperado.');
      return dados.filter((x) => x && typeof x === 'object' && !Array.isArray(x)).slice(0, limite * 2); // nunca mais do que o pedido (com folga)
    },
  };
}

/** Erro do Apify → erro HTTP com texto para a tela (nunca repete o que o Apify escreveu). */
export function traduzirErroMaps(e) {
  if (!(e instanceof ErroMaps)) return e;
  switch (e.tipo) {
    case 'autenticacao': return new ErroHttp(502, 'MAPS_RECUSOU_CHAVE', 'O Apify recusou o token. Confira a APIFY_API_TOKEN no servidor.');
    case 'credito': return new ErroHttp(502, 'MAPS_SEM_CREDITO', 'A conta do Apify atingiu o limite de uso do plano. Aumente o limite ou aguarde a renovação mensal.');
    case 'limite': return new ErroHttp(429, 'MAPS_LIMITE', 'O Apify pediu para esperar um pouco. Tente de novo em instantes.');
    case 'tempo': return new ErroHttp(504, 'MAPS_DEMOROU', 'A busca no Google Maps demorou demais. Tente de novo ou use uma região menor.');
    case 'resposta': return new ErroHttp(502, 'MAPS_RESPOSTA_INVALIDA', 'O Apify devolveu algo que não deu para ler. Tente de novo.');
    default: return new ErroHttp(502, 'MAPS_INDISPONIVEL', 'Não conseguimos falar com o Apify agora. Tente de novo em instantes.');
  }
}
