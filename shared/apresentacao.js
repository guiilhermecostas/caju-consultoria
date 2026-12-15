// Apresentação na reunião: a equipe sobe PDFs no painel (Agendamento → Apresentação) e o anfitrião mostra um deles na sala.
// Fonte única de limites e regras, usada pelo servidor, pelo painel e pela sala. O servidor sempre decide; a tela só adianta o aviso.

export const LIMITES_APRESENTACAO = Object.freeze({
  pdfBytes: 15 * 1024 * 1024, // cada PDF (vai em base64 no envio: ~20 MB de texto)
  paginas: 200,
  quantidade: 30, // PDFs guardados no total
  totalBytes: 150 * 1024 * 1024, // soma de todos (o banco é compartilhado: não deixar crescer sem teto)
  titulo: Object.freeze({ min: 2, max: 80 }),
  paginaMax: 1000, // teto de segurança para o número de página que chega pela rede
});

/** Título sugerido a partir do nome do arquivo: sem a extensão, sem _ e sem espaços duplicados. */
export function tituloDoArquivo(nome) {
  const base = String(nome ?? '')
    .replace(/\.pdf$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return base.slice(0, LIMITES_APRESENTACAO.titulo.max);
}

/** Número de página válido (inteiro de 1 até o total). */
export const paginaValida = (n, total) => Number.isInteger(n) && n >= 1 && n <= total;
