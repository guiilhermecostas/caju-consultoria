// Exportar tabelas em CSV (SDR e KPI). BOM + ";" = abre certo no Excel em português.
import { el } from './dom.js';

/**
 * Uma célula do CSV. Planilhas executam texto que começa com = + - @ como fórmula: um nome de empresa (ou de nicho) malicioso
 * viraria ataque. Neutralizamos com um apóstrofo na frente.
 */
export const celulaCsv = (v) => {
  let t = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return /[";\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

export const montarCsv = (cabecalho, linhas) => `﻿${[cabecalho, ...linhas].map((l) => l.map(celulaCsv).join(';')).join('\r\n')}\r\n`;

/** "Barbearia - Pinheiros" → "barbearia-pinheiros" (nome de arquivo seguro). */
export const nomeSeguro = (texto) => String(texto ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);

export function baixarCsv(nomeDoArquivo, cabecalho, linhas) {
  const url = URL.createObjectURL(new Blob([montarCsv(cabecalho, linhas)], { type: 'text/csv;charset=utf-8' }));
  const a = el('a', { href: url, download: nomeDoArquivo });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
