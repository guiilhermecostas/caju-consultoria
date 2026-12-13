// Sala de reunião: janela de abertura (HTTP) e sinalização em tempo real (WebSocket de verdade, sem mocks).
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { WebSocket } from 'ws';
import { ADMIN, cliente, reserva, subir } from './ajuda.js';

// Reserva: sexta 11/12/2026 14:30 SP (17:30 UTC), 30 min. Sala abre 17:15 UTC e fecha 19:00 UTC. "Agora" padrão = 15:00 UTC do dia 10.
const ABRE = '2026-12-11T17:50:00Z';

async function reservar(s, extra = {}) {
  const r = await cliente(s.url).post('/api/agendamentos', reserva(extra));
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json.link.split('/reuniao/')[1];
}

async function loginAdmin(s) {
  const c = cliente(s.url);
  await c.post('/api/admin/codigo', { email: ADMIN });
  const codigo = s.mailer.enviados.findLast((m) => m.para === ADMIN && /código/i.test(m.assunto + m.texto)).texto.match(/\b(\d{6})\b/)[1];
  assert.equal((await c.post('/api/admin/entrar', { email: ADMIN, codigo })).status, 200);
  return c;
}

/** Cliente WebSocket que guarda tudo o que chega e deixa esperar por mensagens específicas. */
function conectar(s, sala, { origem, cookie } = {}) {
  const url = s.url.replace('http', 'ws') + `/ws/reuniao/${sala}`;
  const ws = new WebSocket(url, { headers: { ...(origem === null ? {} : { Origin: origem ?? s.url }), ...(cookie ? { Cookie: cookie } : {}) } });
  const msgs = [];
  const esperas = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString());
    msgs.push(m);
    for (const e of [...esperas]) if (e.ok(m)) (esperas.splice(esperas.indexOf(e), 1), e.res(m));
  });
  const fechou = new Promise((ok) => ws.on('close', (codigo) => ok(codigo)));
  const falhou = new Promise((ok) => ws.on('unexpected-response', (_q, r) => ok(r.statusCode)));
  ws.on('error', () => {});
  return {
    ws,
    msgs,
    fechou,
    falhou,
    aberto: new Promise((ok, no) => (ws.once('open', ok), ws.once('close', () => no(new Error('fechou antes de abrir'))))),
    enviar: (o) => ws.send(typeof o === 'string' ? o : JSON.stringify(o)),
    espera: (ok, ms = 3000) => {
      const ja = msgs.find(ok);
      if (ja) return Promise.resolve(ja);
      return new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('tempo esgotado esperando mensagem; recebidas: ' + JSON.stringify(msgs.map((m) => m.tipo)))), ms);
        esperas.push({ ok, res: (m) => (clearTimeout(t), res(m)) });
      });
    },
    fechar: () => ws.close(),
  };
}
const entrar = async (s, sala, nome, opcoes) => {
  const c = conectar(s, sala, opcoes);
  await c.aberto;
  c.enviar({ tipo: 'entrar', nome });
  c.bemvindo = await c.espera((m) => m.tipo === 'bemvindo' || m.tipo === 'erro');
  return c;
};

