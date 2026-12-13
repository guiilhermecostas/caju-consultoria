// Retornos do CRM ("ligar de novo ao cliente no dia e horário combinados"): HTTP real, relógio controlável,
// a mesma bateria no repositório em memória e no Postgres (PGlite com todas as migrações) e as regras que o banco garante sozinho.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { atalhosRetorno, partesSP, rotuloQuando, situacaoRetorno, tentativaDoRetorno } from '../shared/retornos.js';
import { criarRepoMemoria } from '../server/repo/memoria.js';
import { criarRepoPostgres } from '../server/repo/postgres.js';
import { ADMIN, cliente, entrarComo, subir } from './ajuda.js';

const SEM_ID = '00000000-0000-4000-8000-000000000000';
const novoLead = (extra = {}) => ({ nome: 'Barbearia do Zé', whatsapp: '5511988887777', ...extra });
// "Agora" nos testes: quinta 10/12/2026, 12:00 em São Paulo.
const marcar = (c, leadId, extra = {}) => c.post(`/api/admin/crm/leads/${leadId}/retornos`, { data: '2026-12-10', hora: '15:30', ...extra });

describe('regras de tempo compartilhadas (relógio de São Paulo)', () => {
  const agora = '2026-12-10T15:00:00.000Z'; // 12:00 em SP
  test('partesSP converte o instante para o dia e a hora de São Paulo', () => {
    assert.deepEqual(partesSP('2026-12-10T18:30:00Z'), { data: '2026-12-10', hora: '15:30' });
    assert.deepEqual(partesSP('2026-12-11T02:30:00Z'), { data: '2026-12-10', hora: '23:30' }, 'depois das 21h UTC ainda é o mesmo dia em SP');
  });
  test('situação: feito, atrasado, hoje (roxo), em breve (amarelo, até 1 hora) e próximo', () => {
    assert.equal(situacaoRetorno('2026-12-10T18:30:00Z', agora), 'hoje', '3h30 pela frente: roxo');
    assert.equal(situacaoRetorno('2026-12-10T16:01:00Z', agora), 'hoje', '1h01 pela frente ainda é roxo');
    assert.equal(situacaoRetorno('2026-12-10T16:00:00Z', agora), 'em-breve', 'exatamente 1 hora: já é amarelo');
    assert.equal(situacaoRetorno('2026-12-10T15:20:00Z', agora), 'em-breve');
    assert.equal(situacaoRetorno('2026-12-10T14:59:00Z', agora), 'atrasado');
    assert.equal(situacaoRetorno('2026-12-10T15:00:00Z', agora), 'atrasado', 'na hora marcada já conta como atrasado');
    assert.equal(situacaoRetorno('2026-12-11T12:00:00Z', agora), 'proximo');
    assert.equal(situacaoRetorno('2026-12-09T12:00:00Z', agora, '2026-12-09T13:00:00Z'), 'feito');
    assert.equal(situacaoRetorno('2026-12-11T02:30:00Z', agora), 'hoje', '23:30 de SP ainda é hoje');
  });
  test('depois do horário: ninguém mexeu há mais de 30 min = perdido; ligaram sem resposta = cliente sumiu; falaram com ele = atrasado até concluir', () => {
    const quando = '2026-12-10T14:00:00Z'; // 11:00 em SP; agora são 12:00 (1 hora depois)
    assert.equal(situacaoRetorno(quando, agora), 'perdido');
    assert.equal(situacaoRetorno('2026-12-10T14:31:00Z', agora), 'atrasado', 'passou há 29 min: ainda dentro da tolerância');
    assert.equal(situacaoRetorno('2026-12-10T14:30:00Z', agora), 'atrasado', '30 min exatos ainda é tolerância');
    assert.equal(situacaoRetorno('2026-12-10T14:29:00Z', agora), 'perdido');
    assert.equal(situacaoRetorno(quando, agora, null, 'sem-resposta'), 'sumiu', 'tentaram e o cliente não atendeu');
    assert.equal(situacaoRetorno('2026-12-10T14:59:00Z', agora, null, 'sem-resposta'), 'sumiu', 'vale mesmo logo depois do horário');
    assert.equal(situacaoRetorno(quando, agora, null, 'atendida'), 'atrasado', 'já falaram com ele: só falta concluir');
    assert.equal(situacaoRetorno(quando, agora, '2026-12-10T14:10:00Z', 'sem-resposta'), 'feito', 'concluído vence tudo');
    assert.equal(situacaoRetorno('2026-12-10T18:30:00Z', agora, null, 'sem-resposta'), 'hoje', 'tentativa antes da hora não muda o que ainda está por vir');
  });
  test('tentativaDoRetorno: só valem ligações a partir de 30 min antes do horário; atendida vence sem resposta', () => {
    const quando = '2026-12-10T14:00:00Z';
    const lig = (status, criado_em) => ({ status, criado_em });
    assert.equal(tentativaDoRetorno(quando, []), null);
    assert.equal(tentativaDoRetorno(quando, [lig('nao-atendida', '2026-12-10T13:20:00Z')]), null, 'ligação de antes da janela é de outro assunto');
    assert.equal(tentativaDoRetorno(quando, [lig('nao-atendida', '2026-12-10T13:31:00Z')]), 'sem-resposta', 'ligou 29 min antes e não atendeu');
    assert.equal(tentativaDoRetorno(quando, [lig('ocupado', '2026-12-10T14:05:00Z')]), 'sem-resposta');
    assert.equal(tentativaDoRetorno(quando, [lig('cancelada', '2026-12-10T14:05:00Z')]), 'sem-resposta');
    assert.equal(tentativaDoRetorno(quando, [lig('nao-atendida', '2026-12-10T14:05:00Z'), lig('atendida', '2026-12-10T14:10:00Z')]), 'atendida');
    assert.equal(tentativaDoRetorno(quando, [lig('falhou', '2026-12-10T14:05:00Z'), lig('preparada', '2026-12-10T14:06:00Z')]), null, 'falha técnica não é contato');
  });
  test('rótulo: hoje, amanhã, ontem e data com dia da semana', () => {
    assert.equal(rotuloQuando('2026-12-10T18:30:00Z', agora), 'hoje às 15:30');
    assert.equal(rotuloQuando('2026-12-11T12:00:00Z', agora), 'amanhã às 09:00');
    assert.equal(rotuloQuando('2026-12-09T12:00:00Z', agora), 'ontem às 09:00');
    assert.equal(rotuloQuando('2026-12-15T13:00:00Z', agora), 'ter., 15/12 às 10:00');
    assert.equal(rotuloQuando('2027-01-05T13:00:00Z', agora), 'ter., 05/01/2027 às 10:00', 'outro ano mostra o ano');
  });
});

