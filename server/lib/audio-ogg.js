// Prepara o áudio gravado no navegador para ser enviado como NOTA DE VOZ do WhatsApp (OGG com Opus).
// O Chrome/Edge gravam WebM/Opus; o WhatsApp espera OGG/Opus. Como o áudio já é Opus, NÃO recodifica: só tira os pacotes do
// contêiner WebM e os coloca num contêiner Ogg (sem perda e sem programa externo). Firefox já grava OGG/Opus: só é conferido.
// Tudo que vem do navegador é tratado como não confiável: o formato é decidido pelos primeiros bytes (nunca pelo "tipo" informado),
// há teto de tamanho, de pacotes e de duração, e qualquer coisa fora do esperado vira erro 422 (nunca trava nem estoura memória).
import { AUDIO_SUPORTE } from '../../shared/audio-suporte.js';
import { ErroHttp } from './erros.js';

const recusar = (msg = 'Não consegui ler esse áudio. Grave de novo.') => new ErroHttp(422, 'AUDIO_INVALIDO', msg);

// ───────── Opus: duração de um pacote (RFC 6716, seção 3.1) ─────────
const AMOSTRAS_POR_CONFIG = (() => {
  const t = [];
  const ms = [10, 20, 40, 60, 10, 20, 40, 60, 10, 20, 40, 60, 10, 20, 10, 20, 2.5, 5, 10, 20, 2.5, 5, 10, 20, 2.5, 5, 10, 20, 2.5, 5, 10, 20];
  for (const m of ms) t.push(Math.round(m * 48)); // amostras a 48 kHz
  return t;
})();

/** Amostras (48 kHz) de um pacote Opus; lança erro se o pacote for impossível. */
export function amostrasDoPacote(p) {
  if (!p || p.length < 1) throw recusar();
  const toc = p[0];
  const quadro = AMOSTRAS_POR_CONFIG[toc >> 3];
  const codigo = toc & 3;
  let n;
  if (codigo === 0) n = 1;
  else if (codigo === 1 || codigo === 2) n = 2;
  else {
    if (p.length < 2) throw recusar();
    n = p[1] & 0x3f;
    if (n < 1) throw recusar();
  }
  const total = quadro * n;
  if (total > 5760) throw recusar(); // um pacote Opus nunca passa de 120 ms
  return total;
}

// ───────── Ogg ─────────
const TABELA_CRC = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();
function crcOgg(buf) {
  let crc = 0;
  for (let i = 0; i < buf.length; i++) crc = ((crc << 8) ^ TABELA_CRC[((crc >>> 24) ^ buf[i]) & 0xff]) >>> 0;
  return crc >>> 0;
}

/** Uma página Ogg com os `pacotes` inteiros (cada um com até 255*255 bytes por página; os nossos têm no máximo ~1,3 KB). */
function paginaOgg({ tipo, granule, serial, sequencia, pacotes }) {
  const segmentos = [];
  for (const p of pacotes) {
    let resto = p.length;
    while (resto >= 255) {
      segmentos.push(255);
      resto -= 255;
    }
    segmentos.push(resto); // o último é < 255 (0 quando o pacote tem múltiplo exato de 255)
  }
  if (segmentos.length > 255) throw new Error('página Ogg com segmentos demais');
  const dados = Buffer.concat(pacotes);
  const cab = Buffer.alloc(27 + segmentos.length);
  cab.write('OggS', 0, 'latin1');
  cab[4] = 0;
  cab[5] = tipo;
  cab.writeBigUInt64LE(BigInt(granule), 6);
  cab.writeUInt32LE(serial, 14);
  cab.writeUInt32LE(sequencia, 18);
  cab.writeUInt32LE(0, 22);
  cab[26] = segmentos.length;
  Buffer.from(segmentos).copy(cab, 27);
  const pagina = Buffer.concat([cab, dados]);
  pagina.writeUInt32LE(crcOgg(pagina), 22);
  return pagina;
}

