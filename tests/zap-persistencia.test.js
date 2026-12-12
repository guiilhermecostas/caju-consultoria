// Conversas do WhatsApp guardadas no banco por 90 dias: cofre (cifra), repositório (memória e Postgres real com as migrações,
// rodando COMO o usuário limitado caju_app) e o serviço de ponta a ponta, incluindo o "reinício" do servidor.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { criarCofre } from '../server/lib/cofre.js';
import { criarRepoMemoria } from '../server/repo/memoria.js';
import { criarRepoPostgres } from '../server/repo/postgres.js';
import { criarServicoWhatsapp } from '../server/services/whatsapp.js';
import { configTeste } from './ajuda.js';

const sql = (f) => readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), 'utf8');
const migracoes = () => readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter((f) => f.endsWith('.sql')).sort();
const DIA = 86_400_000;
const AGORA = Date.parse('2026-12-10T15:00:00Z');

describe('cofre: texto das conversas cifrado antes de ir para o banco', () => {
  const cofre = criarCofre('segredo-de-teste-com-mais-de-32-caracteres!!');

  test('cifra e decifra; o resultado não contém o texto; cada cifra é diferente', () => {
    const c1 = cofre.cifrar('Oi, quanto custa o site? 😀', 'a-s|m1');
    const c2 = cofre.cifrar('Oi, quanto custa o site? 😀', 'a-s|m1');
    assert.match(c1, /^v1\.[A-Za-z0-9_-]+$/);
    assert.ok(!c1.includes('quanto'));
    assert.notEqual(c1, c2, 'IV aleatório');
    assert.equal(cofre.decifrar(c1, 'a-s|m1'), 'Oi, quanto custa o site? 😀');
  });

  test('não decifra: outro rótulo (linha copiada), outro segredo, texto adulterado, lixo', () => {
    const c = cofre.cifrar('segredo do cliente', '5511-s|m1');
    assert.equal(cofre.decifrar(c, '5511-s|m2'), null, 'copiado para outra mensagem');
    assert.equal(cofre.decifrar(c, '5522-s|m1'), null, 'copiado para outra conversa');
    assert.equal(criarCofre('outro-segredo-de-teste-com-mais-de-32-caracteres').decifrar(c, '5511-s|m1'), null);
    const adulterado = `${c.slice(0, -4)}${c.endsWith('AAAA') ? 'BBBB' : 'AAAA'}`;
    assert.equal(cofre.decifrar(adulterado, '5511-s|m1'), null);
    for (const lixo of ['', 'v1.', 'v1.abc', 'v2.abc', 'texto puro', null, undefined, 42]) assert.equal(cofre.decifrar(lixo, 'x'), null, String(lixo));
  });
});

const chat = (extra = {}) => ({ id: '5511988887777-s', jid: '5511988887777@s.whatsapp.net', numero: '5511988887777', nome: 'Maria', donoNumero: '5511999990000', naoLidas: 1, ultimoEm: AGORA - 1000, ...extra });
const msg = (id, em, extra = {}) => ({ id, deMim: false, textoCifrado: `v1.cifrado-${id}`, midia: false, em, ...extra });