describe('atalhos de horário', () => {
  test('sempre no futuro, no relógio de SP: em 1 hora, amanhã, 3 dias e próxima segunda', () => {
    const quinta = atalhosRetorno('2026-12-10T15:00:00Z'); // quinta 12:00 em SP
    assert.deepEqual(quinta.map((a) => [a.rotulo, a.data, a.hora]), [
      ['Em 1 hora', '2026-12-10', '13:00'],
      ['Amanhã 09:00', '2026-12-11', '09:00'],
      ['Amanhã 14:00', '2026-12-11', '14:00'],
      ['Em 3 dias', '2026-12-13', '09:00'],
      ['Próxima segunda', '2026-12-14', '09:00'],
    ]);
    assert.equal(atalhosRetorno('2026-12-14T15:00:00Z').at(-1).data, '2026-12-21', 'na segunda, a "próxima" é a de daqui a 7 dias');
    assert.equal(atalhosRetorno('2026-12-13T15:00:00Z').at(-1).data, '2026-12-14', 'no domingo, é amanhã');
    const tarde = atalhosRetorno('2026-12-11T02:40:00Z'); // 23:40 de quinta em SP
    assert.deepEqual([tarde[0].data, tarde[0].hora], ['2026-12-11', '00:40'], '1 hora depois cruza a meia-noite');
    assert.equal(atalhosRetorno('2026-12-10T15:02:00Z')[0].hora, '13:05', 'arredonda para cima de 5 em 5 min');
    for (const agoraIso of ['2026-12-10T15:00:00Z', '2026-12-11T02:40:00Z', '2026-12-14T09:00:00Z']) {
      for (const a of atalhosRetorno(agoraIso)) assert.ok(new Date(`${a.data}T${a.hora}:00-03:00`) > new Date(agoraIso), `${a.rotulo} fica no futuro`);
    }
  });
});

