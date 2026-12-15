// Microfone e alto-falante da ligação (aba Suporte → "Ligar"): regras puras, sem tocar no navegador, para testar em Node.
// Ex.: microfone do headset + saída pelo alto-falante do MacBook. O navegador identifica cada aparelho por um `deviceId`
// opaco; ele fica só no navegador (localStorage), NUNCA vai ao servidor.

export const CHAVE_AUDIO = 'caju_lig_audio';
export const ROTULO_PADRAO = 'Padrão do sistema';
const MAX_ROTULO = 80;
const FORMATO_ID = /^[\w+/=.:-]{1,256}$/; // ids reais são hexadecimais/base64; nada mais passa para a tela nem para o armazenamento
const idValido = (id) => FORMATO_ID.test(id) && !id.includes('..'); // sem sequência de caminho, por higiene
const IDS_PADRAO = new Set(['default', 'communications']); // atalhos do Chrome: o "padrão do sistema" já cobre

const limpar = (t) => String(t ?? '').replace(/[\u0000-\u001F\u007F​-‏‪-‮⁦-⁩﻿]/g, '').trim().slice(0, MAX_ROTULO);

/**
 * `MediaDeviceInfo[]` → listas prontas para os dois seletores. Tira os atalhos "default"/"communications" (viram a opção
 * "Padrão do sistema"), repetidos e ids estranhos; aparelho sem nome (antes de liberar o microfone) ganha "Microfone 2" etc.
 * Rótulo vem do sistema operacional (não confiável): só vai para a tela por textContent.
 */
export function separarDispositivos(infos) {
  const entradas = [];
  const saidas = [];
  const vistos = new Set();
  for (const d of Array.isArray(infos) ? infos : []) {
    const tipo = d?.kind === 'audioinput' ? entradas : d?.kind === 'audiooutput' ? saidas : null;
    const id = typeof d?.deviceId === 'string' ? d.deviceId : '';
    if (!tipo || IDS_PADRAO.has(id) || !idValido(id)) continue;
    const chave = `${d.kind}:${id}`;
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    tipo.push({ id, rotulo: limpar(d.label) || `${tipo === entradas ? 'Microfone' : 'Alto-falante'} ${tipo.length + 1}` });
  }
  return { entradas, saidas };
}

/** Câmeras (`videoinput`) com a mesma limpeza dos aparelhos de áudio: ids estranhos e repetidos caem; sem nome vira "Câmera 2". */
export function separarCameras(infos) {
  const cameras = [];
  const vistos = new Set();
  for (const d of Array.isArray(infos) ? infos : []) {
    const id = typeof d?.deviceId === 'string' ? d.deviceId : '';
    if (d?.kind !== 'videoinput' || !idValido(id) || vistos.has(id)) continue;
    vistos.add(id);
    cameras.push({ id, rotulo: limpar(d.label) || `Câmera ${cameras.length + 1}` });
  }
  return cameras;
}

/** O id guardado só vale se o aparelho ainda existe; senão, '' (padrão do sistema). */
export const idDisponivel = (id, lista) => (typeof id === 'string' && lista.some((d) => d.id === id) ? id : '');

/** Preferência guardada (texto do localStorage) → `{ entrada, saida }`; qualquer coisa fora do formato vira "padrão". */
export function lerPreferencia(texto) {
  let obj = null;
  try {
    obj = JSON.parse(texto);
  } catch {
    /* sem preferência ou corrompida */
  }
  const ok = (v) => (typeof v === 'string' && idValido(v) ? v : '');
  return { entrada: ok(obj?.entrada), saida: ok(obj?.saida) };
}

export const textoPreferencia = ({ entrada, saida }) => JSON.stringify({ entrada: entrada || '', saida: saida || '' });
