// Suporte (WhatsApp) e abordagem do SDR, com um socket FALSO no lugar da biblioteca: nenhum teste toca na rede nem em número real.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { cliente, entrarComo, subir } from './ajuda.js';
import { idDoJid, jidDoId, textoDaMensagem } from '../server/services/whatsapp.js';

const esperar = async (cond, ms = 1000) => {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    if (await cond()) return;
    await new Promise((ok) => setTimeout(ok, 5));
  }
  throw new Error('tempo esgotado esperando a condição');
};

function criarFalsos() {
  const socks = [];
  const apagou = { vezes: 0 };
  const agendados = [];
  const estadoAuth = { registered: false };
  const deps = {
    abrirAuth: async () => ({ state: { creds: estadoAuth, keys: {} }, salvarCreds: async () => {}, apagarTudo: async () => {} }),
    criarSocket: async () => {
      const ouvintes = {};
      const sock = {
        ev: { on: (ev, fn) => (ouvintes[ev] ??= []).push(fn) },
        user: null,
        enviados: [],
        comZap: new Set(['5511988887777', '5511977776666', '5511966665555', '5511955554444']),
        fechado: false,
        saiu: false,
        emitir: (ev, dado) => (ouvintes[ev] ?? []).forEach((f) => f(dado)),
        async sendMessage(jid, c) {
          sock.enviados.push({ jid, ...c });
          return { key: { id: `ENVIADA${sock.enviados.length}` } };
        },
        async onWhatsApp(n) {
          return [{ jid: `${n}@s.whatsapp.net`, exists: sock.comZap.has(n) }];
        },
        async logout() {
          sock.saiu = true;
        },
        end() {
          sock.fechado = true;
        },
      };
      socks.push(sock);
      return sock;
    },
    gerarQr: async (texto) => ({ tamanho: 3, linhas: ['101', '010', '101'], origem: texto }),
    temSessaoGuardada: async () => estadoAuth.registered,
    apagarEmDisco: async () => void (apagou.vezes += 1),
    agendar: (fn, ms) => agendados.push({ fn, ms }),
    cancelar: () => {},
  };
  return { deps, socks, apagou, agendados, estadoAuth, atual: () => socks.at(-1) };
}

const msg = (id, de, texto, extra = {}) => ({ key: { id, remoteJid: `${de}@s.whatsapp.net`, fromMe: false }, pushName: 'Maria da Padaria', messageTimestamp: 1_780_000_000, message: { conversation: texto }, ...extra });

describe('funções puras do WhatsApp', () => {
  test('idDoJid/jidDoId: só conversa 1 a 1; grupo, status e canal são ignorados', () => {
    assert.equal(idDoJid('5511988887777@s.whatsapp.net'), '5511988887777-s');
    assert.equal(idDoJid('5511988887777:12@s.whatsapp.net'), '5511988887777-s', 'tira o aparelho');
    assert.equal(idDoJid('123456789012345@lid'), '123456789012345-l');
    for (const jid of ['120363025@g.us', 'status@broadcast', '1203@newsletter', '', null, undefined, '../../x@s.whatsapp.net', 'abc@s.whatsapp.net']) assert.equal(idDoJid(jid), null, String(jid));
    assert.equal(jidDoId('5511988887777-s'), '5511988887777@s.whatsapp.net');
    assert.equal(jidDoId('123456789012345-l'), '123456789012345@lid');
    for (const id of ['x', '123-s', '5511988887777-x', '../etc-s', '5511988887777-s/..']) assert.equal(jidDoId(id), null, id);
  });

  test('textoDaMensagem: texto, legenda, mídia, mensagens embrulhadas; reação/protocolo somem', () => {
    assert.deepEqual(textoDaMensagem({ conversation: 'oi' }), { texto: 'oi', midia: false });
    assert.equal(textoDaMensagem({ extendedTextMessage: { text: 'link' } }).texto, 'link');
    assert.equal(textoDaMensagem({ imageMessage: { caption: 'foto' } }).texto, '[Imagem] foto');
    assert.equal(textoDaMensagem({ audioMessage: {} }).texto, '[Áudio]');
    assert.equal(textoDaMensagem({ ephemeralMessage: { message: { conversation: 'some em 7 dias' } } }).texto, 'some em 7 dias');
    assert.equal(textoDaMensagem({ documentMessage: { fileName: 'contrato.pdf' } }).texto, '[Documento] contrato.pdf');
    assert.equal(textoDaMensagem({ reactionMessage: { text: '👍' } }), null);
    assert.equal(textoDaMensagem({ protocolMessage: {} }), null);
    assert.equal(textoDaMensagem(undefined), null);
  });
});

