// SDR · escolher o CNPJ certo de uma empresa entre vários candidatos. Função pura (sem rede): quem consulta a Receita é o sdr.js.
// Cada candidato chega com as ORIGENS em que apareceu (site da empresa, 1ª pesquisa da IA, pesquisa dedicada de CNPJ) e com o
// que a Receita respondeu sobre ele. Só vale CNPJ que EXISTE na Receita; depois cruzamos nome, cidade, situação e quantas fontes
// independentes apontam para o mesmo número. A IA pode errar de empresa (matriz de outra cidade, agência do site, homônima),
// então ela nunca decide sozinha.
import { nomesCompativeis } from './sdr-analise.js';

export const PONTOS = Object.freeze({ nome: 4, cidade: 2, ativa: 1, site: 3, ia: 1, busca: 2, concordancia: 1 });
const SITUACAO_ATIVA = /^ativa$/i;

const semAcento = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
const compacto = (s) => semAcento(s).replace(/[^a-z0-9]/g, '');

/**
 * "Tatuapé Conceito" × "TATUAPE CONCEITO LTDA" → true; "Loja do Zé" × "COMERCIO DE ROUPAS JOSE LTDA" → false.
 * Além de palavras em comum, aceita um nome que contém o outro colado (instagram/site escrevem sem espaço): só de 6 letras para cima.
 */
export function nomeCombina(nome, ...outros) {
  if (nomesCompativeis(nome, ...outros)) return true;
  const a = compacto(nome);
  return a.length >= 6 && outros.some((o) => {
    const b = compacto(o);
    return b.length >= 6 && (b.includes(a) || a.includes(b));
  });
}

/** A cidade do CNPJ aparece no endereço da empresa ou na região pesquisada? */
export function cidadeCombina(municipio, ...textos) {
  const m = semAcento(municipio).trim();
  if (m.length < 3) return false;
  return textos.some((t) => semAcento(t).includes(m));
}

/**
 * @param {{nome: string, endereco?: string|null}} empresa
 * @param {Array<{cnpj: string, origens: Iterable<'site'|'ia'|'busca'>, receita: object|null}>} candidatos  `receita` null = não existe na Receita
 * @param {{local?: string}} contexto  região da pesquisa (ajuda a conferir a cidade)
 * @returns {{receita: object, origens: string[], confianca: 'alta'|'media', pontos: number, concorrentes: number} | null}
 */
export function escolherRegistro(empresa, candidatos, { local = '' } = {}) {
  const avaliados = [];
  for (const c of candidatos) {
    if (!c.receita) continue; // CNPJ que não existe na Receita: descartado
    const origens = [...new Set(c.origens)];
    const nome = nomeCombina(empresa.nome, c.receita.razaoSocial, c.receita.nomeFantasia);
    const doSite = origens.includes('site');
    if (!nome && !doSite) continue; // só a IA apontou e o nome não bate: pode ser outra empresa
    const cidade = cidadeCombina(c.receita.municipio, empresa.endereco, local);
    const ativa = SITUACAO_ATIVA.test(c.receita.situacao ?? '');
    let pontos = 0;
    if (nome) pontos += PONTOS.nome;
    if (cidade) pontos += PONTOS.cidade;
    if (ativa) pontos += PONTOS.ativa;
    for (const o of origens) pontos += PONTOS[o] ?? 0;
    pontos += Math.max(0, origens.length - 1) * PONTOS.concordancia;
    avaliados.push({ receita: c.receita, origens, pontos, nome, cidade, matriz: c.receita.matriz === true, doSite });
  }
  if (!avaliados.length) return null;
  // Mais pontos; em empate, o da mesma cidade e, depois, a matriz.
  avaliados.sort((a, b) => b.pontos - a.pontos || Number(b.cidade) - Number(a.cidade) || Number(b.matriz) - Number(a.matriz));
  const [melhor] = avaliados;
  const confianca = melhor.nome && (melhor.cidade || melhor.origens.length >= 2 || melhor.doSite) ? 'alta' : 'media';
  return { receita: melhor.receita, origens: melhor.origens, confianca, pontos: melhor.pontos, concorrentes: avaliados.length - 1 };
}