function cabecalhoOpus({ canais, preSkip, taxa }) {
  const h = Buffer.alloc(19);
  h.write('OpusHead', 0, 'latin1');
  h[8] = 1;
  h[9] = canais;
  h.writeUInt16LE(preSkip, 10);
  h.writeUInt32LE(taxa, 12);
  h.writeInt16LE(0, 16);
  h[18] = 0; // mapeamento de canais da família 0 (mono ou estéreo)
  return h;
}
function tagsOpus() {
  const vendor = Buffer.from('Caju', 'utf8');
  const t = Buffer.alloc(8 + 4 + vendor.length + 4);
  t.write('OpusTags', 0, 'latin1');
  t.writeUInt32LE(vendor.length, 8);
  vendor.copy(t, 12);
  t.writeUInt32LE(0, 12 + vendor.length);
  return t;
}

/** Monta um arquivo OGG/Opus a partir dos pacotes Opus. Cada página leva até ~50 ms × 20 pacotes (bem abaixo do limite de segmentos). */
function empacotarOgg({ pacotes, canais, preSkip, taxa }) {
  const serial = (Math.random() * 0xffffffff) >>> 0;
  const paginas = [];
  let seq = 0;
  paginas.push(paginaOgg({ tipo: 0x02, granule: 0, serial, sequencia: seq++, pacotes: [cabecalhoOpus({ canais, preSkip, taxa })] }));
  paginas.push(paginaOgg({ tipo: 0, granule: 0, serial, sequencia: seq++, pacotes: [tagsOpus()] }));
  let grupo = [];
  let segs = 0;
  let acumulado = 0; // amostras decodificadas até o fim do grupo
  let emGrupo = 0;
  const descarregar = (ultima) => {
    if (!grupo.length) return;
    paginas.push(paginaOgg({ tipo: ultima ? 0x04 : 0, granule: acumulado, serial, sequencia: seq++, pacotes: grupo }));
    grupo = [];
    segs = 0;
  };
  for (let i = 0; i < pacotes.length; i++) {
    const p = pacotes[i];
    const s = Math.floor(p.length / 255) + 1;
    if (segs + s > 240) descarregar(false);
    grupo.push(p);
    segs += s;
    emGrupo += 1;
    acumulado += amostrasDoPacote(p);
    if (emGrupo >= 25) {
      emGrupo = 0;
      descarregar(i === pacotes.length - 1);
    }
  }
  descarregar(true);
  // se o último descarregamento não foi o da página final (grupo cheio exatamente no fim), marca a última página como EOS
  const ultima = paginas[paginas.length - 1];
  if (!(ultima[5] & 0x04)) {
    ultima[5] |= 0x04;
    ultima.writeUInt32LE(0, 22);
    ultima.writeUInt32LE(crcOgg(ultima), 22);
  }
  return { ogg: Buffer.concat(paginas), amostras: acumulado };
}

// ───────── WebM (Matroska/EBML) ─────────
const ID = { EBML: 0x1a45dfa3, SEGMENT: 0x18538067, CLUSTER: 0x1f43b675, TRACKS: 0x1654ae6b, TRACK_ENTRY: 0xae, BLOCK_GROUP: 0xa0, SIMPLE_BLOCK: 0xa3, BLOCK: 0xa1, CODEC_ID: 0x86, CODEC_PRIVATE: 0x63a2, TRACK_NUMBER: 0xd7, TRACK_TYPE: 0x83 };
const ABRIR = new Set([ID.SEGMENT, ID.CLUSTER, ID.TRACKS, ID.TRACK_ENTRY, ID.BLOCK_GROUP]); // elementos que só contêm outros (inclusive os de tamanho "desconhecido", como o Chrome grava)