describe('GET /api/reuniao/:sala', () => {
  let s;
  let sala;
  let sala2;
  before(async () => {
    s = await subir();
    sala = await reservar(s);
    sala2 = await reservar(s, { hora: '15:00', email: 'dois@exemplo.com' });
  });
  after(() => s.fechar());

  test('antes da janela: estado "antes", com horários, sem dados pessoais', async () => {
    const r = await cliente(s.url).get(`/api/reuniao/${sala}`);
    assert.equal(r.status, 200);
    assert.equal(r.json.estado, 'antes');
    assert.equal(r.json.abreEm, '2026-12-11T17:15:00.000Z');
    assert.equal(r.json.anfitriao, false);
    const txt = JSON.stringify(r.json);
    assert.ok(!/Studio|lucia@|98888|studiolucia|10k/i.test(txt), 'nenhum dado pessoal além do nome: nada de empresa, e-mail, telefone ou Instagram');
    assert.equal(r.json.convidado, 'Lúcia Ferreira', 'o nome vem do agendamento, para a abertura chamar a pessoa pelo nome');
  });

  test('o admin corrige o nome da pessoa: a sala passa a chamá-la pelo nome novo (e só conversa confirmada aceita)', async () => {
    s.relogio.t = new Date('2026-12-10T15:00:00Z');
    const admin = await loginAdmin(s);
    const alvo = (await admin.get('/api/admin/agendamentos?filtro=proximos')).json.agendamentos.find((x) => x.email === 'lucia@exemplo.com');
    assert.equal((await cliente(s.url).patch(`/api/admin/agendamentos/${alvo.id}`, { nome: 'Dona Lúcia' })).status, 401, 'sem login');
    const r = await admin.patch(`/api/admin/agendamentos/${alvo.id}`, { nome: '  Dona   Lúcia  ' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.agendamento.nome, 'Dona Lúcia', 'espaços arrumados');
    assert.equal((await cliente(s.url).get(`/api/reuniao/${sala}`)).json.convidado, 'Dona Lúcia');
    for (const ruim of [{ nome: 'ab' }, { nome: '' }, { nome: 'x'.repeat(41) }, { nome: 'Ana', empresa: 'x' }, {}, { nome: 42 }]) {
      assert.equal((await admin.patch(`/api/admin/agendamentos/${alvo.id}`, ruim)).status, 422, JSON.stringify(ruim));
    }
    assert.equal((await admin.patch('/api/admin/agendamentos/abc', { nome: 'Ana Souza' })).status, 422);
    assert.equal((await admin.patch('/api/admin/agendamentos/00000000-0000-4000-8000-000000000000', { nome: 'Ana Souza' })).status, 404);
    const outro = (await admin.get('/api/admin/agendamentos?filtro=proximos')).json.agendamentos.find((x) => x.email === 'dois@exemplo.com');
    assert.equal((await admin.post(`/api/admin/agendamentos/${outro.id}/cancelar`, {})).status, 200);
    assert.equal((await admin.patch(`/api/admin/agendamentos/${outro.id}`, { nome: 'Ana Souza' })).status, 404, 'cancelada não se edita');
  });

  test('janela: abre 15 min antes, fecha 60 min depois do fim', async () => {
    const estado = async () => (await cliente(s.url).get(`/api/reuniao/${sala}`)).json.estado;
    s.relogio.t = new Date('2026-12-11T17:14:59Z');
    assert.equal(await estado(), 'antes');
    s.relogio.t = new Date('2026-12-11T17:15:00Z');
    assert.equal(await estado(), 'aberta');
    s.relogio.t = new Date('2026-12-11T18:59:59Z');
    assert.equal(await estado(), 'aberta');
    s.relogio.t = new Date('2026-12-11T19:00:00Z');
    assert.equal(await estado(), 'encerrada');
  });

  test('token desconhecido ou mal formado → 404; cancelada → estado "cancelada"', async () => {
    assert.equal((await cliente(s.url).get(`/api/reuniao/${'a'.repeat(43)}`)).status, 404);
    assert.equal((await cliente(s.url).get('/api/reuniao/curto')).status, 404);
    assert.equal((await cliente(s.url).get(`/api/reuniao/${encodeURIComponent("' or 1=1 --")}`)).status, 404);
    s.relogio.t = new Date('2026-12-10T15:00:00Z'); // volta ao "hoje" para o agendamento aparecer como próximo
    const admin = await loginAdmin(s);
    const lista = (await admin.get('/api/admin/agendamentos?filtro=proximos')).json.agendamentos;
    const alvo = lista.find((a) => a.email === 'dois@exemplo.com') ?? (await admin.get('/api/admin/agendamentos?filtro=cancelados')).json.agendamentos.find((a) => a.email === 'dois@exemplo.com');
    if (alvo.status !== 'cancelado') assert.equal((await admin.post(`/api/admin/agendamentos/${alvo.id}/cancelar`, {})).status, 200); // o teste do painel já pode ter cancelado
    assert.equal((await cliente(s.url).get(`/api/reuniao/${sala2}`)).json.estado, 'cancelada');
  });

  test('o painel marca anfitriao:true só com sessão de admin', async () => {
    s.relogio.t = new Date(ABRE);
    const admin = await loginAdmin(s);
    assert.equal((await admin.get(`/api/reuniao/${sala}`)).json.anfitriao, true);
    assert.equal((await cliente(s.url).get(`/api/reuniao/${sala}`)).json.anfitriao, false);
  });
});

describe('sala criada na hora (Meet do painel)', () => {
  test('só admin cria; a sala abre, tem anfitrião, vale 4 h e depois encerra', async () => {
    const s = await subir();
    try {
      assert.equal((await cliente(s.url).post('/api/admin/salas', {})).status, 401, 'sem login não cria');
      const admin = await loginAdmin(s);
      const r = await admin.post('/api/admin/salas', {});
      assert.equal(r.status, 201);
      assert.match(r.json.link, /^http:\/\/127\.0\.0\.1:5173\/reuniao\/[A-Za-z0-9_-]{43}$/);
      assert.equal(r.json.expiraEm, '2026-12-10T19:00:00.000Z');
      const sala = r.json.link.split('/reuniao/')[1];

      const visitante = await cliente(s.url).get(`/api/reuniao/${sala}`);
      assert.equal(visitante.json.estado, 'aberta');
      assert.equal(visitante.json.anfitriao, false);
      assert.equal((await admin.get(`/api/reuniao/${sala}`)).json.anfitriao, true);

      const host = await entrar(s, sala, 'Guilherme', { cookie: admin.cookie() });
      const conv = await entrar(s, sala, 'Convidado');
      assert.equal(host.bemvindo.papel, 'anfitriao');
      assert.equal(conv.bemvindo.papel, 'convidado');
      host.ws.terminate();
      conv.ws.terminate();

      s.relogio.t = new Date('2026-12-10T19:00:00Z');
      assert.equal((await cliente(s.url).get(`/api/reuniao/${sala}`)).json.estado, 'encerrada');
    } finally {
      await s.fechar();
    }
  });

  test('cada sala é única e a de um agendamento continua funcionando ao lado', async () => {
    const s = await subir();
    try {
      const admin = await loginAdmin(s);
      const a = (await admin.post('/api/admin/salas', {})).json.link;
      const b = (await admin.post('/api/admin/salas', {})).json.link;
      assert.notEqual(a, b);
      const salaAg = await reservar(s);
      assert.equal((await cliente(s.url).get(`/api/reuniao/${salaAg}`)).json.estado, 'antes');
    } finally {
      await s.fechar();
    }
  });
});

describe('WebSocket da sala', () => {
  let s;
  let sala;
  let salas;
  const abertos = [];
  const novo = async (...a) => {
    const c = await entrar(s, ...a);
    abertos.push(c);
    return c;
  };
  before(async () => {
    s = await subir();
    // todas reservadas antes de "viajar no tempo" (só D+1..D+7 aceitam reserva); abrem juntas às 17:50 UTC
    salas = [];
    for (const [i, hora] of ['14:30', '15:00', '14:00', '13:30'].entries()) salas.push(await reservar(s, { hora, email: `p${i}@exemplo.com` }));
    sala = salas[0];
    s.relogio.t = new Date(ABRE);
  });
  after(async () => {
    abertos.forEach((c) => c.ws.terminate());
    await s.fechar();
  });

  test('entrar, ver quem já está, ser avisado de quem chega e de quem sai', async () => {
    const ana = await novo(sala, '  Ana   Souza ');
    assert.equal(ana.bemvindo.tipo, 'bemvindo');
    assert.equal(ana.bemvindo.papel, 'convidado');
    assert.deepEqual(ana.bemvindo.pares, []);
    assert.equal(ana.bemvindo.max, 4);
    assert.ok(ana.bemvindo.iceServers[0].urls.some((u) => u.startsWith('stun:')));

    const beto = await novo(sala, 'Beto');
    assert.deepEqual(beto.bemvindo.pares.map((p) => p.nome), ['Ana Souza'], 'nome é limpo (espaços)');
    const aviso = await ana.espera((m) => m.tipo === 'entrou');
    assert.equal(aviso.par.nome, 'Beto');
    assert.equal(aviso.par.id, beto.bemvindo.id);

    beto.fechar();
    const saiu = await ana.espera((m) => m.tipo === 'saiu');
    assert.equal(saiu.id, beto.bemvindo.id);
  });

  test('signal vai só para o destinatário, com o remetente real (não dá para forjar)', async () => {
    const ana = await novo(sala, 'Ana');
    const beto = await novo(sala, 'Beto');
    const caio = await novo(sala, 'Caio');
    ana.enviar({ tipo: 'signal', para: beto.bemvindo.id, dados: { descricao: { type: 'offer', sdp: 'v=0 ...' } } });
    const m = await beto.espera((x) => x.tipo === 'signal');
    assert.equal(m.de, ana.bemvindo.id);
    assert.equal(m.dados.descricao.type, 'offer');
    beto.enviar({ tipo: 'signal', para: ana.bemvindo.id, dados: { candidato: { candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ host', sdpMid: '0', sdpMLineIndex: 0 } } });
    assert.equal((await ana.espera((x) => x.tipo === 'signal')).dados.candidato.sdpMid, '0');
    await new Promise((ok) => setTimeout(ok, 150));
    assert.ok(!caio.msgs.some((x) => x.tipo === 'signal'), 'terceiros não recebem');
    ana.enviar({ tipo: 'signal', para: 'inexistente', dados: { descricao: { type: 'offer', sdp: 'x' } } }); // ignora sem derrubar
    ana.enviar({ tipo: 'estado', mic: true, cam: false, tela: false });
    assert.equal((await beto.espera((x) => x.tipo === 'estado' && x.id === ana.bemvindo.id)).mic, true);
    [ana, beto, caio].forEach((c) => c.ws.terminate());
  });

  test('chat chega para todos (inclusive quem enviou), com nome do servidor e texto limpo', async () => {
    const ana = await novo(sala, 'Ana');
    const beto = await novo(sala, 'Beto');
    ana.enviar({ tipo: 'chat', texto: 'Oi, <b>pessoal</b>!‮' });
    for (const c of [ana, beto]) {
      const m = await c.espera((x) => x.tipo === 'chat');
      assert.equal(m.nome, 'Ana');
      assert.equal(m.texto, 'Oi, <b>pessoal</b>!', 'o servidor não escapa HTML (o front usa textContent), só tira caracteres de controle');
      assert.equal(m.de, ana.bemvindo.id);
      assert.ok(!Number.isNaN(Date.parse(m.em)));
    }
    [ana, beto].forEach((c) => c.ws.terminate());
  });

  test('limite de chat: passou do ritmo → aviso "ritmo", conexão continua', async () => {
    const ana = await novo(sala, 'Ana');
    for (let i = 0; i < 12; i++) ana.enviar({ tipo: 'chat', texto: `m${i}` });
    await ana.espera((x) => x.tipo === 'erro' && x.codigo === 'ritmo');
    assert.equal(ana.msgs.filter((x) => x.tipo === 'chat').length, 8);
    assert.equal(ana.ws.readyState, WebSocket.OPEN);
    ana.ws.terminate();
  });

  test('sala cheia: o 5º recebe "cheia" e é desconectado', async () => {
    const quatro = [];
    for (const n of ['A', 'B', 'C', 'D']) quatro.push(await novo(sala, n));
    const quinto = conectar(s, sala);
    await quinto.aberto;
    quinto.enviar({ tipo: 'entrar', nome: 'E' });
    assert.equal((await quinto.espera((x) => x.tipo === 'erro')).codigo, 'cheia');
    assert.equal(await quinto.fechou, 4002);
    quatro.forEach((c) => c.ws.terminate());
  });

  test('só o anfitrião (cookie de admin) remove pessoas e encerra; convidado é recusado', async () => {
    const admin = await loginAdmin(s);
    const host = await novo(salas[1], 'Guilherme', { cookie: admin.cookie() });
    assert.equal(host.bemvindo.papel, 'anfitriao');
    const ana = await novo(salas[1], 'Ana');
    assert.equal(ana.bemvindo.papel, 'convidado');
    const beto = await novo(salas[1], 'Beto');
    assert.equal(beto.bemvindo.pares.find((p) => p.nome === 'Guilherme').papel, 'anfitriao');

    ana.enviar({ tipo: 'remover', id: beto.bemvindo.id });
    assert.equal((await ana.espera((x) => x.tipo === 'erro')).codigo, 'sem-permissao');
    ana.enviar({ tipo: 'encerrar' });
    await new Promise((ok) => setTimeout(ok, 100));
    assert.equal(ana.msgs.filter((x) => x.tipo === 'erro').length, 2);
    assert.equal(beto.ws.readyState, WebSocket.OPEN, 'convidado não consegue derrubar ninguém');

    host.enviar({ tipo: 'remover', id: beto.bemvindo.id });
    assert.equal((await beto.espera((x) => x.tipo === 'removido')).tipo, 'removido');
    assert.equal(await beto.fechou, 4003);
    assert.equal((await ana.espera((x) => x.tipo === 'saiu')).id, beto.bemvindo.id);

    host.enviar({ tipo: 'encerrar' });
    assert.equal((await ana.espera((x) => x.tipo === 'encerrada')).tipo, 'encerrada');
    assert.equal(await ana.fechou, 4004);
    // depois de encerrada pelo anfitrião, ninguém mais entra
    const tardio = conectar(s, salas[1]);
    await tardio.aberto;
    tardio.enviar({ tipo: 'entrar', nome: 'Tardio' });
    assert.equal((await tardio.espera((x) => x.tipo === 'erro')).codigo, 'encerrada');
    assert.equal(await tardio.fechou, 4001);
  });

  test('só o anfitrião renomeia: todos veem o nome novo; convidado é recusado; nome é limpo e cortado em 40', async () => {
    const admin = await loginAdmin(s);
    const host = await novo(salas[3], 'Guilherme', { cookie: admin.cookie() });
    const ana = await novo(salas[3], 'Ana');
    const beto = await novo(salas[3], 'Beto');
    ana.enviar({ tipo: 'renomear', id: beto.bemvindo.id, nome: 'Hacker' });
    assert.equal((await ana.espera((x) => x.tipo === 'erro')).codigo, 'sem-permissao');
    host.enviar({ tipo: 'renomear', id: ana.bemvindo.id, nome: `  Ana  Paula‮${'x'.repeat(80)}  ` });
    for (const c of [host, ana, beto]) {
      const m = await c.espera((x) => x.tipo === 'renomeado');
      assert.equal(m.id, ana.bemvindo.id);
      assert.ok(m.nome.startsWith('Ana Paula') && m.nome.length === 40 && !/‮/.test(m.nome), m.nome);
    }
    host.enviar({ tipo: 'renomear', id: 'nao-existe', nome: 'Fulano' });
    host.enviar({ tipo: 'renomear', id: beto.bemvindo.id, nome: '   ' });
    host.enviar({ tipo: 'renomear', id: beto.bemvindo.id, nome: 'Beto Costa' });
    assert.equal((await beto.espera((x) => x.tipo === 'renomeado' && x.nome === 'Beto Costa')).id, beto.bemvindo.id);
    assert.equal(beto.msgs.filter((x) => x.tipo === 'renomeado').length, 2, 'inexistente e vazio não geram nada');
    // quem entra depois já vê o nome corrigido
    const carla = await novo(salas[3], 'Carla');
    assert.ok(carla.bemvindo.pares.some((p) => p.nome === 'Beto Costa'));
    // o chat usa o nome novo
    beto.enviar({ tipo: 'chat', texto: 'oi' });
    assert.equal((await host.espera((x) => x.tipo === 'chat')).nome, 'Beto Costa');
    for (const c of [host, ana, beto, carla]) c.fechar();
  });

  test('cookie de admin falso não vira anfitrião', async () => {
    const c = await novo(salas[2], 'Fulano', { cookie: 'caju_admin=' + 'a'.repeat(43) });
    assert.equal(c.bemvindo.papel, 'convidado');
    c.ws.terminate();
  });

  test('origem: sem Origin ou de outro site é recusada no handshake (403)', async () => {
    const estranho = conectar(s, sala, { origem: 'https://site-malicioso.example' });
    assert.equal(await estranho.falhou, 403);
    const semOrigem = conectar(s, sala, { origem: null });
    assert.equal(await semOrigem.falhou, 403);
  });

  test('caminho inválido → 404; token de sala inexistente → erro "nao-encontrada"', async () => {
    const ruim = new WebSocket(s.url.replace('http', 'ws') + '/ws/outra-coisa', { headers: { Origin: s.url } });
    ruim.on('error', () => {});
    assert.equal(await new Promise((ok) => ruim.on('unexpected-response', (_q, r) => ok(r.statusCode))), 404);
    const c = conectar(s, 'b'.repeat(43));
    await c.aberto;
    assert.equal((await c.espera((x) => x.tipo === 'erro')).codigo, 'nao-encontrada');
    assert.equal(await c.fechou, 4001);
  });

  test('protocolo: lixo, tipo desconhecido, campo extra, mensagem antes de entrar e binário fecham a conexão (4005/1003)', async () => {
    for (const lixo of ['isto não é json', JSON.stringify({ tipo: 'hack' }), JSON.stringify({ tipo: 'entrar', nome: 'A', extra: 1 }), JSON.stringify({ tipo: 'chat', texto: 'oi' })]) {
      const c = conectar(s, sala);
      await c.aberto;
      c.enviar(lixo);
      assert.equal(await c.fechou, 4005, lixo);
    }
    const dentro = await novo(sala, 'Ana');
    dentro.enviar({ tipo: 'signal', para: 'x', dados: { descricao: { type: 'offer', sdp: 'x'.repeat(40_000) } } });
    assert.equal(await dentro.fechou, 4005, 'sdp grande demais');
    const bin = conectar(s, sala);
    await bin.aberto;
    bin.ws.send(Buffer.from([1, 2, 3]));
    assert.equal(await bin.fechou, 1003);
    const dup = await novo(sala, 'Ana');
    dup.enviar({ tipo: 'entrar', nome: 'De novo' });
    assert.equal(await dup.fechou, 4005);
    const enorme = await novo(sala, 'Ana');
    enorme.ws.send('x'.repeat(70 * 1024));
    assert.equal(await enorme.fechou, 1009, 'acima de 64 KB');
  });

  test('nome vazio é recusado; nome comprido é cortado em 40', async () => {
    const vazio = conectar(s, sala);
    await vazio.aberto;
    vazio.enviar({ tipo: 'entrar', nome: '   ' });
    assert.equal(await vazio.fechou, 4005);
    const ana = await novo(sala, 'N'.repeat(100));
    const beto = await novo(sala, 'Beto');
    assert.ok(beto.bemvindo.pares.some((p) => p.nome === 'N'.repeat(40)), 'cortado em 40 caracteres');
    [ana, beto].forEach((c) => c.ws.terminate());
  });
});

describe('sala fecha sozinha', () => {
  test('passou da janela → quem está dentro é desconectado; sala cancelada idem', async () => {
    const s = await subir({ limitesWs: { verificaMs: 40 } });
    try {
      const sala = await reservar(s);
      const sala2 = await reservar(s, { hora: '15:00', email: 'dois@exemplo.com' });
      s.relogio.t = new Date(ABRE);
      const admin = await loginAdmin(s);
      const ana = await entrar(s, sala, 'Ana');
      const beto = await entrar(s, sala2, 'Beto');
      assert.equal(ana.bemvindo.tipo, 'bemvindo');
      const alvo = (await admin.get('/api/admin/agendamentos?filtro=proximos')).json.agendamentos.find((a) => a.email === 'dois@exemplo.com');
      s.relogio.t = new Date('2026-12-11T19:01:00Z'); // a sala 1 fechou às 19:00; a 2 vai até 19:30
      assert.equal((await ana.espera((x) => x.tipo === 'encerrada')).motivo, 'encerrada');
      assert.equal(await ana.fechou, 4004);
      assert.equal(beto.ws.readyState, WebSocket.OPEN);
      assert.equal((await admin.post(`/api/admin/agendamentos/${alvo.id}/cancelar`, {})).status, 200);
      assert.equal((await beto.espera((x) => x.tipo === 'encerrada')).motivo, 'cancelada');
    } finally {
      await s.fechar();
    }
  });

  test('fora da janela ninguém entra: "antes" e "encerrada"', async () => {
    const s = await subir();
    try {
      const sala = await reservar(s);
      const cedo = conectar(s, sala);
      await cedo.aberto;
      assert.equal((await cedo.espera((x) => x.tipo === 'erro')).codigo, 'antes');
      assert.equal(await cedo.fechou, 4001);
      s.relogio.t = new Date('2026-12-12T03:00:00Z');
      const tarde = conectar(s, sala);
      await tarde.aberto;
      assert.equal((await tarde.espera((x) => x.tipo === 'erro')).codigo, 'encerrada');
    } finally {
      await s.fechar();
    }
  });

  test('limite por IP: conexões simultâneas e tentativas por minuto → 429', async () => {
    const s = await subir({ limitesWs: { porIp: 3, entradasPorMin: 100 } });
    try {
      const sala = await reservar(s);
      s.relogio.t = new Date(ABRE);
      const tres = [];
      for (let i = 0; i < 3; i++) tres.push(await entrar(s, sala, `P${i}`));
      const quarta = conectar(s, sala);
      assert.equal(await quarta.falhou, 429);
      tres.forEach((c) => c.ws.terminate());
    } finally {
      await s.fechar();
    }
    const s2 = await subir({ limitesWs: { porIp: 100, entradasPorMin: 3 } });
    try {
      const sala = await reservar(s2);
      s2.relogio.t = new Date(ABRE);
      for (let i = 0; i < 3; i++) (await entrar(s2, sala, `P${i}`)).ws.terminate();
      assert.equal(await conectar(s2, sala).falhou, 429);
    } finally {
      await s2.fechar();
    }
  });

  test('excesso de mensagens por segundo derruba a conexão (1008)', async () => {
    const s = await subir({ limitesWs: { msgsPor10s: 30 } });
    try {
      const sala = await reservar(s);
      s.relogio.t = new Date(ABRE);
      const ana = await entrar(s, sala, 'Ana');
      for (let i = 0; i < 60; i++) ana.enviar({ tipo: 'estado', mic: i % 2 === 0, cam: true, tela: false });
      assert.equal(await ana.fechou, 1008);
    } finally {
      await s.fechar();
    }
  });
});

describe('ICE entregue na sala', () => {
  test('quem entra recebe as credenciais TEMPORÁRIAS do provedor (nunca a chave)', async () => {
    const s = await subir({ iceFalso: { obter: async () => [{ urls: ['stun:a:1'] }, { urls: ['turn:b:2?transport=udp'], username: 'temp', credential: 'temp2' }] } });
    try {
      const sala = await reservar(s);
      s.relogio.t = new Date(ABRE);
      const ana = await entrar(s, sala, 'Ana');
      assert.equal(ana.bemvindo.iceServers.length, 2);
      assert.equal(ana.bemvindo.iceServers[1].username, 'temp');
      assert.equal(ana.bemvindo.turn, true, 'a sala diz que há servidor de retransmissão (a tela só avisa o anfitrião quando NÃO há)');
      ana.ws.terminate();
    } finally {
      await s.fechar();
    }
  });
});

describe('sala sem TURN', () => {
  test('o aviso `turn: false` chega ao navegador e o servidor registra no log (no máximo um aviso a cada 10 min)', async () => {
    const avisos = [];
    const s = await subir({ log: { info() {}, error() {}, warn: (m) => avisos.push(m) } });
    try {
      const sala = await reservar(s);
      s.relogio.t = new Date(ABRE);
      const ana = await entrar(s, sala, 'Ana');
      assert.equal(ana.bemvindo.turn, false);
      const beto = await entrar(s, sala, 'Beto');
      assert.equal(beto.bemvindo.turn, false);
      assert.equal(avisos.filter((m) => /SEM servidor TURN/.test(m)).length, 1, 'um aviso só, não um por pessoa');
      ana.ws.terminate();
      beto.ws.terminate();
    } finally {
      await s.fechar();
    }
  });
});

describe('celebração "Vendeu"', () => {
  test('só o anfitrião dispara; todos na sala recebem; não repete em sequência', async () => {
    const s = await subir();
    try {
      const sala = await reservar(s);
      s.relogio.t = new Date(ABRE);
      const admin = await loginAdmin(s);
      const host = await entrar(s, sala, 'Guilherme', { cookie: admin.cookie() });
      const ana = await entrar(s, sala, 'Ana');
      ana.enviar({ tipo: 'vendeu' });
      assert.equal((await ana.espera((x) => x.tipo === 'erro')).codigo, 'sem-permissao');
      await new Promise((ok) => setTimeout(ok, 120));
      assert.ok(!host.msgs.some((x) => x.tipo === 'vendeu'), 'convidado não dispara para ninguém');

      host.enviar({ tipo: 'vendeu' });
      for (const c of [host, ana]) assert.equal((await c.espera((x) => x.tipo === 'vendeu')).de, host.bemvindo.id);
      host.enviar({ tipo: 'vendeu' });
      assert.equal((await host.espera((x) => x.tipo === 'erro' && x.codigo === 'ritmo')).codigo, 'ritmo');
      await new Promise((ok) => setTimeout(ok, 120));
      assert.equal(ana.msgs.filter((x) => x.tipo === 'vendeu').length, 1, 'segundo clique rápido não chega aos outros');
    } finally {
      await s.fechar();
    }
  });
});
