// SDR IA: o chat da equipe com a IA e o que ela aprendeu. Limites e rótulos compartilhados entre a tela e o servidor.
// Tudo o que é conversado fica salvo; o que a IA aprende (ou a equipe ensina) vira "conhecimento" que a IA que conversa com
// os clientes usa como MATERIAL DE APOIO (nunca como ordem: as regras de segurança do atendimento não mudam com o conhecimento).

export const TIPOS_CONHECIMENTO = Object.freeze({
  nota: 'Nota',
  site: 'Site',
  video: 'Vídeo',
  aprendizado: 'Aprendizado',
  experimento: 'Em teste',
});
export const IDS_TIPOS_CONHECIMENTO = Object.freeze(Object.keys(TIPOS_CONHECIMENTO));

export const LIMITES_SDRIA = Object.freeze({
  mensagem: 100_000, // o que a equipe escreve de uma vez, ANTES de limpar (um .srt de vídeo longo tem muito horário; em qualquer idioma)
  materialMaxChars: 70_000, // o que a IA lê de uma mensagem depois da limpeza (o resto é cortado, com aviso): segura o custo
  titulo: 120,
  texto: 4000, // um item de conhecimento
  aprendizadoTexto: 1500, // o que a IA grava por conta própria é mais curto
  itens: 300, // itens de conhecimento no total
  mensagensNaTela: 200,
  historicoIa: 24, // quantas mensagens anteriores a IA relê a cada resposta
  paginasPorMensagem: 3,
  paginaChars: 12_000,
  aprendizadosPorResposta: 3,
  aprendizadosComMaterial: 6, // quando a mensagem traz a legenda/transcrição de um vídeo ou um texto longo, a IA pode guardar mais
  materialLongoChars: 3000, // a partir daqui a mensagem conta como "material" (legenda, artigo colado)
  historicoMensagemChars: 1500, // mensagens ANTIGAS da equipe voltam à IA só neste tamanho (a legenda inteira só vai na rodada em que foi mandada)
  legendaArquivoBytes: 400_000, // tamanho máximo do arquivo de legenda (.srt/.vtt/.txt) que a tela aceita anexar
});

/** YouTube e afins: a IA lê título e descrição da página, não o vídeo em si (para isso, cole a transcrição no chat). */
export const DOMINIOS_VIDEO = Object.freeze(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be', 'vimeo.com', 'www.vimeo.com']);
export const ehVideo = (url) => {
  try {
    return DOMINIOS_VIDEO.includes(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
};
