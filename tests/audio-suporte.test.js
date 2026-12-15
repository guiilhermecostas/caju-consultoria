// Áudios do Suporte: remux WebM→Ogg (sem recodificar), cofre de bytes, guardar/ouvir/enviar pelas rotas e o banco (memória + Postgres real).
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { criarCofre } from '../server/lib/cofre.js';
import { duracaoDoOgg, prepararAudioParaEnvio } from '../server/lib/audio-ogg.js';
import { criarRepoMemoria } from '../server/repo/memoria.js';
import { criarRepoPostgres } from '../server/repo/postgres.js';
import { mimeDeAudio, textoDaMensagem } from '../server/services/whatsapp.js';
import { entrarComo, subir } from './ajuda.js';
import { esperar, whatsappFalso } from './zap-falso.js';

const WEBM = readFileSync(new URL('./fixtures/gravacao-chrome.webm', import.meta.url));

/** CRC32 do Ogg (polinômio 0x04C11DB7, sem inversão), para conferir cada página de verdade. */
const TABELA = Array.from({ length: 256 }, (_, i) => {
  let r = i << 24;
  for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
  return r >>> 0;
});
const crcOgg = (b) => b.reduce((c, x) => ((c << 8) ^ TABELA[((c >>> 24) ^ x) & 0xff]) >>> 0, 0) >>> 0;
function paginas(ogg) {
  const lista = [];
  let o = 0;
  while (o < ogg.length) {
    assert.equal(ogg.toString('latin1', o, o + 4), 'OggS', `página em ${o}`);
    const nSeg = ogg[o + 26];
    const tam = ogg.subarray(o + 27, o + 27 + nSeg).reduce((a, b) => a + b, 0);
    const fim = o + 27 + nSeg + tam;
    const pagina = Buffer.from(ogg.subarray(o, fim));
    const crcGuardado = pagina.readUInt32LE(22);
    pagina.writeUInt32LE(0, 22);
    assert.equal(crcOgg(pagina), crcGuardado, `CRC da página em ${o}`);
    lista.push({ flags: ogg[o + 5], granule: ogg.readBigUInt64LE(o + 6), dados: ogg.subarray(o + 27 + nSeg, fim) });
    o = fim;
  }
  return lista;
}

describe('remux de gravação do navegador para Ogg/Opus', () => {
  test('uma gravação real do Chrome vira Ogg válido: OpusHead, OpusTags, CRC de cada página, fim de fluxo e duração', () => {
    const { ogg, segundos } = prepararAudioParaEnvio(WEBM);
    const ps = paginas(ogg);
    assert.ok(ps.length >= 3);
    assert.equal(ps[0].flags & 2, 2, 'primeira página marcada como início');
    assert.equal(ps[0].dados.toString('latin1', 0, 8), 'OpusHead');
    assert.equal(ps[1].dados.toString('latin1', 0, 8), 'OpusTags');
    assert.equal(ps.at(-1).flags & 4, 4, 'última página marcada como fim');
    assert.ok(segundos >= 2 && segundos <= 3, `duração ${segundos}`);
    assert.equal(duracaoDoOgg(ogg), segundos);
  });
  test('um Ogg que já vem pronto (Firefox) passa conferido e continua igual', () => {
    const { ogg } = prepararAudioParaEnvio(WEBM);
    const { ogg: de_novo, segundos } = prepararAudioParaEnvio(ogg);
    assert.equal(Buffer.compare(ogg, de_novo), 0);
    assert.ok(segundos >= 2);
  });
  test('lixo, vazio, truncado, tipo errado e arquivo que não é áudio são recusados (422)', () => {
    const recusa = (b) => assert.throws(() => prepararAudioParaEnvio(b), (e) => e.status === 422 && e.codigo === 'AUDIO_INVALIDO', String(b?.length));
    recusa(Buffer.alloc(0));
    recusa(Buffer.from('não sou áudio, sou texto'));
    recusa(Buffer.from('%PDF-1.4 ...'));
    recusa(Buffer.alloc(5000, 7));
    recusa(WEBM.subarray(0, 40));
    recusa(WEBM.subarray(0, 300));
    const ogg = prepararAudioParaEnvio(WEBM).ogg;
    const quebrado = Buffer.from(ogg);
    quebrado[60] ^= 0xff; // um byte trocado no meio: o CRC denuncia
    recusa(quebrado);
    recusa(null);
  });
  test('mimeDeAudio só aceita tipos conhecidos e tira os parâmetros', () => {
    assert.equal(mimeDeAudio('audio/ogg; codecs=opus'), 'audio/ogg');
    assert.equal(mimeDeAudio('AUDIO/MPEG'), 'audio/mpeg');
    for (const x of ['text/html', 'audio/evil', 'application/octet-stream', '', null, undefined]) assert.equal(mimeDeAudio(x), null, String(x));
  });
  test('o áudio recebido ganha a duração na mensagem', () => {
    assert.deepEqual(textoDaMensagem({ audioMessage: { seconds: 12.4, ptt: true } }), { texto: '[Áudio]', midia: true, audio: true, segundos: 12 });
    assert.equal(textoDaMensagem({ audioMessage: { seconds: 99999 } }).segundos, 3600);
    assert.equal(textoDaMensagem({ audioMessage: {} }).segundos, 0);
  });
});