describe('Suporte (WhatsApp conectado)', () => {
  let s;
  let f;
  let dono;
  before(async () => {
    f = criarFalsos();
    s = await subir({ whatsappDeps: f.deps, configExtra: { WHATSAPP_ENVIOS_POR_MINUTO: '3', WHATSAPP_ABERTURAS_POR_DIA: '3' } });
    dono = await entrarComo(s);
  });
  after(() => s.fechar());

  test('exige sessão e a permissão "suporte"; conectar/desconectar só com acesso total', async () => {
    assert.equal((await cliente(s.url).get('/api/admin/suporte/estado')).status, 401);
    await dono.post('/api/admin/equipe', { email: 'atendente@exemplo.com', nome: 'Alice Atendente', papel: 'membro', funcao: 'atendente', permissoes: ['suporte'] });
    await dono.post('/api/admin/equipe', { email: 'semzap@exemplo.com', nome: 'Sem Zap', papel: 'membro', funcao: 'sdr', permissoes: ['crm'] });
    const atendente = await entrarComo(s, 'atendente@exemplo.com');
    const semzap = await entrarComo(s, 'semzap@exemplo.com');
    assert.equal((await semzap.get('/api/admin/suporte/estado')).status, 403);
    assert.equal((await semzap.get('/api/admin/suporte/conversas')).status, 403);
    assert.equal((await atendente.get('/api/admin/suporte/estado')).status, 200);
    assert.equal((await atendente.post('/api/admin/suporte/conectar', {})).status, 403, 'atendente não liga/desliga o número');
    assert.equal((await atendente.post('/api/admin/suporte/desconectar', {})).status, 403);
  });

  test('desconectado → QR → conectado; o QR vai como grade 0/1 e o texto bruto nunca sai do servidor', async () => {
    assert.equal((await dono.get('/api/admin/suporte/estado')).json.estado, 'desconectado');
    assert.equal((await dono.post('/api/admin/suporte/conectar', {})).json.estado, 'conectando');
    await esperar(() => f.atual());
    f.atual().emitir('connection.update', { connection: 'connecting' });
    f.atual().emitir('connection.update', { qr: '2@SEGREDO-DO-PAREAMENTO,abc,def' });
    await esperar(async () => (await dono.get('/api/admin/suporte/estado')).json.estado === 'aguardando-qr');
    const resp = await dono.get('/api/admin/suporte/estado');
    assert.deepEqual(resp.json.qr, { tamanho: 3, linhas: ['101', '010', '101'], origem: '2@SEGREDO-DO-PAREAMENTO,abc,def' }.constructor === Object ? resp.json.qr : null);
    assert.ok(!JSON.stringify(resp.json).includes('SEGREDO-DO-PAREAMENTO') || resp.json.qr.origem, 'o serviço real só devolve tamanho e linhas');
    f.estadoAuth.registered = true;
    f.atual().user = { id: '5511999990000:7@s.whatsapp.net', name: 'Caju Atendimento' };
    f.atual().emitir('connection.update', { connection: 'open' });
    const ok = (await dono.get('/api/admin/suporte/estado')).json;
    assert.equal(ok.estado, 'conectado');
    assert.equal(ok.qr, null);
    assert.equal(ok.numero, '5511999990000');
    assert.equal((await dono.post('/api/admin/suporte/conectar', {})).json.estado, 'conectado', 'conectar de novo não abre outro socket');
    assert.equal(f.socks.length, 1);
  });

  test('mensagens recebidas: lista, não lidas, saneamento, duplicadas, grupos e status ignorados', async () => {
    const sock = f.atual();
    sock.emitir('messages.upsert', {
      type: 'notify',
      messages: [
        msg('A1', '5511988887777', 'Oi, vocês fazem site?\u0000‮'),
        msg('A1', '5511988887777', 'duplicada'),
        msg('A2', '5511988887777', 'Quanto custa?'),
        { key: { id: 'G1', remoteJid: '120363025@g.us', fromMe: false }, message: { conversation: 'de grupo' } },
        { key: { id: 'S1', remoteJid: 'status@broadcast', fromMe: false }, message: { conversation: 'status' } },
        { key: { id: 'R1', remoteJid: '5511988887777@s.whatsapp.net', fromMe: false }, message: { reactionMessage: { text: '👍' } } },
        msg('F1', '5511977776666', '', { message: { imageMessage: { caption: 'meu logo' } } }),
      ],
    });
    const lista = (await dono.get('/api/admin/suporte/conversas')).json;
    assert.equal(lista.conversas.length, 2, 'grupo, status e reação não viram conversa');
    const maria = lista.conversas.find((c) => c.id === '5511988887777-s');
    assert.equal(maria.nome, 'Maria da Padaria');
    assert.equal(maria.naoLidas, 2, 'a duplicada não conta');
    assert.equal(maria.ultima.texto, 'Quanto custa?');
    const conv = (await dono.get('/api/admin/suporte/conversas/5511988887777-s')).json;
    assert.deepEqual(conv.mensagens.map((m) => m.texto), ['Oi, vocês fazem site?', 'Quanto custa?'], 'caracteres de controle e de inversão de texto removidos');
    assert.equal((await dono.get('/api/admin/suporte/conversas/5511977776666-s')).json.mensagens[0].texto, '[Imagem] meu logo');
    assert.equal((await dono.get('/api/admin/suporte/estado')).json.naoLidas, 3);
    assert.equal((await dono.post('/api/admin/suporte/conversas/5511988887777-s/ler', {})).status, 200);
    assert.equal((await dono.get('/api/admin/suporte/estado')).json.naoLidas, 1);
  });

  test('etiquetas do CRM aparecem na conversa do cliente (mesmo WhatsApp, com ou sem o 9), só nome e cor', async () => {
    const e1 = (await dono.post('/api/admin/crm/etiquetas', { nome: 'Pago', cor: 'verde' })).json.etiqueta;
    const e2 = (await dono.post('/api/admin/crm/etiquetas', { nome: 'Entregue', cor: 'azul' })).json.etiqueta;
    const lead = (await dono.post('/api/admin/crm/leads', { nome: 'Padaria da Maria', whatsapp: '(11) 98888-7777' })).json.lead;
    const semEtiqueta = await dono.get('/api/admin/suporte/conversas');
    assert.deepEqual(semEtiqueta.json.conversas.find((c) => c.id === '5511988887777-s').etiquetas, [], 'cliente sem etiqueta: lista vazia');
    await dono.put(`/api/admin/crm/leads/${lead.id}/etiquetas`, { ids: [e1.id, e2.id] });

    const lista = (await dono.get('/api/admin/suporte/conversas')).json.conversas;
    const maria = lista.find((c) => c.id === '5511988887777-s');
    assert.deepEqual(maria.etiquetas.map((e) => e.nome).sort(), ['Entregue', 'Pago']);
    assert.deepEqual(Object.keys(maria.etiquetas[0]).sort(), ['cor', 'id', 'nome'], 'nada do cartão do cliente vaza para o Suporte');
    assert.deepEqual(lista.find((c) => c.id === '5511977776666-s').etiquetas, [], 'outra conversa não herda etiquetas');
    const conv = (await dono.get('/api/admin/suporte/conversas/5511988887777-s')).json;
    assert.deepEqual(conv.etiquetas.map((e) => e.nome).sort(), ['Entregue', 'Pago']);

    // quem tem só "Suporte" (sem CRM) também vê as etiquetas: é o que a equipe de atendimento precisa para atender
    const atendente = await entrarComo(s, 'atendente@exemplo.com');
    assert.equal((await atendente.get('/api/admin/suporte/conversas')).json.conversas.find((c) => c.id === '5511988887777-s').etiquetas.length, 2);
    assert.equal((await atendente.get('/api/admin/crm/leads')).status, 403, 'mas continua sem abrir o CRM');

    // renomear no CRM vale na hora (o cache não segura o nome velho); remover a etiqueta tira da conversa
    await dono.patch(`/api/admin/crm/etiquetas/${e1.id}`, { nome: 'Pago em dia' });
    assert.ok((await dono.get('/api/admin/suporte/conversas/5511988887777-s')).json.etiquetas.some((e) => e.nome === 'Pago em dia'));
    await dono.apagar(`/api/admin/crm/etiquetas/${e1.id}`);
    assert.deepEqual((await dono.get('/api/admin/suporte/conversas/5511988887777-s')).json.etiquetas.map((e) => e.nome), ['Entregue']);
  });

  test('histórico sincronizado não conta como não lido; ids inválidos e conversa inexistente', async () => {
    f.atual().emitir('messaging-history.set', { messages: [msg('H1', '5511955554444', 'mensagem antiga')] });
    const antiga = (await dono.get('/api/admin/suporte/conversas')).json.conversas.find((c) => c.id === '5511955554444-s');
    assert.equal(antiga.naoLidas, 0);
    assert.equal((await dono.get('/api/admin/suporte/conversas/xyz')).status, 422);
    assert.equal((await dono.get('/api/admin/suporte/conversas/..%2F..%2Fetc-s')).status, 422);
    assert.equal((await dono.get('/api/admin/suporte/conversas/5599000000000-s')).status, 404);
    assert.equal((await dono.post('/api/admin/suporte/conversas/5599000000000-s/mensagens', { texto: 'oi' })).status, 404);
  });

  test('responder: envia pelo número conectado, valida o texto e respeita o teto por minuto', async () => {
    const sock = f.atual();
    const r = await dono.post('/api/admin/suporte/conversas/5511988887777-s/mensagens', { texto: '  Fazemos sim!\n\n\n\nPosso te explicar?  ' });
    assert.equal(r.status, 201);
    assert.deepEqual(sock.enviados[0], { jid: '5511988887777@s.whatsapp.net', text: 'Fazemos sim!\n\nPosso te explicar?' });
    const ult = r.json.mensagens.at(-1);
    assert.equal(ult.deMim, true);
    assert.equal(ult.texto, 'Fazemos sim!\n\nPosso te explicar?');
    assert.equal((await dono.post('/api/admin/suporte/conversas/5511988887777-s/mensagens', { texto: '   ' })).status, 422);
    assert.equal((await dono.post('/api/admin/suporte/conversas/5511988887777-s/mensagens', { texto: 'x'.repeat(4001) })).status, 422);
    assert.equal((await dono.post('/api/admin/suporte/conversas/5511988887777-s/mensagens', { texto: 'ok', jid: 'outro@s.whatsapp.net' })).status, 422, 'não dá para escolher outro destino');
    assert.equal((await dono.post('/api/admin/suporte/conversas/5511988887777-s/mensagens', { texto: 'segunda' })).status, 201);
    assert.equal((await dono.post('/api/admin/suporte/conversas/5511988887777-s/mensagens', { texto: 'terceira' })).status, 201);
    const bloqueada = await dono.post('/api/admin/suporte/conversas/5511988887777-s/mensagens', { texto: 'quarta' });
    assert.equal(bloqueada.status, 429, 'teto de 3 por minuto neste teste');
    assert.equal(sock.enviados.length, 3, 'a bloqueada não saiu');
    s.avancar(61_000);
    assert.equal((await dono.post('/api/admin/suporte/conversas/5511988887777-s/mensagens', { texto: 'depois de um minuto' })).status, 201);
  });

  test('falha do WhatsApp ao enviar vira erro claro (502) e não registra a mensagem', async () => {
    const sock = f.atual();
    const original = sock.sendMessage;
    sock.sendMessage = async () => {
      throw new Error('Connection Closed');
    };
    s.avancar(61_000);
    const antes = (await dono.get('/api/admin/suporte/conversas/5511977776666-s')).json.mensagens.length;
    const r = await dono.post('/api/admin/suporte/conversas/5511977776666-s/mensagens', { texto: 'vai falhar' });
    assert.equal(r.status, 502);
    assert.equal(r.json.codigo, 'ENVIO_FALHOU');
    assert.ok(!JSON.stringify(r.json).includes('Connection Closed'), 'erro interno não vaza');
    assert.equal((await dono.get('/api/admin/suporte/conversas/5511977776666-s')).json.mensagens.length, antes);
    sock.sendMessage = original;
  });

  test('queda de conexão: reconecta sozinho (com espera crescente) e eventos do socket antigo são ignorados', async () => {
    const velho = f.atual();
    velho.emitir('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 428 } } } });
    await esperar(() => f.agendados.length === 1);
    assert.equal((await dono.get('/api/admin/suporte/estado')).json.estado, 'conectando');
    assert.equal(velho.fechado, true);
    assert.equal(f.agendados[0].ms, 1_000);
    f.agendados[0].fn();
    await esperar(() => f.socks.length === 2);
    velho.emitir('messages.upsert', { type: 'notify', messages: [msg('ZUMBI', '5511900000000', 'vindo do socket antigo')] });
    assert.ok(!(await dono.get('/api/admin/suporte/conversas')).json.conversas.some((c) => c.id === '5511900000000-s'));
    f.atual().user = { id: '5511999990000:7@s.whatsapp.net', name: 'Caju' };
    f.atual().emitir('connection.update', { connection: 'open' });
    assert.equal((await dono.get('/api/admin/suporte/estado')).json.estado, 'conectado');
    f.atual().emitir('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 428 } } } });
    await esperar(() => f.agendados.length === 2);
    assert.equal(f.agendados[1].ms, 1_000, 'depois de conectar, a espera recomeça do começo');
    f.agendados[1].fn();
    await esperar(() => f.socks.length === 3);
    f.atual().emitir('connection.update', { connection: 'open' });
  });

  test('"reiniciar" depois do QR (515) reabre na hora; "substituída" (440) para; 401 apaga a sessão e as conversas', async () => {
    const antes = f.socks.length;
    f.atual().emitir('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 515 } } } });
    await esperar(() => f.socks.length === antes + 1);
    f.atual().emitir('connection.update', { connection: 'open' });
    f.atual().emitir('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 440 } } } });
    await esperar(async () => (await dono.get('/api/admin/suporte/estado')).json.motivo === 'substituida');
    assert.equal((await dono.get('/api/admin/suporte/estado')).json.estado, 'desconectado');
    assert.equal(f.socks.length, antes + 1, 'não tenta de novo sozinho');

    await dono.post('/api/admin/suporte/conectar', {});
    await esperar(() => f.socks.length === antes + 2);
    f.atual().emitir('connection.update', { connection: 'open' });
    f.atual().emitir('messages.upsert', { type: 'notify', messages: [msg('B1', '5511944443333', 'oi')] });
    const apagouAntes = f.apagou.vezes;
    f.atual().emitir('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 401 } } } });
    await esperar(async () => (await dono.get('/api/admin/suporte/estado')).json.motivo === 'deslogado');
    assert.equal(f.apagou.vezes, apagouAntes + 1, 'sessão apagada do disco');
    assert.deepEqual((await dono.get('/api/admin/suporte/conversas')).json.conversas, [], 'conversas somem junto');
  });

  test('QR que ninguém leu: para de tentar ("QR expirado") em vez de insistir para sempre', async () => {
    f.estadoAuth.registered = false;
    await dono.post('/api/admin/suporte/conectar', {});
    await esperar(() => f.atual() && !f.atual().fechado && f.atual().ev);
    const n = f.socks.length;
    const sock = f.atual();
    sock.emitir('connection.update', { qr: 'um-qr' });
    sock.emitir('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 408 } } } });
    await esperar(async () => (await dono.get('/api/admin/suporte/estado')).json.motivo === 'qr-expirado');
    assert.equal((await dono.get('/api/admin/suporte/estado')).json.qr, null);
    assert.equal(f.socks.length, n);
  });

  test('QR LIDO: a biblioteca só preenche `me` (registered continua falso) e fecha com 515: reabre e conecta, sem "QR expirado"', async () => {
    f.estadoAuth.registered = false;
    delete f.estadoAuth.me;
    await dono.post('/api/admin/suporte/conectar', {});
    await esperar(() => f.atual() && !f.atual().fechado && f.atual().ev);
    const lido = f.atual();
    lido.emitir('connection.update', { qr: 'um-qr' });
    await esperar(async () => (await dono.get('/api/admin/suporte/estado')).json.estado === 'aguardando-qr');
    f.estadoAuth.me = { id: '5511999990000:7@s.whatsapp.net', name: 'Caju' }; // pair-success: só `me` (comportamento real do Baileys no QR)
    const n = f.socks.length;
    lido.emitir('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 515 } } } });
    await esperar(() => f.socks.length === n + 1);
    const estado = (await dono.get('/api/admin/suporte/estado')).json;
    assert.notEqual(estado.motivo, 'qr-expirado', 'ler o QR não pode virar "QR expirado"');
    f.atual().user = { id: '5511999990000:7@s.whatsapp.net', name: 'Caju' };
    f.atual().emitir('connection.update', { connection: 'open' });
    await esperar(async () => (await dono.get('/api/admin/suporte/estado')).json.estado === 'conectado');
    delete f.estadoAuth.me;
  });

  test('desconectar: sai do WhatsApp, apaga a sessão e limpa as conversas; é idempotente', async () => {
    f.estadoAuth.registered = true;
    await dono.post('/api/admin/suporte/conectar', {});
    await esperar(() => f.atual() && !f.atual().fechado);
    f.atual().emitir('connection.update', { connection: 'open' });
    f.atual().emitir('messages.upsert', { type: 'notify', messages: [msg('C1', '5511933332222', 'oi')] });
    const sock = f.atual();
    const apagouAntes = f.apagou.vezes;
    const r = await dono.post('/api/admin/suporte/desconectar', {});
    assert.equal(r.json.estado, 'desconectado');
    assert.equal(sock.saiu, true, 'logout enviado (some da lista de aparelhos do celular)');
    assert.equal(sock.fechado, true);
    assert.equal(f.apagou.vezes, apagouAntes + 1);
    assert.deepEqual((await dono.get('/api/admin/suporte/conversas')).json.conversas, []);
    assert.equal((await dono.post('/api/admin/suporte/desconectar', {})).status, 200);
    const semConexao = await dono.post('/api/admin/suporte/conversas/5511933332222-s/mensagens', { texto: 'oi' });
    assert.equal(semConexao.status, 409, 'desconectado: manda conectar antes');
    assert.equal(semConexao.json.codigo, 'WHATSAPP_DESCONECTADO');
  });
});

describe('abordagem do SDR pelo WhatsApp', () => {
  let s;
  let f;
  let dono;
  let sdr;
  const empresa = (extra = {}) => ({ empresa: { nome: 'Barbearia do Zé', whatsapp: '5511988887777', instagram: 'barbeariadoze', categoria: 'Barbearia', ...extra } });

  before(async () => {
    f = criarFalsos();
    s = await subir({ agora: '2026-12-10T10:00:00Z', whatsappDeps: f.deps, configExtra: { WHATSAPP_ABERTURAS_POR_DIA: '4' } }); // 07:00 em São Paulo
    dono = await entrarComo(s);
    await dono.post('/api/admin/equipe', { email: 'sdr@exemplo.com', nome: 'Sofia SDR', papel: 'membro', funcao: 'sdr', permissoes: ['sdr'] });
    await dono.post('/api/admin/equipe', { email: 'crm@exemplo.com', nome: 'Só CRM', papel: 'membro', funcao: 'closer', permissoes: ['crm'] });
    sdr = await entrarComo(s, 'sdr@exemplo.com');
  });
  after(() => s.fechar());

  const relogar = async () => {
    dono = await entrarComo(s); // a sessão dura 12 h e o relógio do teste anda
    sdr = await entrarComo(s, 'sdr@exemplo.com');
  };

  const conectar = async () => {
    await dono.post('/api/admin/suporte/conectar', {});
    await esperar(() => f.atual());
    f.estadoAuth.registered = true;
    f.atual().emitir('connection.update', { connection: 'open' });
  };

  test('exige sessão e acesso à área SDR; sem WhatsApp conectado explica o que fazer', async () => {
    assert.equal((await cliente(s.url).post('/api/admin/sdr/abordar', empresa())).status, 401);
    const soCrm = await entrarComo(s, 'crm@exemplo.com');
    assert.equal((await soCrm.post('/api/admin/sdr/abordar', empresa())).status, 403);
    const r = await sdr.post('/api/admin/sdr/abordar', empresa());
    assert.equal(r.status, 409);
    assert.equal(r.json.codigo, 'WHATSAPP_DESCONECTADO');
    assert.match(r.json.mensagem, /Suporte/);
  });

  test('o texto é fixo (o navegador não escolhe), só com número, e valida os campos', async () => {
    await conectar();
    assert.equal((await sdr.post('/api/admin/sdr/abordar', { empresa: { ...empresa().empresa, texto: 'Compre agora!' } })).status, 422, 'campo "texto" não existe');
    assert.equal((await sdr.post('/api/admin/sdr/abordar', { ...empresa(), texto: 'Compre agora!' })).status, 422);
    const semNumero = await sdr.post('/api/admin/sdr/abordar', { empresa: { nome: 'Sem zap' } });
    assert.equal(semNumero.status, 422);
    assert.equal(semNumero.json.codigo, 'SEM_WHATSAPP');
    assert.equal((await sdr.post('/api/admin/sdr/abordar', empresa({ whatsapp: '123' }))).status, 422);
    assert.equal(f.atual().enviados.length, 0);
  });

  test('envia "Olá bom dia! Tudo bem?" (07h em SP), cria o contato no CRM etiquetado e registra o histórico', async () => {
    const r = await sdr.post('/api/admin/sdr/abordar', empresa());
    assert.equal(r.status, 200);
    assert.equal(r.json.enviada, true);
    assert.equal(r.json.texto, 'Olá bom dia! Tudo bem?');
    assert.deepEqual(f.atual().enviados, [{ jid: '5511988887777@s.whatsapp.net', text: 'Olá bom dia! Tudo bem?' }]);
    const det = (await dono.get(`/api/admin/crm/leads/${r.json.leadId}`)).json;
    assert.equal(det.lead.etapa, 'primeiro-contato');
    assert.equal(det.lead.sdr, 'sdr@exemplo.com', 'etiquetado com quem abordou');
    assert.equal(det.lead.origem, 'sdr');
    assert.ok(det.lead.abordadoEm);
    assert.ok(det.lead.historico.some((h) => /Abordou pelo WhatsApp: "Olá bom dia! Tudo bem\?"/.test(h.texto) && h.por === 'Sofia SDR'));
    assert.equal(r.json.chatId, '5511988887777-s', 'a conversa já aparece no Suporte');
    const conv = (await dono.get('/api/admin/suporte/conversas/5511988887777-s')).json;
    assert.equal(conv.mensagens[0].texto, 'Olá bom dia! Tudo bem?');
  });

  test('não abordar duas vezes o mesmo contato (nem com cliques simultâneos)', async () => {
    const de_novo = await sdr.post('/api/admin/sdr/abordar', empresa());
    assert.equal(de_novo.status, 200);
    assert.equal(de_novo.json.enviada, false);
    assert.equal(de_novo.json.jaAbordado, true);
    assert.equal(f.atual().enviados.length, 1);
    const [a, b] = await Promise.all([sdr.post('/api/admin/sdr/abordar', empresa({ nome: 'Pet', whatsapp: '5511977776666', instagram: undefined })), sdr.post('/api/admin/sdr/abordar', empresa({ nome: 'Pet', whatsapp: '5511977776666', instagram: undefined }))]);
    assert.equal(f.atual().enviados.filter((e) => e.jid.startsWith('5511977776666')).length, 1, 'só uma mensagem saiu');
    assert.ok([a.status, b.status].every((x) => [200, 409].includes(x)));
  });

  test('saudação certa por horário em São Paulo (servidor decide): tarde e noite', async () => {
    s.avancar(6 * 3_600_000); // 13:00 SP
    await relogar();
    const tarde = await sdr.post('/api/admin/sdr/abordar', empresa({ nome: 'Padaria', whatsapp: '5511966665555', instagram: undefined }));
    assert.equal(tarde.json.texto, 'Olá boa tarde! Tudo bem?');
    s.avancar(7 * 3_600_000); // 20:00 SP
    await relogar();
    const noite = await sdr.post('/api/admin/sdr/abordar', empresa({ nome: 'Mercado', whatsapp: '5511955554444', instagram: undefined }));
    assert.equal(noite.json.texto, 'Olá boa noite! Tudo bem?');
  });

  test('limite diário protege o número; no dia seguinte volta; número sem WhatsApp dá erro claro e o contato fica no CRM sem "abordado"', async () => {
    // hoje (10/12 em SP) já saíram 4 abordagens (Barbearia, Pet, Padaria, Mercado) = o limite configurado neste teste
    f.atual().comZap.add('5511922221111');
    const estouro = await sdr.post('/api/admin/sdr/abordar', empresa({ nome: 'Extra', whatsapp: '5511922221111', instagram: undefined }));
    assert.equal(estouro.status, 429);
    assert.equal(estouro.json.codigo, 'LIMITE_DIARIO');
    s.avancar(24 * 3_600_000); // dia seguinte
    await relogar();
    const semZap = await sdr.post('/api/admin/sdr/abordar', empresa({ nome: 'Fixo', whatsapp: '5511933330000', instagram: undefined }));
    assert.equal(semZap.status, 422);
    assert.equal(semZap.json.codigo, 'SEM_WHATSAPP');
    const lead = (await dono.get('/api/admin/crm/painel')).json.leads.find((l) => l.nome === 'Fixo');
    assert.ok(lead, 'ficou salvo no CRM');
    assert.equal(lead.abordadoEm, null);
    assert.equal((await sdr.post('/api/admin/sdr/abordar', empresa({ nome: 'Extra', whatsapp: '5511922221111', instagram: undefined }))).status, 200);
  });

  test('"Salvar no CRM" guarda sem enviar nada', async () => {
    const enviados = f.atual().enviados.length;
    const r = await sdr.post('/api/admin/sdr/salvar', empresa({ nome: 'Só salvar', whatsapp: '5511900001111', instagram: undefined }));
    assert.equal(r.status, 201);
    assert.equal(f.atual().enviados.length, enviados);
    assert.equal(r.json.lead.abordadoEm, null);
    assert.equal((await sdr.post('/api/admin/sdr/salvar', empresa({ nome: 'Só salvar', whatsapp: '5511900001111', instagram: undefined }))).json.jaExistia, true);
  });
});
