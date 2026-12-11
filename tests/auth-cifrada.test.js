// Sessão do WhatsApp cifrada em disco: o que fica gravado não pode revelar nem aceitar adulteração.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { ErroAuth, abrirAuthCifrada, apagarSessaoEmDisco, credsPareadas, derivarChave, existeSessao } from '../server/lib/auth-cifrada.js';

describe('auth cifrada (AES-256-GCM)', () => {
  let baileys;
  let pasta;
  const SEGREDO = 'segredo-de-teste-com-mais-de-32-caracteres!!';
  before(async () => {
    const b = await import('@whiskeysockets/baileys');
    baileys = { initAuthCreds: b.initAuthCreds, BufferJSON: b.BufferJSON, proto: b.proto };
  });
  after(() => pasta && rm(pasta, { recursive: true, force: true }));
  const abrir = (segredo = SEGREDO) => abrirAuthCifrada({ pasta, segredo, baileys });

  test('cria credenciais novas, grava cifrado e reabre com o mesmo segredo (Buffers voltam como Buffers)', async () => {
    pasta = await mkdtemp(join(tmpdir(), 'caju-wa-'));
    assert.equal(await existeSessao(pasta), false);
    const a = await abrir();
    assert.equal(a.temSessao, false);
    a.state.creds.registered = true;
    a.state.creds.me = { id: '5511999990000:1@s.whatsapp.net', name: 'NOME-SECRETO-DA-CONTA' };
    await a.salvarCreds();
    await a.state.keys.set({ 'pre-key': { 7: { public: Buffer.from('pub-publica'), private: Buffer.from('CHAVE-PRIVADA-EM-TEXTO') } }, session: { 'x@s.whatsapp.net.1': Buffer.from('SESSAO-SIGNAL') } });
    assert.equal(await existeSessao(pasta), true);

    const arquivos = await readdir(pasta);
    assert.ok(arquivos.length >= 3 && arquivos.every((n) => /^[0-9a-f]{64}\.bin$/.test(n)), 'nomes são hashes (nada vindo do WhatsApp vira caminho)');
    for (const n of arquivos) {
      const bruto = (await readFile(join(pasta, n))).toString('latin1');
      for (const segredo of ['NOME-SECRETO-DA-CONTA', 'CHAVE-PRIVADA-EM-TEXTO', 'SESSAO-SIGNAL', '5511999990000', 'noiseKey']) assert.ok(!bruto.includes(segredo), `${segredo} apareceu em texto puro`);
      assert.equal((await stat(join(pasta, n))).mode & 0o777, 0o600, 'arquivo só do dono');
    }
    assert.equal((await stat(pasta)).mode & 0o777, 0o700, 'pasta só do dono');

    const b = await abrir();
    assert.equal(b.temSessao, true);
    assert.equal(b.state.creds.me.name, 'NOME-SECRETO-DA-CONTA');
    assert.ok(Buffer.isBuffer(b.state.creds.noiseKey.private));
    const lidas = await b.state.keys.get('pre-key', ['7', '8']);
    assert.equal(Buffer.from(lidas['7'].private).toString(), 'CHAVE-PRIVADA-EM-TEXTO');
    assert.equal(lidas['8'], undefined);
    assert.equal(Buffer.from((await b.state.keys.get('session', ['x@s.whatsapp.net.1']))['x@s.whatsapp.net.1']).toString(), 'SESSAO-SIGNAL');
  });

  test('apagar um registro (valor nulo) remove o arquivo', async () => {
    const a = await abrir();
    await a.state.keys.set({ 'pre-key': { 7: null } });
    assert.deepEqual(await a.state.keys.get('pre-key', ['7']), {});
  });

  test('segredo errado, arquivo adulterado ou trocado de lugar: recusa ("ilegível"), nunca devolve lixo', async () => {
    const nomeDe = (tipo, id) => `${createHash('sha256').update(`${tipo}\0${id}`).digest('hex')}.bin`;
    const creds = join(pasta, nomeDe('creds', 'creds.bin'));
    const sessao = join(pasta, nomeDe('session', 'x@s.whatsapp.net.1'));
    await assert.rejects(abrir('outro-segredo-com-mais-de-32-caracteres!!!!'), (e) => e instanceof ErroAuth && e.tipo === 'ilegivel');

    const original = await readFile(creds);
    const adulterado = Buffer.from(original);
    adulterado[adulterado.length - 1] ^= 0xff; // 1 bit trocado no final
    await writeFile(creds, adulterado);
    await assert.rejects(abrir(), (e) => e instanceof ErroAuth && e.tipo === 'ilegivel', 'credenciais adulteradas');
    await writeFile(creds, original);

    const aberta = await abrir();
    const doSignal = await readFile(sessao);
    await writeFile(sessao, original); // credenciais copiadas por cima do arquivo de outro registro
    await assert.rejects(aberta.state.keys.get('session', ['x@s.whatsapp.net.1']), (e) => e instanceof ErroAuth, 'o rótulo do registro faz parte da autenticação');
    await writeFile(sessao, doSignal);
    assert.equal(Buffer.from((await aberta.state.keys.get('session', ['x@s.whatsapp.net.1']))['x@s.whatsapp.net.1']).toString(), 'SESSAO-SIGNAL');

    await writeFile(creds, Buffer.from([1, 2, 3]));
    await assert.rejects(abrir(), (e) => e instanceof ErroAuth, 'arquivo truncado');
    await writeFile(creds, original);
    await abrir(); // voltou ao normal
  });

  test('apagarSessaoEmDisco limpa a pasta (mesmo ilegível) e só mexe nos arquivos da sessão', async () => {
    await writeFile(join(pasta, 'README.txt'), 'não é da sessão');
    await apagarSessaoEmDisco(pasta);
    assert.deepEqual(await readdir(pasta), ['README.txt']);
    assert.equal(await existeSessao(pasta), false);
  });

  test('chave derivada: 32 bytes, estável e diferente por segredo', () => {
    assert.equal(derivarChave(SEGREDO).length, 32);
    assert.deepEqual(derivarChave(SEGREDO), derivarChave(SEGREDO));
    assert.notDeepEqual(derivarChave(SEGREDO), derivarChave(`${SEGREDO}x`));
  });
});

describe('credsPareadas', () => {
  test('QR pareia só com `me`; código de telefone usa `registered`; credencial nova ou vazia não conta', () => {
    assert.equal(credsPareadas({ registered: false, me: { id: '5511999990000:7@s.whatsapp.net' } }), true, 'pareado por QR');
    assert.equal(credsPareadas({ registered: true }), true, 'pareado por código');
    for (const c of [{ registered: false }, { registered: false, me: {} }, { me: { id: '' } }, { me: { id: 5 } }, null, undefined]) assert.equal(credsPareadas(c), false);
  });
});
