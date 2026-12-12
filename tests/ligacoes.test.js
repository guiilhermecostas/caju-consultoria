// Ligações pelo painel (Twilio): regras de número, token de voz, assinatura dos avisos, API de ponta a ponta (servidor HTTP real,
// WhatsApp falso, avisos da Twilio assinados como a Twilio faz) e a mesma bateria do repositório na memória e no Postgres (PGlite).
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { DICA_STATUS_LIGACAO, IDS_STATUS_LIGACAO, formatarDuracao, formatarTelefone, numeroParaLigar } from '../shared/ligacao.js';
import { carregarConfig } from '../server/config.js';
import { criarRepoMemoria } from '../server/repo/memoria.js';
import { criarRepoPostgres } from '../server/repo/postgres.js';
import { assinaturaTwilio, assinaturaValida, criarTokenVoz, identidadeDe, twimlDiscar } from '../server/lib/twilio.js';
import { ADMIN, cliente, configTeste, entrarComo, subir } from './ajuda.js';

const SEM_ID = '00000000-0000-4000-8000-000000000000';
const TW = {
  TWILIO_ACCOUNT_SID: `AC${'a'.repeat(32)}`,
  TWILIO_API_KEY_SID: `SK${'b'.repeat(32)}`,
  TWILIO_API_KEY_SECRET: 'segredo-da-chave-de-api',
  TWILIO_TWIML_APP_SID: `AP${'c'.repeat(32)}`,
  TWILIO_AUTH_TOKEN: 'token-de-autenticacao-da-conta',
  TWILIO_NUMERO: '+551140001234',
};
const CALL_SID = (n = 1) => `CA${String(n).padStart(32, '0')}`;

/* ───────── regras puras ───────── */
describe('ligações: número, duração e telefone', () => {
  test('numeroParaLigar: só Brasil, celular (9) ou fixo (2 a 5); aceita os formatos do dia a dia', () => {
    for (const [entrada, e164] of [
      ['5511988887777', '+5511988887777'],
      ['11988887777', '+5511988887777'],
      ['(11) 98888-7777', '+5511988887777'],
      ['+55 11 98888-7777', '+5511988887777'],
      ['551188887777', '+5511988887777'], // celular antigo, sem o 9: ganha o 9
      ['1133334444', '+551133334444'], // fixo
      ['5521933334444', '+5521933334444'],
    ]) assert.equal(numeroParaLigar(entrada)?.e164, e164, entrada);
    assert.equal(numeroParaLigar('5511988887777').digitos, '5511988887777');
    for (const ruim of [null, undefined, '', 'abc', '123', '14155552671', '+1 415 555 2671', '5400000000000', '0800 123 4567', '5500988887777', '5510988887777', '5511188887777', '55119888877770', '5511688887777', '123456789012345']) {
      assert.equal(numeroParaLigar(ruim), null, String(ruim));
    }
  });

  test('formatarDuracao e formatarTelefone', () => {
    assert.equal(formatarDuracao(0), '0:00');
    assert.equal(formatarDuracao(75), '1:15');
    assert.equal(formatarDuracao(3725), '1:02:05');
    assert.equal(formatarDuracao(-4), '0:00');
    assert.equal(formatarDuracao('x'), '0:00');
    assert.equal(formatarTelefone('5511988887777'), '(11) 98888-7777');
    assert.equal(formatarTelefone('551133334444'), '(11) 3333-4444');
    assert.equal(formatarTelefone('abc'), 'abc');
  });
});

/* ───────── Twilio: token, assinatura, TwiML ───────── */
describe('dicas quando a ligação não completa', () => {
  test('só existem para status reais que não são "atendida"; a de "falhou" explica a conta de teste da Twilio', () => {
    for (const k of Object.keys(DICA_STATUS_LIGACAO)) assert.ok(IDS_STATUS_LIGACAO.includes(k) && k !== 'atendida', k);
    assert.deepEqual(Object.keys(DICA_STATUS_LIGACAO).sort(), ['cancelada', 'falhou', 'nao-atendida', 'ocupado']);
    assert.match(DICA_STATUS_LIGACAO.falhou, /números verificados/);
    assert.match(DICA_STATUS_LIGACAO.falhou, /Geo permissions/);
  });
});