describe('cofre de bytes', () => {
  const cofre = criarCofre('segredo-de-teste-com-mais-de-32-caracteres!!', 'caju-zap-audios-v1');
  test('cifra e decifra; muda a cada vez; amarrado à mensagem; outro segredo/domínio e adulteração não abrem', () => {
    const bytes = Buffer.from([0, 1, 2, 3, 250, 251, 252, 253, 254, 255, ...Buffer.from('OggS audio de teste')]);
    const a = cofre.cifrarBytes(bytes, 'audio|1-s|M1');
    const b = cofre.cifrarBytes(bytes, 'audio|1-s|M1');
    assert.notEqual(a.toString('hex'), b.toString('hex'), 'iv novo a cada cifra');
    assert.ok(!a.includes(Buffer.from('OggS')), 'o conteúdo não aparece');
    assert.equal(Buffer.compare(cofre.decifrarBytes(a, 'audio|1-s|M1'), bytes), 0);
    assert.equal(cofre.decifrarBytes(a, 'audio|1-s|M2'), null, 'copiado para outra mensagem não abre');
    assert.equal(criarCofre('outro-segredo-com-mais-de-32-caracteres!!!!', 'caju-zap-audios-v1').decifrarBytes(a, 'audio|1-s|M1'), null);
    assert.equal(criarCofre('segredo-de-teste-com-mais-de-32-caracteres!!').decifrarBytes(a, 'audio|1-s|M1'), null, 'outro domínio não abre');
    const adulterado = Buffer.from(a);
    adulterado[adulterado.length - 1] ^= 1;
    assert.equal(cofre.decifrarBytes(adulterado, 'audio|1-s|M1'), null);
    for (const x of [null, undefined, Buffer.alloc(0), Buffer.alloc(10), 'texto']) assert.equal(cofre.decifrarBytes(x, 'audio|1-s|M1'), null);
  });
});

const AGORA = Date.UTC(2026, 11, 10, 15);
const chat = { id: '5511988887777-s', jid: '5511988887777@s.whatsapp.net', numero: '5511988887777', nome: 'Maria', donoNumero: null, naoLidas: 1, ultimoEm: AGORA };
const msgBanco = (id, extra = {}) => ({ id, deMim: false, textoCifrado: 'v1.xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', midia: true, em: AGORA, ...extra });
const dadosAudio = (n = 100) => Buffer.alloc(n, 9);

function suiteRepo(nome, criar) {
  describe(`áudios no repositório · ${nome}`, () => {
    let repo;
    let fechar;
    before(async () => ({ repo, fechar } = await criar()));
    after(() => fechar?.());

    test('grava uma vez, devolve os bytes e entra como metadado (sem bytes) na lista de conversas', async () => {
      await repo.zapGravarMensagem({ chat, msg: msgBanco('A1') });
      assert.equal(await repo.zapGravarAudio({ chatId: chat.id, msgId: 'A1', mime: 'audio/ogg', segundos: 7, dados: dadosAudio() }), true);
      assert.equal(await repo.zapGravarAudio({ chatId: chat.id, msgId: 'A1', mime: 'audio/ogg', segundos: 7, dados: dadosAudio(50) }), false, 'não reescreve');
      const r = await repo.zapObterAudio(chat.id, 'A1');
      assert.deepEqual([r.mime, r.segundos, r.dados.length], ['audio/ogg', 7, 100]);
      assert.equal(await repo.zapObterAudio(chat.id, 'NAO-EXISTE'), null);
      const [c] = await repo.zapCarregar({ desdeMs: AGORA - 1000, maxConversas: 10, porConversa: 10 });
      const m = c.mensagens.find((x) => x.id === 'A1');
      assert.deepEqual(m.audio, { mime: 'audio/ogg', segundos: 7 });
      assert.equal('dados' in m.audio, false);
      assert.ok((await repo.zapBytesDeAudios()) >= 100);
    });
    test('sem a mensagem não há áudio (false, sem lançar)', async () => {
      assert.equal(await repo.zapGravarAudio({ chatId: chat.id, msgId: 'SUMIU', mime: 'audio/ogg', segundos: 1, dados: dadosAudio() }), false);
    });
    test('apagar a mensagem apaga o áudio', async () => {
      await repo.zapGravarMensagem({ chat, msg: msgBanco('A2') });
      await repo.zapGravarAudio({ chatId: chat.id, msgId: 'A2', mime: 'audio/ogg', segundos: 3, dados: dadosAudio() });
      await repo.zapApagarMensagens(chat.id, ['A2']);
      assert.equal(await repo.zapObterAudio(chat.id, 'A2'), null);
    });
    test('apagar a conversa apaga os áudios', async () => {
      await repo.zapApagarConversas([chat.id]);
      assert.equal(await repo.zapObterAudio(chat.id, 'A1'), null);
      assert.equal(await repo.zapBytesDeAudios(), 0);
    });
  });
}
suiteRepo('memória', async () => ({ repo: criarRepoMemoria({ relogio: () => new Date(AGORA) }) }));

