// Consulta de CNPJ na BrasilAPI (dados públicos da Receita Federal): razão social, situação e quadro de sócios.
// Se a BrasilAPI estiver fora do ar ou no limite, tenta a Minha Receita (mesmo formato de resposta, outra infraestrutura).
// Só mandamos o CNPJ (dado público de empresa). Nada do usuário, nada de chave. Falha de rede nunca derruba a busca.
import { normalizarCnpj } from '../../shared/sdr.js';
import { limpar } from '../lib/validacao.js';

export class ErroCnpj extends Error {
  constructor(tipo, status = 0) {
    super(`consulta de CNPJ falhou (${tipo})`);
    this.tipo = tipo; // 'rede' | 'limite' | 'servidor'
    this.status = status;
  }
}

const txt = (v, max) => limpar(String(v ?? '')).slice(0, max);
const MAX_SOCIOS = 8;

/** Resposta da BrasilAPI → só o que a tela usa, tudo higienizado e com tamanho limitado. */
export function resumirCnpj(r, cnpj) {
  const socios = (Array.isArray(r?.qsa) ? r.qsa : [])
    .map((s) => ({ nome: txt(s?.nome_socio, 100), qualificacao: txt(s?.qualificacao_socio, 60) || null }))
    .filter((s) => s.nome)
    .slice(0, MAX_SOCIOS);
  return {
    cnpj,
    razaoSocial: txt(r?.razao_social, 150) || null,
    nomeFantasia: txt(r?.nome_fantasia, 150) || null,
    situacao: txt(r?.descricao_situacao_cadastral, 30) || null,
    abertura: /^\d{4}-\d{2}-\d{2}$/.test(String(r?.data_inicio_atividade ?? '')) ? r.data_inicio_atividade : null,
    atividade: txt(r?.cnae_fiscal_descricao, 120) || null,
    municipio: txt(r?.municipio, 60) || null,
    uf: /^[A-Z]{2}$/.test(String(r?.uf ?? '')) ? r.uf : null,
    bairro: txt(r?.bairro, 60) || null,
    cep: /^\d{8}$/.test(String(r?.cep ?? '')) ? String(r.cep) : null,
    matriz: r?.identificador_matriz_filial === 1 ? true : r?.identificador_matriz_filial === 2 ? false : null, // 1 = matriz, 2 = filial
    socios,
  };
}

export function criarClienteCnpj({ baseUrl = 'https://brasilapi.com.br', reservaUrl = null, fetchFn = fetch, timeoutMs = 6000 } = {}) {
  async function pedir(url, cnpj) {
    let resp;
    try {
      resp = await fetchFn(url, { headers: { Accept: 'application/json', 'User-Agent': 'caju-sdr' }, signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
    } catch {
      throw new ErroCnpj('rede');
    }
    if (resp.status === 404 || resp.status === 400) return null;
    if (resp.status === 429) throw new ErroCnpj('limite', 429);
    if (!resp.ok) throw new ErroCnpj('servidor', resp.status);
    let json;
    try {
      json = await resp.json();
    } catch {
      throw new ErroCnpj('servidor', resp.status);
    }
    return resumirCnpj(json, cnpj);
  }

  /** → dados resumidos, ou null se o CNPJ não existe na Receita (404). Lança ErroCnpj em falha de rede/limite/servidor das DUAS fontes. */
  async function consultar(cnpjBruto) {
    const cnpj = normalizarCnpj(cnpjBruto);
    if (!cnpj) return null;
    try {
      return await pedir(`${baseUrl}/api/cnpj/v1/${cnpj}`, cnpj);
    } catch (erro) {
      if (!reservaUrl || !(erro instanceof ErroCnpj)) throw erro;
      return pedir(`${reservaUrl}/${cnpj}`, cnpj); // a reserva também pode falhar: o erro dela segue
    }
  }
  return { consultar };
}
