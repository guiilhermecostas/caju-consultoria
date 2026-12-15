// Ligação com a biblioteca do WhatsApp (Baileys). Carregada só quando alguém conecta: o servidor sobe leve
// e os testes nunca tocam na rede. Tudo que a biblioteca precisa vem de fora (sessão cifrada, logger mudo).
import { abrirAuthCifrada } from '../lib/auth-cifrada.js';

let cache = null;
export const carregarBaileys = () => (cache ??= import('@whiskeysockets/baileys'));

/** Logger que não escreve nada: a biblioteca registra identificadores e trechos de mensagens, que não podem ir parar nos logs. */
export const loggerMudo = (() => {
  const l = { level: 'silent', trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} };
  l.child = () => l;
  return l;
})();

export async function abrirAuthReal({ pasta, segredo }) {
  const baileys = await carregarBaileys();
  return abrirAuthCifrada({ pasta, segredo, baileys: { initAuthCreds: baileys.initAuthCreds, BufferJSON: baileys.BufferJSON, proto: baileys.proto } });
}

export async function criarSocketReal({ state }) {
  const b = await carregarBaileys();
  let version;
  try {
    ({ version } = await b.fetchLatestBaileysVersion());
  } catch {
    version = undefined; // sem rede para consultar: usa a versão embutida na biblioteca
  }
  return b.default({
    version,
    auth: { creds: state.creds, keys: b.makeCacheableSignalKeyStore(state.keys, loggerMudo) },
    logger: loggerMudo,
    browser: ['Caju Atendimento', 'Desktop', '1.0.0'],
    markOnlineOnConnect: false, // não aparece "online" o tempo todo e não rouba as notificações do celular
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
    printQRInTerminal: false,
  });
}

/** Baixa e decifra a mídia de uma mensagem recebida (a biblioteca fala com os servidores do WhatsApp). */
export async function baixarMidiaReal({ msg, sock }) {
  const b = await carregarBaileys();
  return b.downloadMediaMessage(msg, 'buffer', {}, { logger: loggerMudo, reuploadRequest: sock.updateMediaMessage });
}

/** QR → grade de 0/1 (uma string por linha). O navegador desenha num <canvas>: nada de HTML/SVG vindo de fora. */
export async function qrParaMatriz(texto) {
  const { default: QRCode } = await import('qrcode');
  const { modules } = QRCode.create(texto, { errorCorrectionLevel: 'L' });
  const linhas = [];
  for (let y = 0; y < modules.size; y++) {
    let linha = '';
    for (let x = 0; x < modules.size; x++) linha += modules.data[y * modules.size + x] ? '1' : '0';
    linhas.push(linha);
  }
  return { tamanho: modules.size, linhas };
}