async function bancoPostgres() {
  const db = new PGlite();
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
  const pasta = new URL('../supabase/migrations/', import.meta.url);
  for (const f of readdirSync(pasta).filter((x) => x.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, pasta), 'utf8'));
  return { db, pasta };
}
suiteRepo('Postgres, como o usuário limitado caju_app', async () => {
  const { db } = await bancoPostgres();
  await db.exec('set role caju_app');
  return { repo: criarRepoPostgres(db), fechar: () => db.close() };
});

describe('migração 0027 (Postgres real)', () => {
  let db;
  let pasta;
  before(async () => ({ db, pasta } = await bancoPostgres()));
  after(() => db.close());
  const sql = (t, ...p) => db.query(t, p);
  const comoApp = async (fn) => {
    await db.exec('set role caju_app');
    try {
      return await fn();
    } finally {
      await db.exec('reset role');
    }
  };
  test('é idempotente', async () => {
    const f = readFileSync(new URL('0027_zap_audios.sql', pasta), 'utf8');
    await db.exec(f);
    await db.exec(f);
  });
  test('regras do banco: mensagem existente, tipo, duração e tamanho; caju_app não altera nem vê além do necessário', async () => {
    await comoApp(async () => {
      await sql(`insert into public.caju_zap_conversas (id, jid, ultimo_em) values ('5511988887777-s', 'x@s.whatsapp.net', now())`);
      await sql(`insert into public.caju_zap_mensagens (chat_id, msg_id, de_mim, texto_cifrado, em) values ('5511988887777-s', 'M1', false, 'v1.x', now())`);
      const ins = (extra = {}) => {
        const v = { msg: 'M1', mime: 'audio/ogg', seg: 5, dados: dadosAudio(40), ...extra };
        return sql('insert into public.caju_zap_audios (chat_id, msg_id, mime, segundos, dados) values ($1, $2, $3, $4, $5)', '5511988887777-s', v.msg, v.mime, v.seg, v.dados);
      };
      await assert.rejects(ins({ msg: 'NAO' }), /caju_zap_audios_mensagem/);
      await assert.rejects(ins({ mime: 'text/html' }), /caju_zap_audios_mime/);
      await assert.rejects(ins({ seg: 4000 }), /caju_zap_audios_segundos/);
      await assert.rejects(ins({ dados: Buffer.alloc(5) }), /caju_zap_audios_tamanho/);
      await ins();
      await assert.rejects(ins(), /duplicate key|unique/i);
      await assert.rejects(sql(`update public.caju_zap_audios set segundos = 9`), /permission denied/);
    });
  });
});