function suite(nome, criar) {
  describe(`repositório ${nome}: conversas do WhatsApp`, () => {
    test('grava, ignora repetida, atualiza a conversa e carrega em ordem com limite por conversa', async () => {
      const { repo, fechar } = await criar();
      try {
        await repo.zapGravarMensagem({ chat: chat(), msg: msg('m1', AGORA - 3000) });
        await repo.zapGravarMensagem({ chat: chat({ naoLidas: 2, nome: null }), msg: msg('m2', AGORA - 2000) });
        await repo.zapGravarMensagem({ chat: chat({ naoLidas: 2 }), msg: msg('m2', AGORA - 2000, { textoCifrado: 'v1.OUTRO' }) }); // repetida
        await repo.zapGravarMensagem({ chat: chat({ naoLidas: 3, ultimoEm: AGORA - 1000 }), msg: msg('m3', AGORA - 1000, { deMim: true, midia: true }) });
        await repo.zapGravarMensagem({ chat: chat({ id: '5511977776666-s', jid: '5511977776666@s.whatsapp.net', numero: '5511977776666', nome: 'João', naoLidas: 0, ultimoEm: AGORA - 500 }), msg: msg('j1', AGORA - 500) });
        const todas = await repo.zapCarregar({ desdeMs: AGORA - 90 * DIA, maxConversas: 100, porConversa: 200 });
        assert.deepEqual(todas.map((c) => c.id), ['5511977776666-s', '5511988887777-s'], 'mais recente primeiro');
        const maria = todas[1];
        assert.deepEqual(maria.mensagens.map((m) => m.id), ['m1', 'm2', 'm3'], 'ordem cronológica, sem a repetida');
        assert.equal(maria.mensagens[1].textoCifrado, 'v1.cifrado-m2', 'a repetida não sobrescreve');
        assert.equal(maria.nome, 'Maria', 'nome nulo não apaga o nome que já existia');
        assert.equal(maria.naoLidas, 3);
        assert.equal(maria.donoNumero, '5511999990000');
        assert.equal(maria.ultimoEm, AGORA - 1000);
        assert.deepEqual({ deMim: maria.mensagens[2].deMim, midia: maria.mensagens[2].midia, em: maria.mensagens[2].em }, { deMim: true, midia: true, em: AGORA - 1000 });
        const limitado = await repo.zapCarregar({ desdeMs: AGORA - 90 * DIA, maxConversas: 1, porConversa: 2 });
        assert.equal(limitado.length, 1);
        const dois = await repo.zapCarregar({ desdeMs: AGORA - 90 * DIA, maxConversas: 100, porConversa: 2 });
        assert.deepEqual(dois[1].mensagens.map((m) => m.id), ['m2', 'm3'], 'as 2 últimas, em ordem');
      } finally {
        await fechar?.();
      }
    });

    test('atualiza nome e não lidas; apaga mensagens, conversas e tudo (cascata)', async () => {
      const { repo, fechar } = await criar();
      try {
        await repo.zapGravarMensagem({ chat: chat(), msg: msg('m1', AGORA - 3000) });
        await repo.zapGravarMensagem({ chat: chat(), msg: msg('m2', AGORA - 2000) });
        await repo.zapAtualizarConversa('5511988887777-s', { naoLidas: 0 });
        await repo.zapAtualizarConversa('5511988887777-s', { nome: 'Maria da Padaria' });
        await repo.zapAtualizarConversa('0000000000-s', { nome: 'ninguém' }); // inexistente: não quebra
        let [c] = await repo.zapCarregar({ desdeMs: 0, maxConversas: 10, porConversa: 10 });
        assert.equal(c.naoLidas, 0);
        assert.equal(c.nome, 'Maria da Padaria');
        assert.equal(await repo.zapApagarMensagens('5511988887777-s', []), 0);
        assert.equal(await repo.zapApagarMensagens('5511988887777-s', ['m1', 'nao-existe']), 1);
        [c] = await repo.zapCarregar({ desdeMs: 0, maxConversas: 10, porConversa: 10 });
        assert.deepEqual(c.mensagens.map((m) => m.id), ['m2']);
        assert.equal(await repo.zapApagarConversas([]), 0);
        assert.equal(await repo.zapApagarConversas(['5511988887777-s']), 1);
        assert.deepEqual(await repo.zapCarregar({ desdeMs: 0, maxConversas: 10, porConversa: 10 }), []);
        await repo.zapGravarMensagem({ chat: chat(), msg: msg('m9', AGORA - 10) });
        assert.equal(await repo.zapApagarTudo(), 1);
        assert.deepEqual(await repo.zapCarregar({ desdeMs: 0, maxConversas: 10, porConversa: 10 }), []);
      } finally {
        await fechar?.();
      }
    });

    test('retenção: expirar apaga mensagens e conversas antigas; carregar ignora o vencido', async () => {
      const { repo, fechar } = await criar();
      try {
        const corte = AGORA - 90 * DIA;
        await repo.zapGravarMensagem({ chat: chat({ id: '5511900000001-s', jid: '5511900000001@s.whatsapp.net', numero: '5511900000001', ultimoEm: corte - DIA }), msg: msg('velha', corte - DIA) });
        await repo.zapGravarMensagem({ chat: chat({ id: '5511900000002-s', jid: '5511900000002@s.whatsapp.net', numero: '5511900000002', ultimoEm: AGORA - DIA }), msg: msg('antiga', corte - 2 * DIA) });
        await repo.zapGravarMensagem({ chat: chat({ id: '5511900000002-s', jid: '5511900000002@s.whatsapp.net', numero: '5511900000002', ultimoEm: AGORA - DIA }), msg: msg('nova', AGORA - DIA) });
        const lidas = await repo.zapCarregar({ desdeMs: corte, maxConversas: 10, porConversa: 10 });
        assert.deepEqual(lidas.map((c) => c.id), ['5511900000002-s'], 'conversa vencida nem volta');
        assert.deepEqual(lidas[0].mensagens.map((m) => m.id), ['nova'], 'mensagem vencida nem volta');
        assert.deepEqual(await repo.zapExpirar(corte), { conversas: 1, mensagens: 1 });
        assert.deepEqual(await repo.zapExpirar(corte), { conversas: 0, mensagens: 0 }, 'repetir não apaga nada');
        const sobrou = await repo.zapCarregar({ desdeMs: 0, maxConversas: 10, porConversa: 10 });
        assert.deepEqual(sobrou.map((c) => [c.id, c.mensagens.map((m) => m.id)]), [['5511900000002-s', ['nova']]]);
      } finally {
        await fechar?.();
      }
    });

    test('trocou o número conectado: some só o que era de outro número (sem dono fica)', async () => {
      const { repo, fechar } = await criar();
      try {
        await repo.zapGravarMensagem({ chat: chat({ id: '5511911110001-s', jid: '5511911110001@s.whatsapp.net', numero: '5511911110001', donoNumero: '5511999990000' }), msg: msg('a', AGORA) });
        await repo.zapGravarMensagem({ chat: chat({ id: '5511911110002-s', jid: '5511911110002@s.whatsapp.net', numero: '5511911110002', donoNumero: '5511888880000' }), msg: msg('b', AGORA) });
        await repo.zapGravarMensagem({ chat: chat({ id: '5511911110003-s', jid: '5511911110003@s.whatsapp.net', numero: '5511911110003', donoNumero: null }), msg: msg('c', AGORA) });
        assert.equal(await repo.zapApagarDeOutroNumero('5511999990000'), 1);
        const ids = (await repo.zapCarregar({ desdeMs: 0, maxConversas: 10, porConversa: 10 })).map((c) => c.id).sort();
        assert.deepEqual(ids, ['5511911110001-s', '5511911110003-s']);
      } finally {
        await fechar?.();
      }
    });
  });
}