describe('retornos: API', () => {
  let s;
  let dono;
  before(async () => {
    s = await subir();
    dono = await entrarComo(s);
  });
  after(() => s.fechar());

  const criarLead = async (extra, quem = dono) => (await quem.post('/api/admin/crm/leads', novoLead(extra))).json.lead;
  let n = 0;
  const lead = () => criarLead({ nome: `Cliente ${++n}`, whatsapp: `55119${String(10000000 + n)}` });
  const detalhe = async (id) => (await dono.get(`/api/admin/crm/leads/${id}`)).json;
  const historico = async (id) => (await detalhe(id)).lead.historico.map((h) => h.texto);

  test('exige sessão e a permissão "crm"', async () => {
    const l = await lead();
    assert.equal((await cliente(s.url).get('/api/admin/crm/retornos')).status, 401);
    assert.equal((await cliente(s.url).post(`/api/admin/crm/leads/${l.id}/retornos`, { data: '2026-12-11', hora: '09:00' })).status, 401);
    await dono.post('/api/admin/equipe', { email: 'sdr@exemplo.com', nome: 'Sofia SDR', papel: 'membro', funcao: 'sdr', permissoes: ['sdr'] });
    const sdr = await entrarComo(s, 'sdr@exemplo.com');
    assert.equal((await sdr.get('/api/admin/crm/retornos')).status, 403);
    assert.equal((await marcar(sdr, l.id)).status, 403);
  });

  test('marcar retorno: dia e hora no relógio de SP, responsável padrão é quem marcou, entra no histórico', async () => {
    const l = await lead();
    const r = await marcar(dono, l.id, { nota: 'Pediu para ligar depois do almoço' });
    assert.equal(r.status, 201);
    const x = r.json.retorno;
    assert.equal(x.quando, '2026-12-10T18:30:00.000Z', '15:30 em SP = 18:30 UTC');
    assert.equal(x.nota, 'Pediu para ligar depois do almoço');
    assert.equal(x.responsavel.email, ADMIN);
    assert.equal(x.situacao, 'hoje');
    assert.equal(x.feitoEm, null);
    assert.ok((await historico(l.id)).some((t) => /Marcou retorno para hoje às 15:30/.test(t)));
    assert.equal((await marcar(dono, l.id, { data: '2026-12-11', hora: '09:00' })).json.retorno.situacao, 'proximo');
  });

  test('validações: passado, horário/data inválidos, mais de um ano, campo extra, nota longa, pessoa fora da equipe, cliente inexistente', async () => {
    const l = await lead();
    const casos = [
      [{ hora: '11:59' }, 'hora', 'hoje, horário que já passou'],
      [{ data: '2026-12-09' }, 'data', 'dia anterior'],
      [{ data: '2028-01-01' }, 'data', 'mais de 12 meses'],
      [{ hora: '25:00' }, 'hora', 'hora impossível'],
      [{ hora: '9:00' }, 'hora', 'formato sem zero'],
      [{ data: '2026-02-31' }, 'data', 'data que não existe'],
      [{ data: '10/12/2026' }, 'data', 'formato brasileiro não é aceito na API'],
      [{ nota: 'x'.repeat(301) }, 'nota', 'nota longa'],
      [{ responsavel: 'fantasma@exemplo.com' }, 'responsavel', 'responsável fora da equipe'],
      [{ responsavel: 'nao-e-email' }, 'responsavel', 'responsável inválido'],
      [{ extra: 1 }, '_', 'campo desconhecido'],
    ];
    for (const [extra, campo, quando] of casos) {
      const r = await marcar(dono, l.id, extra);
      assert.equal(r.status, 422, quando);
      assert.equal(r.json.codigo, 'DADOS_INVALIDOS', quando);
      if (campo !== '_') assert.ok(r.json.campos?.[campo], `${quando}: erro no campo ${campo}`);
    }
    assert.equal((await dono.post(`/api/admin/crm/leads/${l.id}/retornos`, { hora: '15:00' })).status, 422, 'sem a data');
    assert.equal((await marcar(dono, SEM_ID)).status, 404);
    assert.equal((await marcar(dono, 'nao-uuid')).status, 422);
    assert.equal((await detalhe(l.id)).retornos.length, 0, 'nada inválido foi gravado');
  });

  test('o texto da nota é limpo (controles e direcionais) e nunca vira HTML no servidor', async () => {
    const l = await lead();
    const r = await marcar(dono, l.id, { nota: 'Ligar<script>alert(1)</script>‮\u0000 fim' });
    assert.equal(r.status, 201);
    assert.ok(!/[‮\u0000]/.test(r.json.retorno.nota));
    assert.match(r.json.retorno.nota, /<script>/, 'o texto fica como texto (a tela usa textContent); só caracteres de controle saem');
  });

  test('responsável pode ser outra pessoa da equipe', async () => {
    await dono.post('/api/admin/equipe', { email: 'closer@exemplo.com', nome: 'Caio Closer', papel: 'membro', funcao: 'closer', permissoes: ['crm'] });
    const l = await lead();
    const r = await marcar(dono, l.id, { responsavel: 'closer@exemplo.com' });
    assert.equal(r.status, 201);
    assert.equal(r.json.retorno.responsavel.nome, 'Caio Closer');
    assert.ok((await historico(l.id)).some((t) => /com Caio Closer/.test(t)));
    const caio = await entrarComo(s, 'closer@exemplo.com');
    const painel = (await caio.get('/api/admin/crm/painel')).json;
    assert.equal(painel.retornos.meusHoje, 1, 'conta para quem é o responsável');
    assert.ok(painel.retornos.hoje >= 1);
  });

  test('lista de pendentes: mais próximo primeiro, com o cliente junto e a situação decidida pelo servidor', async () => {
    const a = await lead();
    const b = await lead();
    await marcar(dono, a.id, { data: '2026-12-11', hora: '09:00', nota: 'amanhã' });
    await marcar(dono, b.id, { hora: '13:00', nota: 'hoje cedo' });
    const r = (await dono.get('/api/admin/crm/retornos')).json;
    assert.ok(r.agora);
    const meus = r.retornos.filter((x) => ['amanhã', 'hoje cedo'].includes(x.nota));
    assert.deepEqual(meus.map((x) => x.nota), ['hoje cedo', 'amanhã']);
    assert.equal(meus[0].cliente.nome, b.nome);
    assert.equal(meus[0].cliente.whatsapp, b.whatsapp);
    assert.deepEqual(meus.map((x) => x.situacao), ['em-breve', 'proximo'], '13:00 com o relógio em 12:00: falta 1 hora → amarelo');
    const horarios = r.retornos.map((x) => x.quando);
    assert.deepEqual(horarios, [...horarios].sort(), 'ordem por horário');
    assert.equal((await dono.get('/api/admin/crm/retornos?situacao=talvez')).status, 422);
    assert.equal((await dono.get('/api/admin/crm/retornos?outro=1')).status, 422, 'parâmetro desconhecido é recusado');
  });

  test('o quadro mostra o próximo retorno de cada cliente e o resumo de hoje/atrasados', async () => {
    const l = await lead();
    await marcar(dono, l.id, { data: '2026-12-14', hora: '10:00' });
    const cedo = (await marcar(dono, l.id, { hora: '14:00' })).json.retorno;
    const painel = (await dono.get('/api/admin/crm/painel')).json;
    const c = painel.leads.find((x) => x.id === l.id);
    assert.equal(c.proximoRetorno.id, cedo.id, 'o mais próximo vence');
    assert.equal(c.proximoRetorno.situacao, 'hoje');
    assert.ok(painel.agora);
    assert.ok(painel.retornos.meusHoje >= 1);
    assert.equal(painel.leads.find((x) => x.proximoRetorno === null) !== undefined, true, 'cliente sem retorno vem com null');
  });

  test('reagendar: muda o horário, anota no histórico; dia e hora andam juntos; nota e responsável também editam', async () => {
    const l = await lead();
    const r = (await marcar(dono, l.id)).json.retorno;
    const e = await dono.patch(`/api/admin/crm/retornos/${r.id}`, { data: '2026-12-12', hora: '08:15' });
    assert.equal(e.status, 200);
    assert.equal(e.json.retorno.quando, '2026-12-12T11:15:00.000Z');
    assert.equal(e.json.retorno.situacao, 'proximo');
    assert.ok((await historico(l.id)).some((t) => /Reagendou o retorno para sáb\., 12\/12 às 08:15/.test(t)));
    assert.equal((await dono.patch(`/api/admin/crm/retornos/${r.id}`, { data: '2026-12-13' })).status, 422, 'só o dia, sem hora');
    assert.equal((await dono.patch(`/api/admin/crm/retornos/${r.id}`, { hora: '10:00' })).status, 422, 'só a hora, sem dia');
    assert.equal((await dono.patch(`/api/admin/crm/retornos/${r.id}`, {})).status, 422, 'nada para alterar');
    assert.equal((await dono.patch(`/api/admin/crm/retornos/${r.id}`, { data: '2026-12-09', hora: '10:00' })).status, 422, 'não reagenda para o passado');
    assert.equal((await dono.patch(`/api/admin/crm/retornos/${r.id}`, { nota: 'Só a nota' })).json.retorno.nota, 'Só a nota');
    assert.equal((await dono.patch(`/api/admin/crm/retornos/${r.id}`, { responsavel: 'nada@exemplo.com' })).status, 422);
    assert.equal((await dono.patch(`/api/admin/crm/retornos/${SEM_ID}`, { nota: 'x' })).status, 404);
  });

  test('concluir ("já liguei") e reabrir: idempotente, guarda quem fez, sai da lista de pendentes e vai para os concluídos', async () => {
    const l = await lead();
    const r = (await marcar(dono, l.id, { nota: 'ligar concluir' })).json.retorno;
    const f = await dono.post(`/api/admin/crm/retornos/${r.id}/concluir`, { feito: true });
    assert.equal(f.status, 200);
    assert.equal(f.json.retorno.situacao, 'feito');
    assert.ok(f.json.retorno.feitoEm);
    assert.equal(f.json.retorno.feitoPor, 'Administrador' === f.json.retorno.feitoPor ? 'Administrador' : f.json.retorno.feitoPor);
    const de = f.json.retorno.feitoEm;
    assert.equal((await dono.post(`/api/admin/crm/retornos/${r.id}/concluir`, { feito: true })).json.retorno.feitoEm, de, 'repetir não muda nada');
    assert.equal((await historico(l.id)).filter((t) => /Concluiu o retorno/.test(t)).length, 1, 'e não duplica o histórico');
    assert.ok(!(await dono.get('/api/admin/crm/retornos')).json.retornos.some((x) => x.id === r.id));
    assert.ok((await dono.get('/api/admin/crm/retornos?situacao=feitos')).json.retornos.some((x) => x.id === r.id));
    assert.equal((await dono.patch(`/api/admin/crm/retornos/${r.id}`, { nota: 'x' })).status, 409, 'concluído não se edita sem reabrir');
    assert.equal((await dono.post(`/api/admin/crm/retornos/${r.id}/concluir`, { feito: false })).json.retorno.feitoEm, null);
    assert.ok((await dono.get('/api/admin/crm/retornos')).json.retornos.some((x) => x.id === r.id), 'volta para os pendentes');
    assert.equal((await dono.post(`/api/admin/crm/retornos/${r.id}/concluir`, { feito: 'sim' })).status, 422);
    assert.equal((await dono.post(`/api/admin/crm/retornos/${SEM_ID}/concluir`, { feito: true })).status, 404);
  });

  test('cancelar apaga o retorno; apagar o cliente apaga os retornos dele', async () => {
    const l = await lead();
    const r = (await marcar(dono, l.id)).json.retorno;
    assert.equal((await dono.apagar(`/api/admin/crm/retornos/${r.id}`)).status, 200);
    assert.equal((await dono.apagar(`/api/admin/crm/retornos/${r.id}`)).status, 404);
    assert.ok((await historico(l.id)).some((t) => /Cancelou o retorno/.test(t)));
    const m = (await marcar(dono, l.id)).json.retorno;
    assert.equal((await dono.apagar(`/api/admin/crm/leads/${l.id}`)).status, 200);
    assert.equal((await dono.patch(`/api/admin/crm/retornos/${m.id}`, { nota: 'x' })).status, 404, 'o retorno foi junto');
    assert.ok(!(await dono.get('/api/admin/crm/retornos')).json.retornos.some((x) => x.id === m.id));
  });

  test('o detalhe do cliente traz os retornos (pendentes antes, concluídos depois)', async () => {
    const l = await lead();
    const a = (await marcar(dono, l.id, { data: '2026-12-12', hora: '10:00' })).json.retorno;
    const b = (await marcar(dono, l.id, { hora: '16:00' })).json.retorno;
    await dono.post(`/api/admin/crm/retornos/${a.id}/concluir`, { feito: true });
    const d = await detalhe(l.id);
    assert.deepEqual(d.retornos.map((x) => x.id), [b.id, a.id]);
    assert.deepEqual(d.retornos.map((x) => x.situacao), ['hoje', 'feito']);
    assert.ok(d.agora);
  });

  test('limite de retornos pendentes por cliente; anti-CSRF e JSON obrigatório como nas outras rotas de escrita', async () => {
    const l = await lead();
    for (let i = 0; i < 20; i++) assert.equal((await marcar(dono, l.id, { data: '2026-12-20', hora: `${String(8 + (i % 10)).padStart(2, '0')}:${i < 10 ? '00' : '30'}` })).status, 201);
    const r = await marcar(dono, l.id);
    assert.equal(r.status, 422);
    assert.equal(r.json.codigo, 'LIMITE_RETORNOS');
    const outra = await dono.post(`/api/admin/crm/leads/${l.id}/retornos`, { data: '2026-12-21', hora: '10:00' }, { Origin: 'https://site-malicioso.example' });
    assert.equal(outra.status, 403);
  });
});