describe('Suporte: ouvir e enviar áudios (HTTP, WhatsApp falso)', () => {
  let s;
  let f;
  let dono;
  let baixou;
  const ID = '5511988887777-s';
  const JID = '5511988887777@s.whatsapp.net';
  const OGG = prepararAudioParaEnvio(WEBM).ogg;
  const upsert = (id, message, extra = {}) => f.atual().emitir('messages.upsert', { type: 'notify', messages: [{ key: { id, remoteJid: JID, fromMe: false }, pushName: 'Maria', messageTimestamp: Math.floor(Date.now() / 1000), message, ...extra }] });
  const audioMsg = (extra = {}) => ({ audioMessage: { mimetype: 'audio/ogg; codecs=opus', seconds: 6, ptt: true, fileLength: 4321, ...extra } });

  before(async () => {
    f = whatsappFalso();
    baixou = { chamadas: 0, bytes: OGG };
    s = await subir({ agora: new Date().toISOString(), whatsappDeps: { ...f.deps, baixarMidia: async () => (baixou.chamadas++, baixou.erro ? Promise.reject(new Error('falhou')) : baixou.bytes) } });
    dono = await entrarComo(s);
    await dono.post('/api/admin/equipe', { email: 'semzap@exemplo.com', nome: 'Sem Zap', papel: 'membro', funcao: 'sdr', permissoes: ['crm'] });
    await dono.post('/api/admin/suporte/conectar', {});
    await esperar(() => f.atual());
    f.estadoAuth.registered = true;
    f.atual().user = { id: '5511999990000:7@s.whatsapp.net', name: 'Caju' };
    f.atual().emitir('connection.update', { connection: 'open' });
  });
  after(() => s.fechar());

  test('áudio do cliente: baixa, guarda cifrado, e a equipe toca (com Range) — cabeçalhos seguros', async () => {
    upsert('AUD1', audioMsg());
    await esperar(async () => (await dono.get(`/api/admin/suporte/conversas/${ID}`)).json.mensagens?.[0]?.audio?.ok === true);
    const conv = (await dono.get(`/api/admin/suporte/conversas/${ID}`)).json;
    assert.deepEqual(conv.mensagens[0].audio, { segundos: 6, ok: true });
    assert.equal(conv.mensagens[0].texto, '[Áudio]');
    const r = await fetch(`${s.url}/api/admin/suporte/conversas/${ID}/mensagens/AUD1/audio`, { headers: { Cookie: dono.cookie?.() ?? '' } }).catch(() => null);
    const via = await dono.get(`/api/admin/suporte/conversas/${ID}/mensagens/AUD1/audio`);
    assert.equal(via.status, 200);
    assert.equal(via.headers.get('content-type'), 'audio/ogg');
    assert.equal(via.headers.get('x-content-type-options'), 'nosniff');
    assert.match(via.headers.get('cache-control'), /no-store/);
    assert.equal(Buffer.compare(Buffer.from(await via.resposta.arrayBuffer()), OGG), 0, 'os mesmos bytes que o WhatsApp entregou');
    void r;
  });
  test('Range devolve só o pedaço (206) e faixa impossível dá 416', async () => {
    const pedaco = await dono.get(`/api/admin/suporte/conversas/${ID}/mensagens/AUD1/audio`, { Range: 'bytes=0-9' });
    assert.equal(pedaco.status, 206);
    assert.equal(pedaco.headers.get('content-range'), `bytes 0-9/${OGG.length}`);
    assert.equal((await pedaco.resposta.arrayBuffer()).byteLength, 10);
    const fim = await dono.get(`/api/admin/suporte/conversas/${ID}/mensagens/AUD1/audio`, { Range: 'bytes=-5' });
    assert.equal(fim.status, 206);
    assert.equal((await fim.resposta.arrayBuffer()).byteLength, 5);
    assert.equal((await dono.get(`/api/admin/suporte/conversas/${ID}/mensagens/AUD1/audio`, { Range: `bytes=${OGG.length + 5}-` })).status, 416);
  });
  test('o banco só tem o áudio cifrado', async () => {
    const [c] = await s.repo.zapCarregar({ desdeMs: 0, maxConversas: 10, porConversa: 10 });
    const m = c.mensagens.find((x) => x.id === 'AUD1');
    assert.equal(m.audio.mime, 'audio/ogg');
    const bruto = await s.repo.zapObterAudio(ID, 'AUD1');
    assert.ok(!bruto.dados.includes(Buffer.from('OggS')), 'sem o conteúdo legível');
  });
  test('o download que falha deixa só o "[Áudio]" (sem player) e não derruba nada', async () => {
    baixou.erro = true;
    upsert('AUD2', audioMsg());
    await esperar(() => baixou.chamadas >= 2);
    await new Promise((ok) => setTimeout(ok, 50));
    const conv = (await dono.get(`/api/admin/suporte/conversas/${ID}`)).json;
    assert.equal(conv.mensagens.find((m) => m.id === 'AUD2').audio.ok, false);
    assert.equal((await dono.get(`/api/admin/suporte/conversas/${ID}/mensagens/AUD2/audio`)).status, 404);
    baixou.erro = false;
  });
  test('tipo desconhecido, áudio longo demais e arquivo grande demais nem são baixados', async () => {
    const antes = baixou.chamadas;
    upsert('AUD3', audioMsg({ mimetype: 'text/html' }));
    upsert('AUD4', audioMsg({ seconds: 5000 }));
    upsert('AUD5', audioMsg({ fileLength: 50_000_000 }));
    await new Promise((ok) => setTimeout(ok, 80));
    assert.equal(baixou.chamadas, antes);
  });
  test('ids inventados e conversas que não existem dão 404/422, nunca erro 500', async () => {
    assert.equal((await dono.get(`/api/admin/suporte/conversas/${ID}/mensagens/NAO-TEM/audio`)).status, 404);
    assert.equal((await dono.get(`/api/admin/suporte/conversas/${ID}/mensagens/..%2F..%2Fx/audio`)).status, 422);
    assert.equal((await dono.get(`/api/admin/suporte/conversas/5511900000000-s/mensagens/AUD1/audio`)).status, 404);
    assert.equal((await dono.get(`/api/admin/suporte/conversas/xx/mensagens/AUD1/audio`)).status, 422);
    assert.equal((await dono.get(`/api/admin/suporte/conversas/${ID}/mensagens/AUD1/audio`)).status, 200);
  });
  test('enviar recado de voz: o WhatsApp recebe OGG/Opus como nota de voz, a conversa mostra e dá para ouvir', async () => {
    s.avancar(120_000); // o relógio do servidor de teste é fixo: anda para a resposta ficar depois das mensagens do cliente
    const b64 = WEBM.toString('base64');
    const r = await dono.post(`/api/admin/suporte/conversas/${ID}/audios`, { audio: b64, ondas: [0, 10, 50, 100] });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const env = f.atual().enviados.at(-1);
    assert.equal(env.jid, JID);
    assert.equal(env.ptt, true);
    assert.equal(env.mimetype, 'audio/ogg; codecs=opus');
    assert.ok(Buffer.isBuffer(env.audio) && env.audio.toString('latin1', 0, 4) === 'OggS');
    assert.ok(env.seconds >= 2);
    assert.deepEqual([...env.waveform], [0, 10, 50, 100]);
    const minha = r.json.mensagens.at(-1);
    assert.equal(minha.deMim, true);
    assert.equal(minha.audio.ok, true);
    const tocar = await dono.get(`/api/admin/suporte/conversas/${ID}/mensagens/${minha.id}/audio`);
    assert.equal(tocar.status, 200);
    assert.equal(Buffer.compare(Buffer.from(await tocar.resposta.arrayBuffer()), env.audio), 0);
  });
  test('recusas: sem login, sem a área, arquivo que não é áudio, base64 inválido, campo extra, WhatsApp desconectado e áudio enorme', async () => {
    const semLogin = await fetch(`${s.url}/api/admin/suporte/conversas/${ID}/audios`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: s.url }, body: JSON.stringify({ audio: 'A'.repeat(200) }) });
    assert.equal(semLogin.status, 401);
    const semArea = await entrarComo(s, 'semzap@exemplo.com');
    assert.equal((await semArea.post(`/api/admin/suporte/conversas/${ID}/audios`, { audio: WEBM.toString('base64') })).status, 403);
    const falso = (await dono.post(`/api/admin/suporte/conversas/${ID}/audios`, { audio: Buffer.from('%PDF-1.4 isto não é áudio '.repeat(20)).toString('base64') }));
    assert.equal(falso.status, 422);
    assert.equal(falso.json.codigo ?? falso.json.erro?.codigo, 'AUDIO_INVALIDO');
    assert.equal((await dono.post(`/api/admin/suporte/conversas/${ID}/audios`, { audio: '***não-é-base64***'.repeat(10) })).status, 422);
    assert.equal((await dono.post(`/api/admin/suporte/conversas/${ID}/audios`, { audio: WEBM.toString('base64'), outro: 1 })).status, 422);
    assert.equal((await dono.post(`/api/admin/suporte/conversas/${ID}/audios`, { audio: WEBM.toString('base64'), ondas: Array(65).fill(1) })).status, 422);
    assert.equal((await dono.post(`/api/admin/suporte/conversas/5511900000000-s/audios`, { audio: WEBM.toString('base64') })).status, 404);
    const gigante = await dono.post(`/api/admin/suporte/conversas/${ID}/audios`, { audio: 'A'.repeat(4_500_000) });
    assert.ok([413, 422].includes(gigante.status), `status ${gigante.status}`);
    f.atual().emitir('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 500 } } } });
    await new Promise((ok) => setTimeout(ok, 20));
    assert.equal((await dono.post(`/api/admin/suporte/conversas/${ID}/audios`, { audio: WEBM.toString('base64') })).status, 409);
  });
});