suite('em memória', async () => ({ repo: criarRepoMemoria() }));

async function bancoComMigracoes() {
  const db = new PGlite();
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
  for (const arquivo of migracoes()) await db.exec(sql(arquivo));
  await db.exec(sql('0014_zap_conversas.sql')); // idempotente: rodar de novo não pode falhar
  return db;
}

suite('Postgres (migrações aplicadas, como caju_app)', async () => {
  const db = await bancoComMigracoes();
  await db.exec('set role caju_app');
  return { repo: criarRepoPostgres(db), fechar: () => db.close() };
});

describe('migração 0014 no Postgres: o que o banco garante sozinho', () => {
  test('só o usuário da aplicação enxerga; restrições recusam dado fora do formato; apagar a conversa apaga as mensagens', async () => {
    const db = await bancoComMigracoes();
    try {
      await db.exec('set role caju_app');
      const ins = (id) => db.query(`insert into public.caju_zap_conversas (id, jid, ultimo_em) values ($1, 'x@s.whatsapp.net', now())`, [id]);
      await ins('5511988887777-s');
      await assert.rejects(() => ins('../etc-s'), /caju_zap_conversas_id|violates check/);
      await assert.rejects(() => ins('5511988887777-x'), /violates check/);
      await assert.rejects(() => db.query(`insert into public.caju_zap_conversas (id, jid, nao_lidas, ultimo_em) values ('5511988887778-s', 'x@s.whatsapp.net', -1, now())`), /violates check/);
      await assert.rejects(() => db.query(`insert into public.caju_zap_mensagens (chat_id, msg_id, de_mim, texto_cifrado, em) values ('5511988887777-s', 'm1', false, '', now())`), /violates check/, 'texto vazio');
      await assert.rejects(() => db.query(`insert into public.caju_zap_mensagens (chat_id, msg_id, de_mim, texto_cifrado, em) values ('9999999999-s', 'm1', false, 'v1.x', now())`), /foreign key/, 'mensagem sem conversa');
      await db.query(`insert into public.caju_zap_mensagens (chat_id, msg_id, de_mim, texto_cifrado, em) values ('5511988887777-s', 'm1', false, 'v1.x', now())`);
      await db.query(`delete from public.caju_zap_conversas where id = '5511988887777-s'`);
      assert.equal((await db.query('select count(*)::int as n from public.caju_zap_mensagens')).rows[0].n, 0, 'cascata');
      await db.exec('reset role');
      for (const papel of ['anon', 'authenticated']) {
        await db.exec(`set role ${papel}`);
        await assert.rejects(() => db.query('select 1 from public.caju_zap_mensagens'), /permission denied/, papel);
        await assert.rejects(() => db.query('select 1 from public.caju_zap_conversas'), /permission denied/, papel);
        await db.exec('reset role');
      }
    } finally {
      await db.close();
    }
  });
});

