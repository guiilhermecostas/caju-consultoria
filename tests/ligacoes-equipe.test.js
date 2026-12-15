// Várias pessoas ligando AO MESMO TEMPO pelo painel (ex.: 4 atendentes no mesmo escritório, que saem para a internet pelo MESMO IP):
// cada uma tem o próprio token de voz, a própria ligação e o próprio limite por minuto. Servidor HTTP real, limites de produção
// (12 ligações por minuto POR PESSOA), Twilio falsa (nenhuma ligação de verdade).
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { assinaturaTwilio, identidadeDe } from '../server/lib/twilio.js';
import { entrarComo, subir } from './ajuda.js';

const TW = {
  TWILIO_ACCOUNT_SID: `AC${'a'.repeat(32)}`,
  TWILIO_API_KEY_SID: `SK${'b'.repeat(32)}`,
  TWILIO_API_KEY_SECRET: 'segredo-da-chave-de-api',
  TWILIO_TWIML_APP_SID: `AP${'c'.repeat(32)}`,
  TWILIO_AUTH_TOKEN: 'token-de-autenticacao-da-conta',
  TWILIO_NUMERO: '+551140001234',
};
const EMAILS = ['ana@exemplo.com', 'bruno@exemplo.com', 'carla@exemplo.com', 'diego@exemplo.com'];

describe('ligações: 4 atendentes ao mesmo tempo (mesmo IP)', () => {
  let s;
  let dono;
  let pessoas;
  let leads;
  const ligar = (c, lead) => c.post('/api/admin/ligacoes/cliente', { lead });
  const aviso = async (caminho, params) => {
    const r = await fetch(`${s.url}${caminho}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': assinaturaTwilio(TW.TWILIO_AUTH_TOKEN, `${s.config.siteUrl}${caminho}`, params) },
      body: new URLSearchParams(params).toString(),
    });
    return { status: r.status, texto: await r.text() };
  };

  before(async () => {
    s = await subir({ configExtra: TW, limites: { ligacoes: 12, painel: 240 } }); // os limites de PRODUÇÃO (os outros testes usam 10 mil)
    dono = await entrarComo(s);
    for (const email of EMAILS) await dono.post('/api/admin/equipe', { email, nome: email.split('@')[0], papel: 'membro', funcao: 'sdr', permissoes: ['crm', 'sdr'] });
    pessoas = [];
    for (const email of EMAILS) pessoas.push(await entrarComo(s, email));
    leads = [];
    for (let i = 0; i < 12; i += 1) leads.push((await dono.post('/api/admin/crm/leads', { nome: `Empresa ${i}`, whatsapp: `55119888870${String(i).padStart(2, '0')}` })).json.lead);
  });
  after(() => s.fechar());

  test('os 4 preparam ligações juntas (em paralelo): cada um recebe o próprio token e a própria ligação', async () => {
    const respostas = await Promise.all(pessoas.map((c, i) => ligar(c, leads[i].id)));
    assert.deepEqual(respostas.map((r) => r.status), [201, 201, 201, 201]);
    const ids = respostas.map((r) => r.json.ligacao.id);
    assert.equal(new Set(ids).size, 4, 'quatro ligações diferentes');
    const tokens = respostas.map((r) => r.json.token ?? r.json.voz?.token ?? JSON.stringify(r.json).match(/eyJ[\w-]+\.[\w-]+\.[\w-]+/)?.[0]);
    assert.equal(new Set(tokens).size, 4, 'um token de voz por pessoa');
    assert.ok(tokens.every(Boolean));
  });

  test('a Twilio liga as 4 de uma vez: cada ligação só disca para quem a preparou', async () => {
    const preparadas = await Promise.all(pessoas.map((c, i) => ligar(c, leads[4 + i].id)));
    const ids = preparadas.map((r) => r.json.ligacao.id);
    // a Twilio chama /voz para as 4 ao mesmo tempo, cada uma da identidade de quem preparou
    const vozes = await Promise.all(ids.map((id, i) => aviso('/api/twilio/voz', { ligacao: id, CallSid: `CA${String(i + 1).padStart(32, '0')}`, From: `client:${identidadeDe(EMAILS[i])}` })));
    assert.deepEqual(vozes.map((v) => v.status), [200, 200, 200, 200]);
    assert.ok(vozes.every((v) => /<Dial/.test(v.texto)));
    // uma ligação não pode ser discada por outra pessoa (a identidade conferida é a de quem preparou)
    const intrusa = await ligar(pessoas[0], leads[8].id);
    const roubo = await aviso('/api/twilio/voz', { ligacao: intrusa.json.ligacao.id, CallSid: `CA${'9'.padStart(32, '0')}`, From: `client:${identidadeDe(EMAILS[1])}` });
    assert.ok(!/<Dial/.test(roubo.texto), 'outra pessoa não disca a ligação de quem preparou');
  });

  test('o limite por minuto é de CADA pessoa: uma estourar não trava as outras (mesmo IP)', async () => {
    const [ana, ...outros] = pessoas;
    let ultimo;
    for (let i = 0; i < 14; i += 1) ultimo = await ligar(ana, leads[i % leads.length].id); // Ana passa de 12 no minuto
    assert.equal(ultimo.status, 429, 'a Ana bateu no limite dela');
    for (const c of outros) {
      const r = await ligar(c, leads[9].id);
      assert.equal(r.status, 201, 'os outros três continuam ligando normalmente');
    }
  });
});
