// Legendas e transcrições coladas no chat da SDR IA: tira só o "ruído" de formato (números de bloco do .srt, horários, cabeçalho do .vtt,
// marcas <c>…</c>, linhas repetidas) e devolve o texto falado. NÃO traduz nem altera o conteúdo: o idioma original (inglês, russo…) segue
// intacto; quem lê (a IA) é que responde sempre em português.
// Só age quando o texto PARECE legenda (vários horários), para nunca estragar uma mensagem comum que cite uma hora.

const SETA = /^\s*(?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?\s*-->\s*(?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?(?:\s.*)?$/; // 00:01:02,000 --> 00:01:05,500
const HORARIO_SOZINHO = /^\s*(?:\d{1,2}:)?\d{1,2}:\d{2}\s*$/; // "0:03" sozinho na linha: o formato de "Mostrar transcrição" do YouTube
const INDICE = /^\s*\d{1,6}\s*$/;
const MINIMO_DE_HORARIOS = 5;

/** O texto parece uma legenda (.srt/.vtt) ou a transcrição copiada do YouTube? */
export function pareceLegenda(texto) {
  const linhas = String(texto ?? '').split('\n');
  const setas = linhas.filter((l) => SETA.test(l)).length;
  const horarios = linhas.filter((l) => HORARIO_SOZINHO.test(l)).length;
  return setas >= MINIMO_DE_HORARIOS || horarios >= MINIMO_DE_HORARIOS;
}

/** Remove cabeçalho, índices, horários e marcas de formato; junta linhas repetidas seguidas. Texto que não parece legenda volta igual. */
export function limparTranscricao(texto) {
  const original = String(texto ?? '');
  if (!pareceLegenda(original)) return original;
  const linhas = original.split('\n');
  const comSeta = linhas.some((l) => SETA.test(l));
  const saida = [];
  for (let i = 0; i < linhas.length; i++) {
    const l = linhas[i];
    if (SETA.test(l)) continue;
    if (/^\s*WEBVTT\b/.test(l) || (comSeta && /^\s*(NOTE|STYLE|REGION)\b/.test(l))) continue;
    if (HORARIO_SOZINHO.test(l)) continue;
    if (comSeta && INDICE.test(l) && SETA.test(linhas[i + 1] ?? '')) continue; // o número do bloco do .srt (só quando o horário vem logo abaixo)
    const semMarcas = l.replace(/<\/?[a-z][^>]{0,40}>/gi, '').replace(/\{\\an?\d\}/g, '').replace(/&nbsp;/g, ' ').trim();
    if (!semMarcas) {
      if (saida.at(-1) !== '') saida.push('');
      continue;
    }
    if (saida.at(-1)?.toLowerCase() === semMarcas.toLowerCase()) continue; // legenda automática repete a linha em blocos seguidos
    saida.push(semMarcas);
  }
  return saida.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