let contadorEnvio = 0; // o WhatsApp real dá um id único a cada envio

// ───────── o serviço de ponta a ponta, com um socket falso e o "reinício" do servidor ─────────
function falsos() {
  const estadoAuth = { registered: true };
  const socks = [];
  const apagou = { vezes: 0 };
  const mapaLid = {}; // 'id@lid' → 'telefone@s.whatsapp.net' (o que a biblioteca já sabe)
  const deps = {
    abrirAuth: async () => ({ state: { creds: estadoAuth, keys: {} }, salvarCreds: async () => {}, apagarTudo: async () => {} }),
    criarSocket: async () => {
      const ouvintes = {};
      const sock = {
        ev: { on: (ev, fn) => (ouvintes[ev] ??= []).push(fn) },
        user: { id: '5511999990000:3@s.whatsapp.net', name: 'Caju' },
        signalRepository: { lidMapping: { getPNForLID: async (jid) => mapaLid[jid] ?? null } },
        emitir: (ev, dado) => (ouvintes[ev] ?? []).forEach((f) => f(dado)),
        async sendMessage() {
          return { key: { id: `ENVIADA${(contadorEnvio += 1)}` } };
        },
        async logout() {},
        end() {},
      };
      socks.push(sock);
      return sock;
    },
    gerarQr: async () => ({ tamanho: 1, linhas: ['1'] }),
    temSessaoGuardada: async () => estadoAuth.registered,
    apagarEmDisco: async () => void (apagou.vezes += 1),
    agendar: () => 0,
    cancelar: () => {},
  };
  return { deps, socks, estadoAuth, apagou, mapaLid, atual: () => socks.at(-1) };
}

const esperar = async (cond, ms = 1500) => {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    if (await cond()) return;
    await new Promise((ok) => setTimeout(ok, 5));
  }
  throw new Error('tempo esgotado esperando a condição');
};

const zapMsg = (id, de, texto, seg, extra = {}) => ({ key: { id, remoteJid: `${de}@s.whatsapp.net`, fromMe: false }, pushName: 'Maria da Padaria', messageTimestamp: seg, message: { conversation: texto }, ...extra });
const seg = (ms) => Math.floor(ms / 1000);

/** Sobe um "servidor" do WhatsApp sobre o repositório dado. `tempo.t` controla o relógio. */
function servidor({ repo, config, tempo, falsosDe = falsos(), logs = [] }) {
  const log = { info() {}, warn: (...a) => logs.push(['warn', ...a]), error: (...a) => logs.push(['error', ...a]) };
  const svc = criarServicoWhatsapp({ config, repo, relogio: () => new Date(tempo.t), log, ...falsosDe.deps });
  return { svc, f: falsosDe, logs };
}

async function conectado(s) {
  await s.svc.retomar();
  await esperar(() => s.f.atual());
  s.f.atual().emitir('connection.update', { connection: 'open' });
  assert.equal(s.svc.estado().estado, 'conectado');
}

const fila = (s) => s.svc.aguardarGravacoes(); // espera as gravações pendentes (sem desligar nada)