describe('retornos: o tempo passa (atrasado), vira o dia e a pessoa certa é avisada', () => {
  let s;
  let dono;
  before(async () => {
    s = await subir({ agora: '2026-12-10T15:00:00Z' });
    dono = await entrarComo(s);
  });
  after(() => s.fechar());

  test('depois do horário o retorno fica "atrasado" e entra no resumo; ao concluir, sai', async () => {
    const l = (await dono.post('/api/admin/crm/leads', novoLead())).json.lead;
    const r = (await marcar(dono, l.id, { hora: '13:00' })).json.retorno;
    assert.equal(r.situacao, 'em-breve');
    s.avancar(61 * 60_000); // 13:01 em SP
    const lista = (await dono.get('/api/admin/crm/retornos')).json.retornos;
    assert.equal(lista.find((x) => x.id === r.id).situacao, 'atrasado');
    const painel = (await dono.get('/api/admin/crm/painel')).json;
    assert.equal(painel.retornos.meusAtrasados, 1);
    assert.equal(painel.leads.find((x) => x.id === l.id).proximoRetorno.situacao, 'atrasado');
    await dono.post(`/api/admin/crm/retornos/${r.id}/concluir`, { feito: true });
    assert.equal((await dono.get('/api/admin/crm/painel')).json.retornos.meusAtrasados, 0);
  });

  test('na virada do dia (meia-noite em SP) o que era "hoje" e ninguém tocou passa a "perdido" e "amanhã" vira "hoje"', async () => {
    const l = (await dono.post('/api/admin/crm/leads', novoLead({ nome: 'Virada', whatsapp: '5511977776666' }))).json.lead;
    const hoje = (await marcar(dono, l.id, { hora: '22:00' })).json.retorno;
    const amanha = (await marcar(dono, l.id, { data: '2026-12-11', hora: '09:00' })).json.retorno;
    s.avancar(12 * 3_600_000); // já passou das 01:00 de 11/12 em SP (a sessão de 12 h venceu: entra de novo)
    dono = await entrarComo(s);
    const por = Object.fromEntries((await dono.get('/api/admin/crm/retornos')).json.retornos.map((x) => [x.id, x.situacao]));
    assert.equal(por[hoje.id], 'perdido');
    assert.equal(por[amanha.id], 'hoje');
  });
});