function lerId(b, pos) {
  const primeiro = b[pos];
  if (primeiro === undefined || primeiro === 0) throw recusar();
  const len = Math.clz32(primeiro) - 24 + 1; // 1..4
  if (len > 4 || pos + len > b.length) throw recusar();
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 256 + b[pos + i];
  return { id: v, len };
}
function lerTamanho(b, pos) {
  const primeiro = b[pos];
  if (primeiro === undefined || primeiro === 0) throw recusar();
  const len = Math.clz32(primeiro) - 24 + 1; // 1..8
  if (pos + len > b.length) throw recusar();
  let v = primeiro & (0xff >> len);
  let todosUns = v === 0xff >> len;
  for (let i = 1; i < len; i++) {
    v = v * 256 + b[pos + i];
    if (b[pos + i] !== 0xff) todosUns = false;
  }
  return { tamanho: todosUns ? null : v, len };
}

/** Tira do WebM os pacotes Opus (na ordem) e os dados da trilha. Só aceita UMA trilha de áudio Opus, sem "lacing". */
function lerWebm(b) {
  const pacotes = [];
  let codec = null;
  let privado = null;
  let trilhaAtual = null;
  const trilhas = [];
  let pos = 0;
  let passos = 0;
  while (pos < b.length) {
    if (++passos > 200_000) throw recusar();
    const { id, len: lid } = lerId(b, pos);
    const { tamanho, len: lt } = lerTamanho(b, pos + lid);
    const dados = pos + lid + lt;
    if (ABRIR.has(id)) {
      if (id === ID.TRACK_ENTRY) {
        trilhaAtual = { numero: null, tipo: null, codec: null, privado: null };
        trilhas.push(trilhaAtual);
      }
      pos = dados; // desce: os filhos vêm logo depois
      continue;
    }
    if (tamanho === null || dados + tamanho > b.length) throw recusar();
    const corpo = b.subarray(dados, dados + tamanho);
    if (id === ID.CODEC_ID && trilhaAtual) trilhaAtual.codec = corpo.toString('latin1');
    else if (id === ID.CODEC_PRIVATE && trilhaAtual) trilhaAtual.privado = Buffer.from(corpo);
    else if (id === ID.TRACK_NUMBER && trilhaAtual) trilhaAtual.numero = corpo.reduce((a, x) => a * 256 + x, 0);
    else if (id === ID.TRACK_TYPE && trilhaAtual) trilhaAtual.tipo = corpo.reduce((a, x) => a * 256 + x, 0);
    else if (id === ID.SIMPLE_BLOCK || id === ID.BLOCK) {
      const num = lerTamanho(corpo, 0); // número da trilha (mesmo formato do tamanho)
      const inicio = num.len + 2 + 1; // + tempo (2 bytes) + flags (1 byte)
      if (num.tamanho === null || corpo.length <= inicio) throw recusar();
      const flags = corpo[num.len + 2];
      if (flags & 0x06) throw recusar(); // "lacing": o MediaRecorder não usa
      pacotes.push({ trilha: num.tamanho, dados: Buffer.from(corpo.subarray(inicio)) });
    }
    pos = dados + tamanho;
  }
  const audio = trilhas.filter((t) => t.tipo === 2 || t.codec === 'A_OPUS');
  if (trilhas.length !== 1 || audio.length !== 1 || audio[0].codec !== 'A_OPUS') throw recusar('Esse áudio não está no formato esperado (Opus).');
  codec = audio[0];
  privado = codec.privado;
  const meus = pacotes.filter((p) => p.trilha === codec.numero).map((p) => p.dados);
  if (!meus.length) throw recusar('O áudio está vazio.');
  return { pacotes: meus, privado };
}

function paramsDoOpus(privado) {
  // CodecPrivate do Opus no WebM é o próprio "OpusHead"
  if (privado && privado.length >= 19 && privado.toString('latin1', 0, 8) === 'OpusHead') {
    const canais = privado[9];
    if (canais < 1 || canais > 2 || privado[18] !== 0) throw recusar();
    return { canais, preSkip: privado.readUInt16LE(10), taxa: privado.readUInt32LE(12) || 48000 };
  }
  return { canais: 1, preSkip: 312, taxa: 48000 };
}