describe('Twilio: token de voz, assinatura e TwiML', () => {
  const cfg = { accountSid: TW.TWILIO_ACCOUNT_SID, apiKeySid: TW.TWILIO_API_KEY_SID, apiKeySecret: TW.TWILIO_API_KEY_SECRET, appSid: TW.TWILIO_TWIML_APP_SID };
  const agora = new Date('2026-12-11T15:00:00Z');
  const partes = (t) => t.split('.');
  const json = (p) => JSON.parse(Buffer.from(p, 'base64url').toString());

  test('token: JWT HS256 assinado com o segredo da chave, só discar, vence na hora combinada', () => {
    const token = criarTokenVoz(cfg, { identidade: 'caju_abc', agora, validadeSeg: 3600 });
    const [cab, corpo, assinatura] = partes(token);
    assert.deepEqual(json(cab), { typ: 'JWT', alg: 'HS256', cty: 'twilio-fpa;v=1' });
    const c = json(corpo);
    assert.equal(c.iss, cfg.apiKeySid);
    assert.equal(c.sub, cfg.accountSid);
    assert.equal(c.exp - c.iat, 3600);
    assert.equal(c.iat, Math.floor(agora / 1000));
    assert.deepEqual(c.grants, { identity: 'caju_abc', voice: { outgoing: { application_sid: cfg.appSid } } }, 'só voz de saída: sem receber ligações');
    assert.equal(assinatura, createHmac('sha256', cfg.apiKeySecret).update(`${cab}.${corpo}`).digest('base64url'));
    assert.ok(!token.includes(cfg.apiKeySecret), 'o segredo nunca vai dentro do token');
  });

  test('identidade: estável, sem o e-mail e sem diferenciar maiúsculas', () => {
    assert.equal(identidadeDe('Ana@X.com'), identidadeDe('ana@x.com'));
    assert.notEqual(identidadeDe('ana@x.com'), identidadeDe('bia@x.com'));
    assert.match(identidadeDe('ana@x.com'), /^caju_[a-f0-9]{24}$/);
  });

  test('assinatura: bate com o exemplo publicado na documentação da Twilio e recusa qualquer adulteração', () => {
    const url = 'https://mycompany.com/myapp.php?foo=1&bar=2';
    const params = { Digits: '1234', To: '+18005551212', From: '+14158675310', Caller: '+14158675310', CallSid: 'CA1234567890ABCDE' };
    assert.equal(assinaturaTwilio('12345', url, params), 'GvWf1cFY/Q7PnoempGyD5oXAezc=');
    assert.equal(assinaturaValida('12345', url, params, 'GvWf1cFY/Q7PnoempGyD5oXAezc='), true);
    assert.equal(assinaturaValida('12345', url, { ...params, Digits: '9999' }, 'GvWf1cFY/Q7PnoempGyD5oXAezc='), false, 'parâmetro mudou');
    assert.equal(assinaturaValida('12345', `${url}&x=1`, params, 'GvWf1cFY/Q7PnoempGyD5oXAezc='), false, 'endereço mudou');
    assert.equal(assinaturaValida('outro', url, params, 'GvWf1cFY/Q7PnoempGyD5oXAezc='), false, 'token errado');
    for (const ruim of [undefined, null, '', 'x', 123, 'a'.repeat(500), ['GvWf1cFY/Q7PnoempGyD5oXAezc=']]) assert.equal(assinaturaValida('12345', url, params, ruim), false, String(ruim));
    assert.equal(assinaturaTwilio('12345', url, { A: ['2', '1'] }), assinaturaTwilio('12345', url, { A: ['1', '2'] }), 'valores repetidos entram em ordem');
  });

  test('TwiML: disca sem gravar, responde só quando o outro lado atende e escapa tudo', () => {
    const xml = twimlDiscar({ numero: '+5511988887777', callerId: '+551140001234', action: 'https://x.com/fim?ligacao=1&b=<2>', timeoutSeg: 40, limiteSeg: 3600 });
    assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?><Response><Dial /);
    assert.match(xml, /answerOnBridge="true"/);
    assert.match(xml, /record="do-not-record"/);
    assert.match(xml, /timeLimit="3600"/);
    assert.match(xml, /<Number>\+5511988887777<\/Number>/);
    assert.ok(xml.includes('ligacao=1&amp;b=&lt;2&gt;'), 'caracteres especiais escapados');
    assert.ok(!twimlDiscar({ numero: '</Number><Hangup/>', callerId: 'x', action: 'y', timeoutSeg: 1, limiteSeg: 1 }).includes('</Number><Hangup/>'), 'número não injeta XML');
  });
});

/* ───────── configuração ───────── */
describe('configuração das ligações (TWILIO_*)', () => {
  test('sem nenhuma variável: desligado; com todas: ligado; com algumas: falha dizendo o que falta', () => {
    assert.equal(configTeste().twilio, null);
    const c = configTeste(TW).twilio;
    assert.equal(c.numero, '+551140001234');
    assert.equal(c.porDia, 100);
    assert.equal(configTeste({ ...TW, TWILIO_LIGACOES_POR_DIA: '5' }).twilio.porDia, 5);
    assert.throws(() => configTeste({ TWILIO_ACCOUNT_SID: TW.TWILIO_ACCOUNT_SID }), /faltam TWILIO_API_KEY_SID, TWILIO_API_KEY_SECRET/);
    assert.throws(() => configTeste({ ...TW, TWILIO_NUMERO: '1140001234' }), /TWILIO_NUMERO em formato inválido/);
    assert.throws(() => configTeste({ ...TW, TWILIO_ACCOUNT_SID: 'x' }), /TWILIO_ACCOUNT_SID em formato inválido/);
    assert.throws(() => configTeste({ ...TW, TWILIO_LIGACOES_POR_DIA: '0' }), /TWILIO_LIGACOES_POR_DIA/);
  });

  test('o segredo não vira texto de erro nem sai no objeto de config convertido para JSON só por engano de log', () => {
    assert.throws(() => carregarConfig({ ...TW, TWILIO_NUMERO: 'x', ADMIN_EMAIL: ADMIN, SESSION_SECRET: 'segredo-de-teste-com-mais-de-32-caracteres!!' }), (e) => !e.message.includes(TW.TWILIO_API_KEY_SECRET) && !e.message.includes(TW.TWILIO_AUTH_TOKEN));
  });
});

/* ───────── API de ponta a ponta ───────── */
const esperar = async (cond, ms = 1000) => {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    if (await cond()) return;
    await new Promise((ok) => setTimeout(ok, 5));
  }
  throw new Error('tempo esgotado esperando a condição');
};

function whatsappFalso() {
  const socks = [];
  const deps = {
    abrirAuth: async () => ({ state: { creds: { registered: true }, keys: {} }, salvarCreds: async () => {}, apagarTudo: async () => {} }),
    criarSocket: async () => {
      const ouvintes = {};
      const sock = { ev: { on: (ev, fn) => (ouvintes[ev] ??= []).push(fn) }, user: null, emitir: (ev, d) => (ouvintes[ev] ?? []).forEach((f) => f(d)), sendMessage: async () => ({ key: { id: 'X' } }), logout: async () => {}, end() {} };
      socks.push(sock);
      return sock;
    },
    gerarQr: async () => ({ tamanho: 3, linhas: ['101', '010', '101'] }),
    temSessaoGuardada: async () => true,
    apagarEmDisco: async () => {},
    agendar: () => {},
    cancelar: () => {},
  };
  return { deps, atual: () => socks.at(-1) };
}
const mensagem = (id, de, texto, nome = 'Maria da Padaria') => ({ key: { id, remoteJid: de, fromMe: false }, pushName: nome, messageTimestamp: 1_796_890_000, message: { conversation: texto } });

const CONVERSA = '5511988887777-s'; // celular brasileiro
const FIXO = '551133334444-s';
const INTERNACIONAL = '14155552671-s';
const LID = '123456789012345-l'; // contato sem telefone visível