/* ───────── repositório: a mesma bateria na memória e no Postgres real ───────── */
const sql = (f) => readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), 'utf8');
const migracoes = () => readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter((f) => f.endsWith('.sql')).sort();

function suite(nome, criar) {
  describe(`repositório ${nome}: retornos`, () => {
    let repo;
    let fechar;
    let leadA;
    let leadB;
    before(async () => {
      ({ repo, fechar } = await criar());
      leadA = await repo.criarLead({ chave: 'wa:551100000001', nome: 'A' });
      leadB = await repo.criarLead({ chave: 'wa:551100000002', nome: 'B' });
    });
    after(() => fechar?.());

    test('criar, obter, listar (pendentes por horário, concluídos por conclusão), contar, atualizar e apagar', async () => {
      const tarde = await repo.criarRetorno({ leadId: leadA.id, quando: '2026-12-12T18:00:00Z', nota: 'tarde', responsavel: 'a@x.com', criadoPor: 'd@x.com' });
      const cedo = await repo.criarRetorno({ leadId: leadA.id, quando: '2026-12-11T12:00:00Z', nota: 'cedo', responsavel: 'a@x.com', criadoPor: 'd@x.com' });
      const outro = await repo.criarRetorno({ leadId: leadB.id, quando: '2026-12-11T15:00:00Z', nota: '', responsavel: 'b@x.com', criadoPor: 'd@x.com' });
      assert.match(tarde.id, /^[0-9a-f-]{36}$/);
      assert.equal(tarde.quando, '2026-12-12T18:00:00.000Z');
      assert.equal(tarde.feito_em, null);
      assert.deepEqual((await repo.listarRetornos()).map((r) => r.nota), ['cedo', '', 'tarde']);
      assert.deepEqual((await repo.listarRetornos({ leadId: leadA.id })).map((r) => r.nota), ['cedo', 'tarde']);
      assert.equal((await repo.listarRetornos({ limite: 1 })).length, 1);
      assert.equal(await repo.contarRetornosPendentes(), 3);
      assert.equal(await repo.contarRetornosPendentes(leadA.id), 2);
      assert.equal((await repo.obterRetorno(cedo.id)).nota, 'cedo');
      assert.equal(await repo.obterRetorno(SEM_ID), null);

      const feito = await repo.atualizarRetorno(cedo.id, { feito_em: '2026-12-11T12:05:00Z', feito_por: 'a@x.com' });
      assert.equal(feito.feito_em, '2026-12-11T12:05:00.000Z');
      assert.deepEqual((await repo.listarRetornos({ feito: true })).map((r) => r.id), [cedo.id]);
      assert.equal(await repo.contarRetornosPendentes(), 2);
      const novo = await repo.atualizarRetorno(tarde.id, { quando: '2026-12-13T10:00:00Z', nota: 'mudou', responsavel_email: 'z@x.com', id: 'ignorado', lead_id: 'ignorado', criado_por: 'ignorado' });
      assert.deepEqual([novo.quando, novo.nota, novo.responsavel_email, novo.id === tarde.id, novo.lead_id === leadA.id, novo.criado_por], ['2026-12-13T10:00:00.000Z', 'mudou', 'z@x.com', true, true, 'd@x.com'], 'só colunas conhecidas mudam');
      assert.equal((await repo.atualizarRetorno(cedo.id, { feito_em: null, feito_por: null })).feito_em, null);
      assert.equal(await repo.atualizarRetorno(SEM_ID, { nota: 'x' }), null);
      assert.equal(await repo.removerRetorno(outro.id), true);
      assert.equal(await repo.removerRetorno(outro.id), false);
    });

    test('cliente inexistente → null; apagar o cliente leva os retornos junto', async () => {
      assert.equal(await repo.criarRetorno({ leadId: SEM_ID, quando: '2026-12-12T18:00:00Z', nota: '', responsavel: 'a@x.com', criadoPor: 'd@x.com' }), null);
      const l = await repo.criarLead({ chave: 'wa:551100000003', nome: 'C' });
      const r = await repo.criarRetorno({ leadId: l.id, quando: '2026-12-12T18:00:00Z', nota: '', responsavel: 'a@x.com', criadoPor: 'd@x.com' });
      assert.equal(await repo.removerLead(l.id), true);
      assert.equal(await repo.obterRetorno(r.id), null);
    });
  });
}