// ───────── Ogg que já veio pronto (Firefox) ─────────
function conferirOgg(b) {
  let pos = 0;
  let primeira = true;
  let ultimoGranule = 0n;
  let preSkip = 0;
  let paginas = 0;
  while (pos < b.length) {
    if (++paginas > 100_000) throw recusar();
    if (pos + 27 > b.length || b.toString('latin1', pos, pos + 4) !== 'OggS' || b[pos + 4] !== 0) throw recusar();
    const nseg = b[pos + 26];
    const cab = 27 + nseg;
    if (pos + cab > b.length) throw recusar();
    let corpo = 0;
    for (let i = 0; i < nseg; i++) corpo += b[pos + 27 + i];
    const fim = pos + cab + corpo;
    if (fim > b.length) throw recusar();
    const copia = Buffer.from(b.subarray(pos, fim));
    const crc = copia.readUInt32LE(22);
    copia.writeUInt32LE(0, 22);
    if (crcOgg(copia) !== crc) throw recusar();
    if (primeira) {
      primeira = false;
      const d = b.subarray(pos + cab, fim);
      if (d.length < 19 || d.toString('latin1', 0, 8) !== 'OpusHead' || d[9] < 1 || d[9] > 2) throw recusar('Esse áudio não está no formato esperado (Opus).');
      preSkip = d.readUInt16LE(10);
    }
    const g = b.readBigUInt64LE(pos + 6);
    if (g !== 0xffffffffffffffffn) ultimoGranule = g;
    pos = fim;
  }
  if (primeira) throw recusar();
  const amostras = Number(ultimoGranule) - preSkip;
  if (!(amostras > 0)) throw recusar('O áudio está vazio.');
  return { amostras };
}

/**
 * Recebe os bytes gravados pelo navegador (WebM/Opus ou OGG/Opus) e devolve `{ ogg, segundos }` pronto para o WhatsApp.
 * Lança ErroHttp 422 `AUDIO_INVALIDO` se o formato, o tamanho ou a duração não servirem.
 */
export function prepararAudioParaEnvio(dados) {
  const b = Buffer.isBuffer(dados) ? dados : Buffer.from(dados ?? []);
  if (b.length < 32) throw recusar('O áudio está vazio.');
  if (b.length > AUDIO_SUPORTE.maxBytesEnvio) throw recusar('O áudio é grande demais. Grave um áudio mais curto.');
  let ogg;
  let amostras;
  if (b.readUInt32BE(0) === ID.EBML) {
    const { pacotes, privado } = lerWebm(b);
    if (pacotes.length > 40_000) throw recusar();
    ({ ogg, amostras } = empacotarOgg({ pacotes, ...paramsDoOpus(privado) }));
  } else if (b.toString('latin1', 0, 4) === 'OggS') {
    ({ amostras } = conferirOgg(b));
    ogg = Buffer.from(b);
  } else {
    throw recusar('Esse formato de áudio não é aceito. Use o Chrome, o Edge ou o Firefox para gravar.');
  }
  const segundos = Math.max(1, Math.round(amostras / 48000));
  if (amostras / 48000 > AUDIO_SUPORTE.maxSegundos + 2) throw recusar(`O áudio passa de ${AUDIO_SUPORTE.maxSegundos / 60} minutos. Grave um áudio mais curto.`);
  return { ogg, segundos };
}

/** Lê o OGG que montamos (ou o que o WhatsApp enviou) só para conferir a duração em segundos; null se não conseguir. */
export function duracaoDoOgg(dados) {
  try {
    const { amostras } = conferirOgg(Buffer.isBuffer(dados) ? dados : Buffer.from(dados));
    return Math.max(1, Math.round(amostras / 48000));
  } catch {
    return null;
  }
}