describe('ligações: API', () => {
  let s;
  let dono;
  let f;
  const post = (c, caminho, corpo) => c.post(`/api/admin/suporte${caminho}`, corpo);
  const preparar = (c = dono, conversa = CONVERSA) => post(c, '/ligacoes', { conversa });

  // O que a Twilio faz: manda formulário com a assinatura do endereço público (SITE_URL) + parâmetros.
  const aviso = async (caminho, params, { assinar = true, tipo = 'application/x-www-form-urlencoded' } = {}) => {
    const url = `${s.config.siteUrl}${caminho}`;
    const corpo = new URLSearchParams(params).toString();
    const r = await fetch(`${s.url}${caminho}`, {
      method: 'POST',
      headers: { 'Content-Type': tipo, ...(assinar ? { 'X-Twilio-Signature': typeof assinar === 'string' ? assinar : assinaturaTwilio(TW.TWILIO_AUTH_TOKEN, url, params) } : {}) },
      body: corpo,
    });
    return { status: r.status, tipo: r.headers.get('content-type'), texto: await r.text() };
  };
  const voz = (ligacaoId, de, extra = {}) => aviso('/api/twilio/voz', { ligacao: ligacaoId, CallSid: CALL_SID(), From: de, ...extra });
  const fim = (ligacaoId, params) => aviso(`/api/twilio/fim?ligacao=${ligacaoId}`, { CallSid: CALL_SID(), ...params });
  const deQuem = (email) => `client:${identidadeDe(email)}`;
  const leadDoCliente = async () => (await dono.post('/api/admin/crm/leads', { nome: 'Barbearia do Zé', whatsapp: '5511988887777', instagram: '@barbeariadoze', categoria: 'Barbearia' })).json.lead;
  const historico = async (id) => (await dono.get(`/api/admin/crm/leads/${id}`)).json.lead.historico.map((h) => h.texto);
  let sid = 0;
  const discar = async (c = dono, de = ADMIN) => {
    const { json } = await preparar(c);
    const r = await voz(json.ligacao.id, deQuem(de), { CallSid: CALL_SID(++sid) });
    return { id: json.ligacao.id, callSid: CALL_SID(sid), voz: r };
  };

  before(async () => {
    f = whatsappFalso();
    s = await subir({ whatsappDeps: f.deps, configExtra: TW });
    dono = await entrarComo(s);
    await post(dono, '/conectar', {});
    await esperar(() => f.atual()?.ev);
    f.atual().emitir('connection.update', { connection: 'open' });
    f.atual().emitir('messages.upsert', {
      type: 'notify',
      messages: [mensagem('A1', '5511988887777@s.whatsapp.net', 'oi'), mensagem('A2', '551133334444@s.whatsapp.net', 'oi', 'Fixo'), mensagem('A3', '14155552671@s.whatsapp.net', 'hi', 'Gringo'), mensagem('A4', '123456789012345@lid', 'oi', 'Sem número')],
    });
    await esperar(async () => (await dono.get('/api/admin/suporte/conversas')).json.conversas.length === 4);
  });
  after(() => s.fechar());

  test('exige sessão e a permissão "suporte"', async () => {
    assert.equal((await preparar(cliente(s.url))).status, 401);
    assert.equal((await cliente(s.url).get(`/api/admin/suporte/ligacoes?conversa=${CONVERSA}`)).status, 401);
    await dono.post('/api/admin/equipe', { email: 'sdr@exemplo.com', nome: 'Sofia SDR', papel: 'membro', funcao: 'sdr', permissoes: ['sdr'] });
    const sdr = await entrarComo(s, 'sdr@exemplo.com');
    assert.equal((await preparar(sdr)).status, 403, 'sem acesso ao Suporte não liga');
    assert.equal((await sdr.get(`/api/admin/suporte/ligacoes?conversa=${CONVERSA}`)).status, 403);
    // as rotas comuns (/api/admin/ligacoes) valem para Suporte, CRM e SDR; quem só tem Reuniões fica de fora
    assert.equal((await sdr.post(`/api/admin/ligacoes/${SEM_ID}/resultado`, { resultado: 'conversou' })).status, 404, 'SDR passa pela porta (a ligação é que não existe)');
    await dono.post('/api/admin/equipe', { email: 'reun@exemplo.com', nome: 'Rita Reuniões', papel: 'membro', funcao: 'atendente', permissoes: ['reunioes'] });
    const reun = await entrarComo(s, 'reun@exemplo.com');
    assert.equal((await reun.post(`/api/admin/ligacoes/${SEM_ID}/resultado`, { resultado: 'conversou' })).status, 403);
    assert.equal((await reun.get(`/api/admin/ligacoes/${SEM_ID}`)).status, 403);
    assert.equal((await reun.post('/api/admin/ligacoes/cliente', { lead: SEM_ID })).status, 403);
    assert.equal((await cliente(s.url).post('/api/admin/ligacoes/cliente', { lead: SEM_ID })).status, 401);
  });

  test('ligar para um cliente do CRM: o servidor escolhe o telefone do cadastro; só CRM ou SDR; Suporte sozinho não', async () => {
    const criar = async (corpo) => (await dono.post('/api/admin/crm/leads', corpo)).json.lead;
    const comZap = await criar({ nome: 'Padaria Pão Quente', whatsapp: '5511955554444', telefone: '1133335555', instagram: '@paoquente' });
    const soFixo = await criar({ nome: 'Oficina do Tião', telefone: '(11) 3344-5566', instagram: '@oficinatiao' });
    const gringo = await criar({ nome: 'Gringo Co', whatsapp: '14155552671', instagram: '@gringo' });
    const semNada = await criar({ nome: 'Sem Telefone Ltda', instagram: '@semtel' });
    const ligarLead = (c, lead) => c.post('/api/admin/ligacoes/cliente', { lead });

    const r = await ligarLead(dono, comZap.id);
    assert.equal(r.status, 201);
    assert.equal(r.json.ligacao.numero, '+5511955554444', 'WhatsApp primeiro');
    assert.equal(r.json.ligacao.nome, 'Padaria Pão Quente');
    assert.ok(r.json.token.split('.').length === 3);
    assert.equal((await s.repo.obterLigacao(r.json.ligacao.id)).lead_id, comZap.id, 'fica ligada ao cliente informado, mesmo que outro tenha o mesmo número');
    assert.equal((await ligarLead(dono, soFixo.id)).json.ligacao.numero, '+551133445566', 'sem WhatsApp, usa o fixo');
    const estrangeiro = await ligarLead(dono, gringo.id);
    assert.equal(estrangeiro.status, 422);
    assert.match(estrangeiro.json.mensagem, /não são números brasileiros/);
    const vazio = await ligarLead(dono, semNada.id);
    assert.equal(vazio.status, 422);
    assert.match(vazio.json.mensagem, /não tem telefone/);
    assert.equal((await ligarLead(dono, SEM_ID)).status, 404);
    assert.equal((await ligarLead(dono, 'x')).status, 422);
    assert.equal((await dono.post('/api/admin/ligacoes/cliente', { lead: comZap.id, numero: '+5511000000000' })).status, 422, 'o número nunca vem do navegador');
    assert.equal((await dono.post('/api/admin/ligacoes/cliente', {})).status, 422);

    // o fluxo completo: discar pelo aviso da Twilio vai para o número gravado e o fim anota no cliente certo
    const { id } = r.json.ligacao;
    const v = await voz(id, deQuem(ADMIN), { CallSid: CALL_SID(901) });
    assert.match(v.texto, /\+5511955554444/);
    await fim(id, { CallSid: CALL_SID(901), DialCallStatus: 'completed', DialCallDuration: '42' });
    assert.ok((await historico(comZap.id)).some((t) => /Ligou pelo painel para \(11\) 95555-4444: atendida \(0:42\)/.test(t)));

    // quem tem só CRM, só SDR liga; só Suporte (ou Reuniões) não
    await dono.post('/api/admin/equipe', { email: 'crm@exemplo.com', nome: 'Caio CRM', papel: 'membro', funcao: 'closer', permissoes: ['crm'] });
    await dono.post('/api/admin/equipe', { email: 'so-sdr@exemplo.com', nome: 'Sara SDR', papel: 'membro', funcao: 'sdr', permissoes: ['sdr'] });
    await dono.post('/api/admin/equipe', { email: 'so-sup@exemplo.com', nome: 'Sueli Suporte', papel: 'membro', funcao: 'atendente', permissoes: ['suporte'] });
    const caio = await entrarComo(s, 'crm@exemplo.com');
    const sara = await entrarComo(s, 'so-sdr@exemplo.com');
    const sueli = await entrarComo(s, 'so-sup@exemplo.com');
    const feita = await ligarLead(caio, comZap.id);
    assert.equal(feita.status, 201);
    assert.equal(feita.json.ligacao.por, 'Caio CRM');
    assert.equal((await ligarLead(sara, comZap.id)).status, 201);
    assert.equal((await ligarLead(sueli, comZap.id)).status, 403, 'Suporte liga por conversa, não por cliente do CRM');
    // cada pessoa vê/registra só a própria ligação
    assert.equal((await sara.get(`/api/admin/ligacoes/${feita.json.ligacao.id}`)).status, 403);
    assert.equal((await caio.get(`/api/admin/ligacoes/${feita.json.ligacao.id}`)).status, 200);
  });

  test('preparar: o servidor decide o número a partir da conversa e devolve um token de voz só para esta pessoa', async () => {
    const r = await preparar();
    assert.equal(r.status, 201);
    const { ligacao, token, expiraEm } = r.json;
    assert.equal(ligacao.numero, '+5511988887777');
    assert.equal(ligacao.nome, 'Maria da Padaria');
    assert.equal(ligacao.status, 'preparada');
    assert.ok(typeof ligacao.por === 'string' && ligacao.por.length > 0, 'mostra quem ligou');
    assert.equal(ligacao.callSid, undefined, 'identificador interno da Twilio não sai');
    assert.equal(expiraEm, '2026-12-10T16:00:00.000Z');
    const [, corpo] = token.split('.');
    assert.equal(JSON.parse(Buffer.from(corpo, 'base64url')).grants.identity, identidadeDe(ADMIN));
    assert.ok(!JSON.stringify(r.json).includes(TW.TWILIO_API_KEY_SECRET) && !JSON.stringify(r.json).includes(TW.TWILIO_AUTH_TOKEN), 'segredos ficam no servidor');
    assert.equal((await preparar(dono, FIXO)).json.ligacao.numero, '+551133334444');
  });

  test('preparar: recusa o que não dá para ligar (internacional, sem telefone, conversa inexistente) e campo extra', async () => {
    assert.equal((await preparar(dono, INTERNACIONAL)).status, 422);
    const lid = await preparar(dono, LID);
    assert.equal(lid.status, 422);
    assert.match(lid.json.mensagem, /não mostra o telefone/);
    assert.equal((await preparar(dono, '5511977776666-s')).status, 404);
    assert.equal((await preparar(dono, '../x')).status, 422);
    assert.equal((await post(dono, '/ligacoes', { conversa: CONVERSA, numero: '+5511000000000' })).status, 422, 'o número nunca vem do navegador');
    assert.equal((await post(dono, '/ligacoes', {})).status, 422);
  });

  test('aviso /voz: sem assinatura ou com assinatura errada, nada acontece', async () => {
    const { json } = await preparar();
    const id = json.ligacao.id;
    assert.equal((await aviso('/api/twilio/voz', { ligacao: id, CallSid: CALL_SID(), From: deQuem(ADMIN) }, { assinar: false })).status, 403);
    assert.equal((await aviso('/api/twilio/voz', { ligacao: id, CallSid: CALL_SID(), From: deQuem(ADMIN) }, { assinar: 'AAAA' })).status, 403);
    const trocado = await aviso('/api/twilio/voz', { ligacao: id, CallSid: CALL_SID(), From: deQuem(ADMIN) }, { assinar: assinaturaTwilio('token-errado', `${s.config.siteUrl}/api/twilio/voz`, { ligacao: id, CallSid: CALL_SID(), From: deQuem(ADMIN) }) });
    assert.equal(trocado.status, 403);
    assert.equal((await s.repo.obterLigacao(id)).status, 'preparada', 'continua sem ter sido usada');
    // um JSON "assinado" não é lido como aviso
    const json403 = await fetch(`${s.url}/api/twilio/voz`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Twilio-Signature': 'x' }, body: JSON.stringify({ ligacao: id }) });
    assert.equal(json403.status, 403);
  });

  test('aviso /voz válido: disca para o número GRAVADO, mostra o número da empresa, sem gravar', async () => {
    const { id, voz: r } = await discar();
    assert.equal(r.status, 200);
    assert.match(r.tipo, /text\/xml/);
    assert.match(r.texto, /<Number>\+5511988887777<\/Number>/);
    assert.match(r.texto, /callerId="\+551140001234"/);
    assert.match(r.texto, /answerOnBridge="true"/);
    assert.match(r.texto, /record="do-not-record"/);
    assert.ok(r.texto.includes(`action="${s.config.siteUrl}/api/twilio/fim?ligacao=${id}"`));
    const l = await s.repo.obterLigacao(id);
    assert.equal(l.status, 'chamando');
    assert.match(l.call_sid, /^CA/);
    assert.equal(l.iniciada_em, '2026-12-10T15:00:00.000Z');
  });

  test('aviso /voz: cada ligação disca UMA vez; pedido de outra pessoa, vencido, desconhecido ou torto desliga sem discar', async () => {
    const naoDiscou = (r) => assert.ok(r.status === 200 && /<Hangup\/>/.test(r.texto) && !/<Dial/.test(r.texto), r.texto);
    const { id } = await discar();
    naoDiscou(await voz(id, deQuem(ADMIN), { CallSid: CALL_SID(900) })); // repetição (replay)
    const outra = (await preparar()).json.ligacao.id;
    naoDiscou(await voz(outra, deQuem('intruso@exemplo.com'), { CallSid: CALL_SID(901) })); // identidade de outra pessoa
    naoDiscou(await voz(outra, 'client:caju_x', { CallSid: CALL_SID(902) }));
    naoDiscou(await voz(outra, '+5511999990000', { CallSid: CALL_SID(903) })); // veio do telefone, não do navegador
    naoDiscou(await voz(SEM_ID, deQuem(ADMIN)));
    naoDiscou(await voz('nao-e-uuid', deQuem(ADMIN)));
    naoDiscou(await voz(outra, deQuem(ADMIN), { CallSid: 'curto' }));
    naoDiscou(await aviso('/api/twilio/voz', { CallSid: CALL_SID(), From: deQuem(ADMIN) })); // sem o id da ligação
    assert.equal((await s.repo.obterLigacao(outra)).status, 'preparada', 'nenhuma das tentativas gastou a ligação');
    s.avancar(3 * 60_000); // passou do prazo de 2 minutos entre preparar e discar
    naoDiscou(await voz(outra, deQuem(ADMIN), { CallSid: CALL_SID(904) }));
    assert.equal((await s.repo.obterLigacao(outra)).status, 'preparada');
  });

  test('aviso /voz: parâmetro extra tentando trocar o número é ignorado', async () => {
    const { json } = await preparar();
    const r = await voz(json.ligacao.id, deQuem(ADMIN), { CallSid: CALL_SID(950), To: '+5511000000000', Number: '+5511000000001', numero: '+14155552671', callerId: '+5511000000002' });
    assert.match(r.texto, /<Number>\+5511988887777<\/Number>/);
    assert.ok(!/5511000000|14155552671/.test(r.texto));
  });

  test('aviso /fim: grava status e duração, anota no cliente do CRM e repetir o aviso não duplica', async () => {
    const lead = await leadDoCliente();
    const { id, callSid } = await discar();
    const r = await fim(id, { CallSid: callSid, DialCallStatus: 'completed', DialCallDuration: '135' });
    assert.equal(r.status, 200);
    assert.match(r.tipo, /text\/xml/);
    const l = await s.repo.obterLigacao(id);
    assert.deepEqual([l.status, l.duracao_s, l.lead_id === lead.id, l.nome], ['atendida', 135, true, 'Barbearia do Zé'], 'o nome do CRM tem prioridade sobre o do WhatsApp');
    assert.ok(l.encerrada_em);
    const antes = await historico(lead.id);
    assert.ok(antes.some((t) => /Ligou pelo painel para \(11\) 98888-7777: atendida \(2:15\)/.test(t)), antes.join(' | '));
    await fim(id, { CallSid: callSid, DialCallStatus: 'completed', DialCallDuration: '999' });
    assert.equal((await s.repo.obterLigacao(id)).duracao_s, 135, 'aviso repetido não muda nada');
    assert.equal((await historico(lead.id)).length, antes.length);
  });

  test('aviso /fim: cada resultado da operadora vira um status; duração só conta se atendeu; coisa estranha não derruba', async () => {
    for (const [twilio, esperado] of [['no-answer', 'nao-atendida'], ['busy', 'ocupado'], ['canceled', 'cancelada'], ['failed', 'falhou'], ['qualquer-coisa', 'falhou'], [undefined, 'falhou']]) {
      const { id, callSid } = await discar();
      assert.equal((await fim(id, { CallSid: callSid, ...(twilio ? { DialCallStatus: twilio } : {}), DialCallDuration: '40' })).status, 200);
      const l = await s.repo.obterLigacao(id);
      assert.deepEqual([l.status, l.duracao_s], [esperado, 0], String(twilio));
    }
    const { id, callSid } = await discar();
    await fim(id, { CallSid: callSid, DialCallStatus: 'completed', DialCallDuration: '-5' });
    assert.equal((await s.repo.obterLigacao(id)).duracao_s, 0, 'duração negativa vira zero');
    const outra = await discar();
    await fim(outra.id, { CallSid: outra.callSid, DialCallStatus: 'completed', DialCallDuration: '99999999' });
    assert.equal((await s.repo.obterLigacao(outra.id)).duracao_s, 3660, 'duração absurda é limitada');
  });

  test('aviso /fim: de outra chamada, de ligação que nunca discou ou desconhecida é ignorado (sempre 200 vazio)', async () => {
    const { id } = await discar();
    assert.equal((await fim(id, { CallSid: CALL_SID(777), DialCallStatus: 'completed', DialCallDuration: '10' })).status, 200);
    assert.equal((await s.repo.obterLigacao(id)).status, 'chamando', 'CallSid diferente: não vale');
    const nunca = (await preparar()).json.ligacao.id;
    await fim(nunca, { CallSid: CALL_SID(), DialCallStatus: 'completed', DialCallDuration: '10' });
    assert.equal((await s.repo.obterLigacao(nunca)).status, 'preparada');
    assert.equal((await fim(SEM_ID, { DialCallStatus: 'completed' })).status, 200);
    assert.equal((await aviso('/api/twilio/fim?ligacao=x', { DialCallStatus: 'completed' })).status, 200);
    assert.equal((await aviso('/api/twilio/fim', { DialCallStatus: 'completed' })).status, 200);
    assert.equal((await aviso(`/api/twilio/fim?ligacao=${id}`, { CallSid: CALL_SID(1), DialCallStatus: 'completed' }, { assinar: false })).status, 403);
  });

  test('resultado: quem ligou registra, entra no histórico do cliente; outra pessoa sem acesso total não; "não conectou" não vale', async () => {
    const lead = (await s.repo.listarLeads()).find((l) => l.whatsapp === '5511988887777');
    const { id, callSid } = await discar();
    await fim(id, { CallSid: callSid, DialCallStatus: 'completed', DialCallDuration: '60' });
    const r = await dono.post(`/api/admin/ligacoes/${id}/resultado`, { resultado: 'ligar-depois', nota: '  Pediu retorno na   quinta\n\n\n\nà tarde  ' });
    assert.equal(r.status, 200);
    assert.deepEqual([r.json.ligacao.resultado, r.json.ligacao.nota], ['ligar-depois', 'Pediu retorno na   quinta\n\nà tarde'], 'mesma limpeza das outras notas do painel');
    assert.ok((await historico(lead.id)).some((t) => /Resultado da ligação para \(11\) 98888-7777: pediu para ligar depois — Pediu retorno na quinta à tarde$/.test(t)));

    await dono.post('/api/admin/equipe', { email: 'ana@exemplo.com', nome: 'Ana Atendente', papel: 'membro', funcao: 'atendente', permissoes: ['suporte'] });
    await dono.post('/api/admin/equipe', { email: 'gil@exemplo.com', nome: 'Gil Gestor', papel: 'admin', funcao: 'gestao' });
    const ana = await entrarComo(s, 'ana@exemplo.com');
    const gil = await entrarComo(s, 'gil@exemplo.com');
    assert.equal((await ana.post(`/api/admin/ligacoes/${id}/resultado`, { resultado: 'conversou' })).status, 403, 'ligação de outra pessoa');
    assert.equal((await gil.post(`/api/admin/ligacoes/${id}/resultado`, { resultado: 'conversou' })).status, 200, 'acesso total corrige');
    const dela = (await preparar(ana)).json.ligacao.id;
    assert.equal((await ana.post(`/api/admin/ligacoes/${dela}/resultado`, { resultado: 'conversou' })).status, 409, 'ela nem chegou a ligar');
    const feita = await discar(ana, 'ana@exemplo.com');
    assert.equal((await ana.post(`/api/admin/ligacoes/${feita.id}/resultado`, { resultado: 'caixa-postal' })).status, 200);
  });

  test('painel aberto antes do deploy (rotas antigas em /suporte/ligacoes/:id) segue salvando o "Como foi?" com as mesmas regras', async () => {
    const { id, callSid } = await discar();
    await fim(id, { CallSid: callSid, DialCallStatus: 'completed', DialCallDuration: '40' });
    assert.equal((await dono.get(`/api/admin/suporte/ligacoes/${id}`)).json.ligacao.id, id);
    const r = await dono.post(`/api/admin/suporte/ligacoes/${id}/resultado`, { resultado: 'conversou', nota: 'Ótimo papo' });
    assert.equal(r.status, 200);
    assert.equal(r.json.ligacao.resultado, 'conversou');
    assert.equal((await dono.post(`/api/admin/suporte/ligacoes/${SEM_ID}/resultado`, { resultado: 'conversou' })).status, 404, 'ligação inexistente');
    assert.equal((await dono.post('/api/admin/suporte/ligacoes/x/resultado', { resultado: 'conversou' })).status, 422);
    assert.equal((await cliente(s.url).post(`/api/admin/suporte/ligacoes/${id}/resultado`, { resultado: 'conversou' })).status, 401, 'sem sessão');
    await dono.post('/api/admin/equipe', { email: 'sdr-antigo@exemplo.com', nome: 'Só SDR', papel: 'membro', funcao: 'sdr', permissoes: ['sdr'] });
    const sdr = await entrarComo(s, 'sdr-antigo@exemplo.com');
    assert.equal((await sdr.post(`/api/admin/suporte/ligacoes/${id}/resultado`, { resultado: 'conversou' })).status, 403, 'o caminho antigo continua exigindo a área Suporte');
  });

  test('resultado: valida id, resultado, nota e campos extras', async () => {
    const { id } = await discar();
    assert.equal((await dono.post(`/api/admin/ligacoes/${SEM_ID}/resultado`, { resultado: 'conversou' })).status, 404);
    assert.equal((await dono.post('/api/admin/ligacoes/x/resultado', { resultado: 'conversou' })).status, 422);
    assert.equal((await dono.post(`/api/admin/ligacoes/${id}/resultado`, { resultado: 'vendeu-tudo' })).status, 422);
    assert.equal((await dono.post(`/api/admin/ligacoes/${id}/resultado`, {})).status, 422);
    assert.equal((await dono.post(`/api/admin/ligacoes/${id}/resultado`, { resultado: 'conversou', nota: 'x'.repeat(301) })).status, 422);
    assert.equal((await dono.post(`/api/admin/ligacoes/${id}/resultado`, { resultado: 'conversou', status: 'atendida', duracao_s: 9999 })).status, 422, 'status e duração não são editáveis pelo navegador');
    assert.equal((await dono.post(`/api/admin/ligacoes/${id}/resultado`, { resultado: 'conversou', nota: '<img src=x onerror=alert(1)>' })).json.ligacao.nota, '<img src=x onerror=alert(1)>', 'texto é guardado como texto; a tela usa textContent');
  });

  test('consultar uma ligação (o painel confere o desfecho): só quem ligou ou acesso total; id torto e desconhecido são recusados', async () => {
    const { id, callSid } = await discar();
    let r = await dono.get(`/api/admin/ligacoes/${id}`);
    assert.equal(r.status, 200);
    assert.equal(r.json.ligacao.status, 'chamando', 'o aviso de fim ainda não chegou');
    await fim(id, { CallSid: callSid, DialCallStatus: 'failed', DialCallDuration: '0' });
    r = await dono.get(`/api/admin/ligacoes/${id}`);
    assert.deepEqual([r.json.ligacao.status, r.json.ligacao.duracaoSeg], ['falhou', 0], 'trial com número não verificado: a Twilio devolve "failed"');
    assert.ok(!JSON.stringify(r.json).includes('call_sid') && !JSON.stringify(r.json).includes(callSid) && !('membro_email' in r.json.ligacao), 'sem dados internos');
    assert.equal((await dono.get(`/api/admin/ligacoes/${SEM_ID}`)).status, 404);
    assert.equal((await dono.get('/api/admin/ligacoes/nao-e-uuid')).status, 422);
    assert.equal((await cliente(s.url).get(`/api/admin/ligacoes/${id}`)).status, 401);
    await dono.post('/api/admin/equipe', { email: 'bia@exemplo.com', nome: 'Bia Atendente', papel: 'membro', funcao: 'atendente', permissoes: ['suporte'] });
    await dono.post('/api/admin/equipe', { email: 'gui@exemplo.com', nome: 'Gui Gestor', papel: 'admin', funcao: 'gestao' });
    const bia = await entrarComo(s, 'bia@exemplo.com');
    const gui = await entrarComo(s, 'gui@exemplo.com');
    assert.equal((await bia.get(`/api/admin/ligacoes/${id}`)).status, 403, 'ligação de outra pessoa');
    assert.equal((await gui.get(`/api/admin/ligacoes/${id}`)).status, 200, 'acesso total vê');
  });

  test('ligações recentes da conversa: mais novas primeiro, sem dados internos', async () => {
    const r = await dono.get(`/api/admin/suporte/ligacoes?conversa=${CONVERSA}`);
    assert.equal(r.status, 200);
    assert.equal(r.json.configurado, true);
    assert.ok(r.json.ligacoes.length > 0 && r.json.ligacoes.length <= 8);
    assert.ok(r.json.ligacoes.every((l) => l.numero === '+5511988887777'));
    const datas = r.json.ligacoes.map((l) => l.criadaEm);
    assert.deepEqual(datas, [...datas].sort().reverse());
    assert.ok(!JSON.stringify(r.json).includes('call_sid') && !JSON.stringify(r.json).includes('@exemplo.com'), 'sem call_sid nem e-mails');
    assert.equal((await dono.get('/api/admin/suporte/ligacoes?conversa=nada')).status, 422);
    assert.equal((await dono.get('/api/admin/suporte/ligacoes')).status, 422);
    assert.deepEqual((await dono.get(`/api/admin/suporte/ligacoes?conversa=${INTERNACIONAL}`)).json.ligacoes, []);
  });

  test('a política de segurança do navegador só libera a Twilio quando as ligações estão ativas', async () => {
    const csp = (await cliente(s.url).get('/api/saude')).headers.get('content-security-policy');
    assert.match(csp, /connect-src[^;]*https:\/\/\*\.twilio\.com wss:\/\/\*\.twilio\.com/);
    assert.match(csp, /media-src[^;]*https:\/\/\*\.twilio\.com/);
    assert.match(csp, /script-src 'self'(;|$)/, 'nenhum script de fora');
    const sem = await subir();
    const cspSem = (await cliente(sem.url).get('/api/saude')).headers.get('content-security-policy');
    assert.ok(!/twilio/.test(cspSem), 'sem Twilio, a política não muda');
    await sem.fechar();
  });
});

describe('ligações: limite por dia e instalação sem Twilio', () => {
  test('limite diário: passou, 429; no dia seguinte libera', async () => {
    const f = whatsappFalso();
    const s = await subir({ whatsappDeps: f.deps, configExtra: { ...TW, TWILIO_LIGACOES_POR_DIA: '2' } });
    try {
      let dono = await entrarComo(s);
      await dono.post('/api/admin/suporte/conectar', {});
      await esperar(() => f.atual()?.ev);
      f.atual().emitir('connection.update', { connection: 'open' });
      f.atual().emitir('messages.upsert', { type: 'notify', messages: [mensagem('A1', '5511988887777@s.whatsapp.net', 'oi')] });
      await esperar(async () => (await dono.get('/api/admin/suporte/conversas')).json.conversas.length === 1);
      const pedir = () => dono.post('/api/admin/suporte/ligacoes', { conversa: CONVERSA });
      assert.equal((await pedir()).status, 201);
      assert.equal((await pedir()).status, 201);
      const barrada = await pedir();
      assert.equal(barrada.status, 429);
      assert.match(barrada.json.mensagem, /Limite de 2 ligações por dia/);
      s.avancar(24 * 3600_000);
      dono = await entrarComo(s);
      assert.equal((await pedir()).status, 201, 'o contador é por dia de São Paulo');
    } finally {
      await s.fechar();
    }
  });

  test('sem Twilio configurada: ligar diz isso com clareza e os avisos da Twilio não existem', async () => {
    const f = whatsappFalso();
    const s = await subir({ whatsappDeps: f.deps });
    try {
      const dono = await entrarComo(s);
      await dono.post('/api/admin/suporte/conectar', {});
      await esperar(() => f.atual()?.ev);
      f.atual().emitir('connection.update', { connection: 'open' });
      f.atual().emitir('messages.upsert', { type: 'notify', messages: [mensagem('A1', '5511988887777@s.whatsapp.net', 'oi')] });
      await esperar(async () => (await dono.get('/api/admin/suporte/conversas')).json.conversas.length === 1);
      const r = await dono.post('/api/admin/suporte/ligacoes', { conversa: CONVERSA });
      assert.equal(r.status, 503);
      assert.equal(r.json.codigo, 'LIGACAO_INDISPONIVEL');
      assert.equal((await dono.get(`/api/admin/suporte/ligacoes?conversa=${CONVERSA}`)).json.configurado, false);
      const aviso = await fetch(`${s.url}/api/twilio/voz`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': 'x' }, body: 'ligacao=x' });
      assert.ok(aviso.status >= 400 && aviso.status !== 500, `status ${aviso.status}`);
      assert.ok(!(await aviso.text()).includes('<Dial'), 'jamais discar sem estar configurado');
    } finally {
      await s.fechar();
    }
  });
});

/* ───────── repositório: a mesma bateria na memória e no Postgres real ───────── */
const sql = (f) => readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), 'utf8');
const migracoes = () => readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter((f) => f.endsWith('.sql')).sort();