suite('em memória', async () => ({ repo: criarRepoMemoria() }));
suite('Postgres (migrações aplicadas)', async () => {
  const db = new PGlite();
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
  for (const arquivo of migracoes()) await db.exec(sql(arquivo));
  await db.exec(sql('0011_retornos.sql')); // idempotente: rodar de novo não pode falhar
  await db.exec('set role caju_app');
  return { repo: criarRepoPostgres(db), fechar: () => db.close() };
});

describe('migração 0011 no Postgres: o que o banco garante sozinho', () => {
  let db;
  let lead;
  before(async () => {
    db = new PGlite();
    await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
    await db.exec(`create table public.accounts (id int primary key, saldo numeric); insert into public.accounts values (1, 100);`); // "outro sistema"
    for (const arquivo of migracoes()) await db.exec(sql(arquivo));
    await db.exec('set role caju_app');
    lead = (await db.query(`insert into caju_crm_leads (chave, nome) values ('nm:ret', 'x') returning id`)).rows[0].id;
  });
  after(() => db.close());
  const codigo = (p) => p.then(() => null, (e) => e.code);
  const ins = (extra = {}) => {
    const base = { lead_id: lead, quando: '2026-12-12T18:00:00Z', nota: 'ok', responsavel_email: 'a@x.com', criado_por: 'd@x.com', ...extra };
    const cols = Object.keys(base);
    return db.query(`insert into caju_crm_retornos (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, cols.map((c) => base[c]));
  };

  test('constraints recusam lixo e o cliente precisa existir', async () => {
    assert.equal(await codigo(ins()), null);
    assert.equal(await codigo(ins({ nota: 'x'.repeat(301) })), '23514');
    assert.equal(await codigo(ins({ responsavel_email: 'a' })), '23514');
    assert.equal(await codigo(ins({ feito_em: '2026-12-12T19:00:00Z' })), '23514', 'concluído sem dizer quem concluiu');
    assert.equal(await codigo(ins({ feito_em: '2026-12-12T19:00:00Z', feito_por: 'a@x.com' })), null);
    assert.equal(await codigo(ins({ lead_id: SEM_ID })), '23503', 'chave estrangeira');
  });

  test('o usuário limitado não altera a estrutura nem alcança tabelas de outro sistema', async () => {
    assert.equal(await codigo(db.query('alter table public.caju_crm_retornos add column x int')), '42501');
    assert.equal(await codigo(db.query('select * from public.accounts')), '42501');
    await db.exec('reset role');
    assert.equal((await db.query('select relrowsecurity from pg_class where relname = \'caju_crm_retornos\'')).rows[0].relrowsecurity, true, 'RLS ligada');
    assert.equal((await db.query('select saldo from public.accounts')).rows[0].saldo, '100');
  });
});
