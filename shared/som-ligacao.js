// Som curto que toca no seu fone/alto-falante quando você liga para alguém (aba Suporte, CRM, SDR e discador).
// Regras puras (sem navegador) para testar em Node. Os sons prontos são "receitas" de notas sintetizadas na hora
// (Web Audio): nenhum arquivo externo. A escolha fica SÓ no navegador (localStorage) e nunca vai ao servidor.

export const CHAVE_SOM = 'caju_lig_som';
export const CHAVE_SOM_ARQUIVO = 'caju_lig_som_arquivo';
export const SOM_PADRAO = 'sino';
export const SOM_ARQUIVO = 'arquivo';

/** Limites do som que a pessoa envia (ele só é decodificado e tocado pelo Web Audio; nunca vira <audio src> nem vai ao servidor). */
export const ARQUIVO_SOM = Object.freeze({ maxBytes: 200 * 1024, maxSegundos: 5, maxNome: 40 });

/**
 * Cada passo: `inicio` e `duracao` em segundos; `freq` → `freqFim` opcionais (deslize); `onda`; `ganho` (0–1, já baixinho).
 * Todos terminam em menos de 1 s: é um aviso, não uma música.
 */
export const SONS = Object.freeze([
  { id: 'padrao', rotulo: 'Padrão da Twilio', passos: [] }, // não toca nada daqui: deixa o som original do sistema de ligação
  { id: 'sino', rotulo: 'Sino suave', passos: [{ inicio: 0, duracao: 0.55, freq: 880, onda: 'sine', ganho: 0.22 }, { inicio: 0.1, duracao: 0.55, freq: 1320, onda: 'sine', ganho: 0.12 }] },
  { id: 'moeda', rotulo: 'Moedinha', passos: [{ inicio: 0, duracao: 0.09, freq: 988, onda: 'square', ganho: 0.07 }, { inicio: 0.09, duracao: 0.4, freq: 1319, onda: 'square', ganho: 0.07 }] },
  { id: 'gota', rotulo: 'Gota', passos: [{ inicio: 0, duracao: 0.22, freq: 1300, freqFim: 520, onda: 'sine', ganho: 0.24 }] },
  { id: 'duplo', rotulo: 'Duplo toque', passos: [{ inicio: 0, duracao: 0.07, freq: 720, onda: 'triangle', ganho: 0.25 }, { inicio: 0.13, duracao: 0.07, freq: 720, onda: 'triangle', ganho: 0.25 }] },
  { id: 'subida', rotulo: 'Subida', passos: [{ inicio: 0, duracao: 0.1, freq: 523, onda: 'triangle', ganho: 0.22 }, { inicio: 0.1, duracao: 0.1, freq: 659, onda: 'triangle', ganho: 0.22 }, { inicio: 0.2, duracao: 0.25, freq: 784, onda: 'triangle', ganho: 0.22 }] },
  { id: 'nenhum', rotulo: 'Sem som', passos: [] },
]);

const IDS = new Set([...SONS.map((s) => s.id), SOM_ARQUIVO]);
export const somValido = (id) => typeof id === 'string' && IDS.has(id);
export const receitaDoSom = (id) => SONS.find((s) => s.id === id) ?? null;

/** Fim da receita, em segundos (para saber quanto esperar antes de soltar o contexto de áudio). */
export const duracaoDoSom = (receita) => (receita?.passos ?? []).reduce((m, p) => Math.max(m, p.inicio + p.duracao), 0);

/** Texto do localStorage → id do som. Qualquer coisa fora da lista volta ao padrão novo. */
export function lerSom(texto) {
  return somValido(texto) ? texto : SOM_PADRAO;
}

const limpar = (t) => String(t ?? '').replace(/[\u0000-\u001F\u007F​-‏‪-‮⁦-⁩﻿]/g, '').replace(/\s+/g, ' ').trim();

/** Nome do arquivo para mostrar na tela (só o nome, sem extensão, limpo e curto). */
export function nomeDoSom(nomeArquivo) {
  const base = limpar(String(nomeArquivo ?? '').replace(/^.*[\\/]/, '').replace(/\.[A-Za-z0-9]{1,5}$/, ''));
  return (base || 'Meu som').slice(0, ARQUIVO_SOM.maxNome);
}

/** O arquivo escolhido pode ser aceito? Devolve `{ ok: true }` ou `{ ok: false, motivo }` com texto para a pessoa. */
export function conferirArquivoDeSom({ tipo, bytes }) {
  if (typeof tipo !== 'string' || !tipo.startsWith('audio/')) return { ok: false, motivo: 'Escolha um arquivo de áudio (mp3, wav, m4a ou ogg).' };
  if (!Number.isFinite(bytes) || bytes <= 0) return { ok: false, motivo: 'O arquivo está vazio.' };
  if (bytes > ARQUIVO_SOM.maxBytes) return { ok: false, motivo: `O arquivo é grande demais. O limite é ${Math.round(ARQUIVO_SOM.maxBytes / 1024)} KB: use um som curto.` };
  return { ok: true };
}

/** A duração decodificada cabe? (um aviso de ligação, não uma música) */
export function conferirDuracaoDoSom(segundos) {
  if (!Number.isFinite(segundos) || segundos <= 0) return { ok: false, motivo: 'Não consegui ler a duração desse áudio.' };
  if (segundos > ARQUIVO_SOM.maxSegundos) return { ok: false, motivo: `O som tem ${segundos.toFixed(1).replace('.', ',')} s. O limite é ${ARQUIVO_SOM.maxSegundos} s.` };
  return { ok: true };
}

/** Texto guardado do arquivo → `{ nome, dados }` (dados = base64 puro) ou null. Tamanho já limitado pelo que foi gravado, conferido de novo ao ler. */
export function lerArquivoGuardado(texto) {
  let obj = null;
  try {
    obj = JSON.parse(texto);
  } catch {
    return null;
  }
  const dados = typeof obj?.dados === 'string' ? obj.dados : '';
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(dados) || dados.length > Math.ceil((ARQUIVO_SOM.maxBytes * 4) / 3) + 8) return null;
  return { nome: nomeDoSom(obj?.nome), dados };
}

export const textoArquivoGuardado = ({ nome, dados }) => JSON.stringify({ nome: nomeDoSom(nome), dados });