function suite(nome, criar) {
  describe(`repositório ${nome}: ligações`, () => {
    let repo;
    let fechar;
    let lead;
    before(async () => {
      ({ repo, fechar } = await criar());
      lead = await repo.criarLead({ chave: 'wa:551100000009', nome: 'Cliente' });
    });
    after(() => fechar?.());
    const nova = (extra = {}) => repo.criarLigacao({ numero: '+5511988887777', nome: 'Maria', membroEmail: 'a@x.com', membroNome: 'Ana', ...extra });

    test('criar, obter, iniciar (uma vez só), atualizar só colunas conhecidas, listar e contar', async () => {
      const a = await nova({ leadId: lead.id });
      assert.match(a.id, /^[0-9a-f-]{36}$/);
      assert.deepEqual([a.status, a.duracao_s, a.call_sid, a.resultado, a.nota, a.iniciada_em, a.encerrada_em, a.lead_id === lead.id], ['preparada', 0, null, null, '', null, null, true]);
      assert.equal((await repo.obterLigacao(a.id)).numero, '+5511988887777');
      assert.equal(await repo.obterLigacao(SEM_ID), null);

      const ini = await repo.iniciarLigacao(a.id, { callSid: CALL_SID(5), em: '2026-12-11T12:00:00Z' });
      assert.deepEqual([ini.status, ini.call_sid, ini.iniciada_em], ['chamando', CALL_SID(5), '2026-12-11T12:00:00.000Z']);
      assert.equal(await repo.iniciarLigacao(a.id, { callSid: CALL_SID(6), em: '2026-12-11T12:01:00Z' }), null, 'segunda tentativa não passa');
      assert.equal((await repo.obterLigacao(a.id)).call_sid, CALL_SID(5), 'e não troca o CallSid');
      assert.equal(await repo.iniciarLigacao(SEM_ID, { callSid: CALL_SID(7), em: '2026-12-11T12:00:00Z' }), null);

      const fim = await repo.atualizarLigacao(a.id, { status: 'atendida', duracao_s: 61, resultado: 'conversou', nota: 'ok', encerrada_em: '2026-12-11T12:03:00Z', id: 'x', numero: '+5500', membro_email: 'z@z.com', call_sid: 'CAx', lead_id: null });
      assert.deepEqual([fim.status, fim.duracao_s, fim.resultado, fim.nota, fim.encerrada_em], ['atendida', 61, 'conversou', 'ok', '2026-12-11T12:03:00.000Z']);
      assert.deepEqual([fim.id === a.id, fim.numero, fim.membro_email, fim.call_sid, fim.lead_id === lead.id], [true, '+5511988887777', 'a@x.com', CALL_SID(5), true], 'só colunas conhecidas mudam');
      assert.equal(await repo.atualizarLigacao(SEM_ID, { nota: 'x' }), null);

      const b = await nova({ numero: '+551133334444' });
      assert.equal((await repo.listarLigacoes()).length >= 2, true);
      assert.deepEqual((await repo.listarLigacoes({ numero: '+551133334444' })).map((l) => l.id), [b.id]);
      assert.equal((await repo.listarLigacoes({ limite: 1 })).length, 1);
      assert.equal(await repo.contarLigacoesDesde('2000-01-01T00:00:00Z'), (await repo.listarLigacoes({ limite: 200 })).length);
      assert.equal(await repo.contarLigacoesDesde('2999-01-01T00:00:00Z'), 0);
    });

    test('cliente desconhecido vira ligação "sem cliente"; apagar o cliente mantém a ligação no registro', async () => {
      assert.equal((await nova({ leadId: SEM_ID })).lead_id, null);
      const l = await repo.criarLead({ chave: 'wa:551100000010', nome: 'Some' });
      const lig = await nova({ leadId: l.id });
      assert.equal(await repo.removerLead(l.id), true);
      assert.equal((await repo.obterLigacao(lig.id)).lead_id, null);
    });
  });
}