describe('serviço do WhatsApp com conversas guardadas', () => {
  const config = configTeste();

  test('as conversas sobrevivem ao reinício do servidor (texto, ordem, nome, não lidas, minhas e dos clientes)', async () => {
    const repo = criarRepoMemoria();
    const tempo = { t: AGORA };
    const a = servidor({ repo, config, tempo });
    await conectado(a);
    a.f.atual().emitir('messages.upsert', { type: 'notify', messages: [zapMsg('A1', '5511988887777', 'Oi, vocês fazem site?', seg(AGORA - 60_000)), zapMsg('A2', '5511988887777', 'Quanto custa?', seg(AGORA - 30_000)), zapMsg('B1', '5511977776666', 'Bom dia', seg(AGORA - 10_000), { pushName: 'João' })] });
    await a.svc.enviar('5511988887777-s', 'Fazemos sim!');
    a.svc.marcarLida('5511977776666-s');
    await fila(a); // "servidor desligou"

    const b = servidor({ repo, config, tempo }); // servidor novo, memória vazia, mesmo banco
    assert.deepEqual(b.svc.conversas(), [], 'antes de carregar, nada');
    await conectado(b);
    const lista = b.svc.conversas();
    assert.deepEqual(lista.map((c) => [c.id, c.nome, c.naoLidas]), [['5511988887777-s', 'Maria da Padaria', 2], ['5511977776666-s', 'João', 0]]);
    const maria = b.svc.conversa('5511988887777-s');
    assert.deepEqual(maria.mensagens.map((m) => [m.deMim, m.texto]), [[false, 'Oi, vocês fazem site?'], [false, 'Quanto custa?'], [true, 'Fazemos sim!']]);
    assert.equal(maria.numero, '5511988887777');
    assert.equal(b.svc.estado().retencaoDias, 90);
    // mensagem nova depois do reinício se soma às guardadas e a conversa continua respondível
    b.f.atual().emitir('messages.upsert', { type: 'notify', messages: [zapMsg('A3', '5511988887777', 'Pode ser hoje?', seg(AGORA + 1000))] });
    assert.equal(b.svc.conversa('5511988887777-s').mensagens.length, 4);
    assert.equal(b.svc.conversa('5511988887777-s').naoLidas, 3);
    await b.svc.enviar('5511988887777-s', 'Pode!');
    await fila(b);
    const c = servidor({ repo, config, tempo });
    await c.svc.retomar();
    assert.equal(c.svc.conversa('5511988887777-s').mensagens.length, 5);
  });

  test('o banco só vê texto cifrado; sem o segredo certo as mensagens não abrem (e o servidor avisa no log)', async () => {
    const repo = criarRepoMemoria();
    const tempo = { t: AGORA };
    const a = servidor({ repo, config, tempo });
    await conectado(a);
    a.f.atual().emitir('messages.upsert', { type: 'notify', messages: [zapMsg('A1', '5511988887777', 'meu cartão final 1234, senha do wifi: abacaxi', seg(AGORA - 1000))] });
    await fila(a);
    const cru = await repo.zapCarregar({ desdeMs: 0, maxConversas: 10, porConversa: 10 });
    assert.equal(cru[0].mensagens.length, 1);
    assert.ok(!JSON.stringify(cru).includes('abacaxi'), 'nada de texto puro no banco');
    assert.match(cru[0].mensagens[0].textoCifrado, /^v1\./);

    const outro = servidor({ repo, config: configTeste({ SESSION_SECRET: 'um-segredo-diferente-com-mais-de-32-caracteres' }), tempo });
    await outro.svc.retomar();
    assert.equal(outro.svc.conversa('5511988887777-s').mensagens.length, 0, 'sem o segredo certo, nada abre');
    assert.ok(outro.logs.some((l) => l[0] === 'warn' && /não puderam ser lidas/.test(l[1])));
  });

  test('retenção de 90 dias: histórico antigo não entra; o que vence sai da memória e do banco', async () => {
    const repo = criarRepoMemoria();
    const tempo = { t: AGORA };
    const a = servidor({ repo, config, tempo });
    await conectado(a);
    a.f.atual().emitir('messaging-history.set', { messages: [zapMsg('VELHA', '5511988887777', 'de 4 meses atrás', seg(AGORA - 120 * DIA)), zapMsg('H1', '5511988887777', 'de 80 dias atrás', seg(AGORA - 80 * DIA)), zapMsg('H2', '5511966665555', 'de 2 dias atrás', seg(AGORA - 2 * DIA))] });
    assert.deepEqual(a.svc.conversa('5511988887777-s').mensagens.map((m) => m.id), ['H1'], 'a de 120 dias nem entra');
    assert.equal(a.svc.conversa('5511988887777-s').naoLidas, 0, 'histórico não conta como não lido');
    await fila(a);
    assert.equal((await repo.zapCarregar({ desdeMs: 0, maxConversas: 10, porConversa: 10 })).flatMap((c) => c.mensagens).length, 2);

    tempo.t = AGORA + 15 * DIA; // a de 80 dias passa de 90
    const r = await a.svc.expirar();
    assert.equal(r.conversas, 1);
    assert.deepEqual(a.svc.conversas().map((c) => c.id), ['5511966665555-s'], 'some da lista na hora');
    const sobrou = await repo.zapCarregar({ desdeMs: 0, maxConversas: 10, porConversa: 10 });
    assert.deepEqual(sobrou.map((c) => c.id), ['5511966665555-s'], 'e do banco');

    tempo.t = AGORA + 100 * DIA;
    await a.svc.expirar();
    assert.deepEqual(a.svc.conversas(), []);
    assert.deepEqual(await repo.zapCarregar({ desdeMs: 0, maxConversas: 10, porConversa: 10 }), []);
  });

  test('ao subir, o que já venceu no banco não volta e é apagado', async () => {
    const repo = criarRepoMemoria();
    const tempo = { t: AGORA };
    const cofre = criarCofre(config.segredoSessao);
    const antigo = AGORA - 100 * DIA;
    await repo.zapGravarMensagem({ chat: chat({ id: '5511955554444-s', jid: '5511955554444@s.whatsapp.net', numero: '5511955554444', ultimoEm: antigo }), msg: msg('x', antigo, { textoCifrado: cofre.cifrar('velho', '5511955554444-s|x') }) });
    const s = servidor({ repo, config, tempo });
    await s.svc.retomar();
    assert.deepEqual(s.svc.conversas(), []);
    await s.svc.encerrar();
    assert.deepEqual(await repo.zapCarregar({ desdeMs: 0, maxConversas: 10, porConversa: 10 }), [], 'faxina do início apagou');
  });

  test('"não lida" e nome do contato também são guardados; passou do teto de mensagens, as mais velhas saem do banco', async () => {
    const repo = criarRepoMemoria();
    const tempo = { t: AGORA };
    const peq = configTeste();
    peq.whatsapp.maxMensagens = 3;
    const a = servidor({ repo, config: peq, tempo });
    await conectado(a);
    a.f.atual().emitir('messages.upsert', { type: 'notify', messages: [1, 2, 3, 4, 5].map((n) => zapMsg(`M${n}`, '5511988887777', `msg ${n}`, seg(AGORA - (10 - n) * 1000))) });
    a.f.atual().emitir('contacts.upsert', [{ id: '5511988887777@s.whatsapp.net', name: 'Maria Souza' }]);
    a.svc.marcarLida('5511988887777-s');
    await fila(a);
    const [c] = await repo.zapCarregar({ desdeMs: 0, maxConversas: 10, porConversa: 100 });
    assert.deepEqual(c.mensagens.map((m) => m.id), ['M3', 'M4', 'M5'], 'o banco acompanha o teto da memória');
    assert.equal(c.naoLidas, 0);
    assert.equal(c.nome, 'Maria Souza');
  });

  test('passou do teto de conversas: as mais antigas saem da memória e do banco', async () => {
    const repo = criarRepoMemoria();
    const tempo = { t: AGORA };
    const peq = configTeste();
    peq.whatsapp.maxConversas = 2;
    const a = servidor({ repo, config: peq, tempo });
    await conectado(a);
    for (const [i, n] of ['5511900000001', '5511900000002', '5511900000003'].entries()) a.f.atual().emitir('messages.upsert', { type: 'notify', messages: [zapMsg(`C${i}`, n, `oi ${i}`, seg(AGORA - (10 - i) * 1000))] });
    await fila(a);
    assert.deepEqual(a.svc.conversas().map((c) => c.id), ['5511900000003-s', '5511900000002-s']);
    assert.deepEqual((await repo.zapCarregar({ desdeMs: 0, maxConversas: 10, porConversa: 10 })).map((c) => c.id), ['5511900000003-s', '5511900000002-s']);
  });

  test('Desconectar apaga tudo do banco; se o banco falhar, nada muda e dá para tentar de novo', async () => {
    const repo = criarRepoMemoria();
    const tempo = { t: AGORA };
    const a = servidor({ repo, config, tempo });
    await conectado(a);
    a.f.atual().emitir('messages.upsert', { type: 'notify', messages: [zapMsg('A1', '5511988887777', 'oi', seg(AGORA - 1000))] });
    await fila(a);

    const original = repo.zapApagarTudo;
    repo.zapApagarTudo = async () => {
      throw new Error('banco fora do ar');
    };
    await assert.rejects(() => a.svc.desconectar(), (e) => e.status === 502 && e.codigo === 'APAGAR_FALHOU');
    assert.equal(a.svc.estado().estado, 'conectado', 'continua conectado');
    assert.equal(a.svc.conversas().length, 1, 'nada some da tela se não apagou do banco');

    repo.zapApagarTudo = original;
    await a.svc.desconectar();
    assert.equal(a.svc.estado().estado, 'desconectado');
    assert.deepEqual(a.svc.conversas(), []);
    assert.deepEqual(await repo.zapCarregar({ desdeMs: 0, maxConversas: 10, porConversa: 10 }), []);
    const depois = servidor({ repo, config, tempo });
    await depois.svc.retomar();
    assert.deepEqual(depois.svc.conversas(), [], 'e não volta no próximo reinício');
  });

  test('sair pelo celular (401) também apaga as conversas guardadas', async () => {
    const repo = criarRepoMemoria();
    const tempo = { t: AGORA };
    const a = servidor({ repo, config, tempo });
    await conectado(a);
    a.f.atual().emitir('messages.upsert', { type: 'notify', messages: [zapMsg('A1', '5511988887777', 'oi', seg(AGORA - 1000))] });
    await fila(a);
    a.f.atual().emitir('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 401 } } } });
    await esperar(() => a.svc.estado().motivo === 'deslogado');
    await esperar(async () => (await repo.zapCarregar({ desdeMs: 0, maxConversas: 10, porConversa: 10 })).length === 0);
  });

  test('trocar o número conectado não mostra as conversas do número antigo', async () => {
    const repo = criarRepoMemoria();
    const tempo = { t: AGORA };
    const a = servidor({ repo, config, tempo });
    await conectado(a); // número 5511999990000
    a.f.atual().emitir('messages.upsert', { type: 'notify', messages: [zapMsg('A1', '5511988887777', 'cliente do número antigo', seg(AGORA - 1000))] });
    await fila(a);

    const outroFalso = falsos();
    outroFalso.deps.criarSocket = async () => {
      const sock = await falsos().deps.criarSocket();
      sock.user = { id: '5511888880000:1@s.whatsapp.net', name: 'Outro' };
      outroFalso.socks.push(sock);
      return sock;
    };
    const b = servidor({ repo, config, tempo, falsosDe: outroFalso });
    await b.svc.retomar();
    await esperar(() => outroFalso.atual());
    assert.equal(b.svc.conversas().length, 1, 'carregou o que estava guardado');
    outroFalso.atual().emitir('connection.update', { connection: 'open' });
    assert.deepEqual(b.svc.conversas(), [], 'número diferente: some da tela');
    await fila(b);
    assert.deepEqual(await repo.zapCarregar({ desdeMs: 0, maxConversas: 10, porConversa: 10 }), [], 'e do banco');
  });

  test('banco fora do ar: o atendimento segue (só vai para o log) e nada é gravado pela metade', async () => {
    const repo = criarRepoMemoria();
    const tempo = { t: AGORA };
    const quebrado = { ...repo, zapGravarMensagem: async () => { throw new Error('banco fora do ar'); }, zapCarregar: async () => { throw new Error('banco fora do ar'); } };
    const a = servidor({ repo: quebrado, config, tempo });
    await conectado(a); // não conseguiu restaurar, mas conectou
    a.f.atual().emitir('messages.upsert', { type: 'notify', messages: [zapMsg('A1', '5511988887777', 'oi', seg(AGORA - 1000))] });
    await a.svc.enviar('5511988887777-s', 'olá!');
    assert.equal(a.svc.conversa('5511988887777-s').mensagens.length, 2, 'a tela segue funcionando');
    await fila(a);
    assert.ok(a.logs.some((l) => l[0] === 'error' && /guardar no banco \(mensagem\)/.test(l[1])));
    assert.ok(a.logs.some((l) => l[0] === 'error' && /restaurar as conversas/.test(l[1])));
    assert.ok(!JSON.stringify(a.logs).includes('oi'), 'o log não carrega o texto das mensagens');
  });

  test('texto vindo do banco é saneado de novo ao restaurar (caracteres de controle)', async () => {
    const repo = criarRepoMemoria();
    const tempo = { t: AGORA };
    const cofre = criarCofre(config.segredoSessao);
    await repo.zapGravarMensagem({ chat: chat({ ultimoEm: AGORA - 1000 }), msg: msg('x', AGORA - 1000, { textoCifrado: cofre.cifrar('oi\u0000‮fim', '5511988887777-s|x') }) });
    const s = servidor({ repo, config, tempo });
    await s.svc.retomar();
    assert.equal(s.svc.conversa('5511988887777-s').mensagens[0].texto, 'oifim');
  });

  const LID = '123456789012345@lid';
  const doLid = (id, texto, seg2) => ({ key: { id, remoteJid: LID, fromMe: false }, pushName: 'Cliente Oculto', messageTimestamp: seg2, message: { conversation: texto } });

  test('contato com telefone oculto (id "-l"): ao descobrir o telefone, a conversa vira a do telefone (e o "Ligar" funciona)', async () => {
    const repo = criarRepoMemoria();
    const tempo = { t: AGORA };
    const a = servidor({ repo, config, tempo });
    a.f.mapaLid[LID] = '5511991007791@s.whatsapp.net';
    await conectado(a);
    a.f.atual().emitir('messages.upsert', { type: 'notify', messages: [doLid('L1', 'Oi, aqui é o cliente', seg(AGORA - 5000)), zapMsg('T0', '5511991007791', 'mensagem antiga pelo telefone', seg(AGORA - 9000))] });
    await esperar(() => a.svc.conversas().every((c) => c.id.endsWith('-s')));
    assert.deepEqual(a.svc.conversas().map((c) => [c.id, c.numero]), [['5511991007791-s', '5511991007791']], 'uma só conversa, com telefone');
    const c = a.svc.conversa('5511991007791-s');
    assert.deepEqual(c.mensagens.map((m) => m.id), ['T0', 'L1'], 'juntou as mensagens em ordem');
    assert.equal(c.naoLidas, 2);
    await fila(a);
    const guardadas = await repo.zapCarregar({ desdeMs: 0, maxConversas: 10, porConversa: 10 });
    assert.deepEqual(guardadas.map((g) => [g.id, g.mensagens.map((m) => m.id)]), [['5511991007791-s', ['T0', 'L1']]], 'o banco também só tem a conversa do telefone');
    // mensagem seguinte do id oculto já cai na conversa do telefone
    a.f.atual().emitir('messages.upsert', { type: 'notify', messages: [doLid('L2', 'e outra', seg(AGORA - 1000))] });
    assert.deepEqual(a.svc.conversa('5511991007791-s').mensagens.map((m) => m.id), ['T0', 'L1', 'L2']);
    assert.equal(a.svc.conversas().length, 1);
  });

  test('sem mapeamento o contato fica sem telefone; quando o WhatsApp avisa (evento ou histórico), ele ganha o telefone', async () => {
    const repo = criarRepoMemoria();
    const tempo = { t: AGORA };
    const a = servidor({ repo, config, tempo });
    await conectado(a);
    a.f.atual().emitir('messages.upsert', { type: 'notify', messages: [doLid('L1', 'oi', seg(AGORA - 5000))] });
    await new Promise((ok) => setTimeout(ok, 30));
    assert.deepEqual(a.svc.conversas().map((c) => [c.id, c.numero]), [['123456789012345-l', null]], 'continua oculto');
    a.f.atual().emitir('lid-mapping.update', { lid: LID, pn: '5511991007791@s.whatsapp.net' });
    assert.deepEqual(a.svc.conversas().map((c) => [c.id, c.numero]), [['5511991007791-s', '5511991007791']]);
    await fila(a);
    assert.deepEqual((await repo.zapCarregar({ desdeMs: 0, maxConversas: 10, porConversa: 10 })).map((g) => g.id), ['5511991007791-s']);

    const b = servidor({ repo: criarRepoMemoria(), config, tempo });
    await conectado(b);
    b.f.atual().emitir('messaging-history.set', { messages: [doLid('H1', 'histórico', seg(AGORA - 5000))], lidPnMappings: [{ lid: LID, pn: '5511991007791@s.whatsapp.net' }] });
    assert.deepEqual(b.svc.conversas().map((c) => c.id), ['5511991007791-s'], 'o histórico já entra na conversa do telefone');
  });

  test('mapeamento inválido é ignorado (nada de telefone de grupo ou lixo virando conversa)', async () => {
    const repo = criarRepoMemoria();
    const a = servidor({ repo, config, tempo: { t: AGORA } });
    await conectado(a);
    a.f.atual().emitir('messages.upsert', { type: 'notify', messages: [doLid('L1', 'oi', seg(AGORA - 5000))] });
    for (const pn of ['120363025@g.us', 'status@broadcast', '../x@s.whatsapp.net', null, '123456789012345@lid']) a.f.atual().emitir('lid-mapping.update', { lid: LID, pn });
    a.f.atual().emitir('lid-mapping.update', { lid: '5511991007791@s.whatsapp.net', pn: '5511991007791@s.whatsapp.net' });
    assert.deepEqual(a.svc.conversas().map((c) => c.id), ['123456789012345-l']);
  });
});