suite('em memória', async () => ({ repo: criarRepoMemoria() }));
suite('Postgres (migrações aplicadas)', async () => {
  const db = new PGlite();
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
  for (const arquivo of migracoes()) await db.exec(sql(arquivo));
  await db.exec(sql('0012_ligacoes.sql')); // idempotente: rodar de novo não pode falhar
  await db.exec('set role caju_app');
  return { repo: criarRepoPostgres(db), fechar: () => db.close() };
});

describe('migração 0012 no Postgres: o que o banco garante sozinho', () => {
  let db;
  before(async () => {
    db = new PGlite();
    await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
    await db.exec(`create table public.accounts (id int primary key, saldo numeric); insert into public.accounts values (1, 100);`); // "outro sistema"
    for (const arquivo of migracoes()) await db.exec(sql(arquivo));
    await db.exec('set role caju_app');
  });
  after(() => db.close());
  const codigo = (p) => p.then(() => null, (e) => e.code);
  const ins = (extra = {}) => {
    const base = { numero: '+5511988887777', membro_email: 'a@x.com', ...extra };
    const cols = Object.keys(base);
    return db.query(`insert into caju_ligacoes (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, cols.map((c) => base[c]));
  };

  test('constraints recusam lixo (número fora do padrão, status, resultado, textos longos, duração)', async () => {
    assert.equal(await codigo(ins()), null);
    assert.equal(await codigo(ins({ numero: '+14155552671' })), '23514', 'só Brasil');
    assert.equal(await codigo(ins({ numero: '5511988887777' })), '23514', 'precisa do +');
    assert.equal(await codigo(ins({ status: 'sumiu' })), '23514');
    assert.equal(await codigo(ins({ resultado: 'vendeu' })), '23514');
    assert.equal(await codigo(ins({ nota: 'x'.repeat(301) })), '23514');
    assert.equal(await codigo(ins({ duracao_s: -1 })), '23514');
    assert.equal(await codigo(ins({ membro_email: 'a' })), '23514');
    assert.equal(await codigo(ins({ lead_id: SEM_ID })), '23503', 'chave estrangeira');
  });

  test('o usuário limitado não apaga o registro, não altera a estrutura nem alcança tabelas de outro sistema', async () => {
    assert.equal(await codigo(db.query('delete from public.caju_ligacoes')), '42501', 'registro de ligações não se apaga pelo painel');
    assert.equal(await codigo(db.query('alter table public.caju_ligacoes add column x int')), '42501');
    assert.equal(await codigo(db.query('select * from public.accounts')), '42501');
    await db.exec('reset role');
    assert.equal((await db.query(`select relrowsecurity from pg_class where relname = 'caju_ligacoes'`)).rows[0].relrowsecurity, true, 'RLS ligada');
    assert.equal((await db.query('select saldo from public.accounts')).rows[0].saldo, '100');
  });
});
