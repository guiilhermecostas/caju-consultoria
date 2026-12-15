// Remarcar pela equipe (aba Reuniões): troca dia e horário de uma reunião confirmada que ainda não começou.
// Relógio: quinta 10/12/2026, 12:00 em São Paulo. Cobre a regra, as rotas HTTP, o e-mail, os lembretes e o histórico do cliente no CRM.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { emailDoWhatsapp } from '../shared/crm.js';
import { cliente, entrarComo, reserva, subir } from './ajuda.js';

describe('remarcar pela equipe (painel)', () => {
  let s;
  let dono;
  before(async () => {
    s = await subir();
    dono = await entrarComo(s);
  });
  after(() => s.fechar());

  // As reuniões entram pelo encaixe (o site só marca de amanhã a 7 dias; o encaixe vai até 1 ano e é o que permite testar os limites).
  const reservar = async ({ data, hora, email, nome = 'Lúcia Ferreira', whatsapp = '(11) 98888-7777' }) => {
    const r = await dono.post('/api/admin/encaixes', { nome, email, whatsapp, data, hora });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return r.json.agendamento;
  };
  const rota = (ag, fim) => `/api/admin/agendamentos/${ag.id}/remarcar${fim ?? ''}`;
  const horarios = (ag, data) => dono.get(rota(ag, `/horarios?data=${data}`));
  const atual = async (ag) => (await dono.get('/api/admin/agendamentos?filtro=proximos')).json.agendamentos.find((a) => a.id === ag.id);

  test('o quadro de horários mostra o horário atual dela, não conta ela como ocupada e marca o que é de outra reunião', async () => {
    const ag = await reservar({ data: '2026-12-11', hora: '14:30', email: 'quadro@exemplo.com' });
    await reservar({ data: '2026-12-11', hora: '15:00', email: 'vizinha@exemplo.com', nome: 'Vizinha Silva', whatsapp: '(11) 97777-6666' });
    const r = await horarios(ag, '2026-12-11');
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.horarios.length, 48);
    const por = Object.fromEntries(r.json.horarios.map((h) => [h.hora, h.estado]));
    assert.equal(por['14:30'], 'atual');
    assert.equal(por['15:00'], 'ocupado');
    assert.equal(por['14:00'], 'livre', '14:00–14:30 só encosta nas 15:00 e na dela (que sai do lugar)');
    assert.equal(por['15:30'], 'livre', 'começa quando a das 15:00 termina');
  });

  test('remarca para qualquer minuto: mesmo link, e-mail só para o cliente, lembretes recomeçam, lista mostra o horário novo', async () => {
    const ag = await reservar({ data: '2026-12-11', hora: '10:00', email: 'troca@exemplo.com', nome: 'Troca Horario', whatsapp: '(11) 96666-1111' });
    s.relogio.t = new Date('2026-12-11T10:10:00Z'); // 07:10 em SP = 2 h 50 min antes das 10:00 → sai o lembrete de 3 h
    assert.ok((await s.servicos.lembretes.tique()) >= 1);
    assert.ok((await s.repo.listarLembretes([ag.id])).length >= 1);
    s.relogio.t = new Date('2026-12-10T15:00:00Z');

    const antes = s.mailer.enviados.length;
    const r = await dono.post(rota(ag), { data: '2026-12-14', hora: '09:15' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.agendamento.inicio, '2026-12-14T12:15:00.000Z', '09:15 em São Paulo');
    assert.equal(r.json.emailEnviado, true);
    assert.equal(r.json.semEmail, false);
    assert.equal(r.json.link, `${s.config.siteUrl}/reuniao/${ag.sala}`, 'o mesmo link da sala');

    const novos = s.mailer.enviados.slice(antes);
    assert.equal(novos.length, 1, 'só o cliente: quem remarcou foi a própria equipe');
    assert.equal(novos[0].para, 'troca@exemplo.com');
    assert.match(novos[0].assunto, /remarcad/i);
    assert.ok(novos[0].texto.includes(ag.sala));
    assert.equal((await s.repo.listarLembretes([ag.id])).length, 0, 'lembretes do horário antigo apagados');
    assert.equal((await atual(ag)).inicio, '2026-12-14T12:15:00.000Z');
  });

  test('pode mudar só alguns minutos dentro do próprio horário (ela mesma não "bate" nela)', async () => {
    const ag = await reservar({ data: '2026-12-15', hora: '11:00', email: 'minutos@exemplo.com', nome: 'Poucos Minutos', whatsapp: '(11) 95555-2222' });
    const r = await dono.post(rota(ag), { data: '2026-12-15', hora: '11:10' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal((await atual(ag)).inicio, '2026-12-15T14:10:00.000Z');
  });

  test('anota no histórico do cliente do CRM (achado pelo WhatsApp) e não mexe em outro cliente', async () => {
    const lead = (await dono.post('/api/admin/crm/leads', { nome: 'Padaria Boa', whatsapp: '5511944440001' })).json.lead;
    const outro = (await dono.post('/api/admin/crm/leads', { nome: 'Outra Loja', whatsapp: '5511944440002' })).json.lead;
    const ag = await reservar({ data: '2026-12-16', hora: '10:00', email: 'crm@exemplo.com', nome: 'Dona Padaria', whatsapp: '(11) 94444-0001' });
    assert.equal((await dono.post(rota(ag), { data: '2026-12-17', hora: '16:00' })).status, 200);
    const historico = async (l) => (await dono.get(`/api/admin/crm/leads/${l.id}`)).json.lead.historico;
    assert.ok((await historico(lead)).some((h) => /Reunião remarcada de .* para 17\/12.*16:00/.test(h.texto)), 'anotado');
    assert.ok(!(await historico(outro)).some((h) => /remarcada/.test(h.texto)));
  });

  test('recusas: mesmo horário, passado, longe demais, minuto inválido, sobreposição, campo extra; nada muda', async () => {
    const ag = await reservar({ data: '2026-12-18', hora: '11:00', email: 'recusas@exemplo.com', nome: 'Caso Recusas', whatsapp: '(11) 93333-4444' });
    const ocupa = await reservar({ data: '2026-12-19', hora: '09:00', email: 'ocupa@exemplo.com', nome: 'Ocupa Vaga', whatsapp: '(11) 92222-3333' });
    const recusa = async (corpo, status, codigo) => {
      const r = await dono.post(rota(ag), corpo);
      assert.equal(r.status, status, `${JSON.stringify(corpo)} → ${JSON.stringify(r.json)}`);
      if (codigo) assert.equal(r.json.codigo, codigo, JSON.stringify(corpo));
    };
    await recusa({ data: '2026-12-18', hora: '11:00' }, 422, 'MESMO_HORARIO');
    await recusa({ data: '2026-12-10', hora: '11:59' }, 422, 'HORARIO_PASSOU'); // hoje, antes das 12:00
    await recusa({ data: '2026-12-09', hora: '15:00' }, 422, 'DADOS_INVALIDOS');
    await recusa({ data: '2027-12-12', hora: '15:00' }, 422, 'DADOS_INVALIDOS'); // além de 365 dias
    await recusa({ data: '2026-12-20', hora: '25:00' }, 422, 'DADOS_INVALIDOS');
    await recusa({ data: '2026-12-20', hora: '10:75' }, 422, 'DADOS_INVALIDOS');
    await recusa({ data: '2026-02-31', hora: '10:00' }, 422, 'DADOS_INVALIDOS');
    await recusa({ data: '2026-12-19', hora: '09:15' }, 409, 'HORARIO_INDISPONIVEL'); // encosta na reunião das 09:00
    await recusa({ data: '2026-12-19', hora: '08:45' }, 409, 'HORARIO_INDISPONIVEL'); // termina às 09:15, depois do começo das 09:00
    await recusa({ data: '2026-12-20', hora: '10:00', nome: 'invasor' }, 422);
    await recusa({ data: '2026-12-20' }, 422);
    assert.equal((await atual(ag)).inicio, '2026-12-18T14:00:00.000Z', 'nenhuma recusa mexeu na reunião');
    // encostar sem sobrepor vale (09:30 começa quando a das 09:00 termina)
    assert.equal((await dono.post(rota(ag), { data: '2026-12-19', hora: '09:30' })).status, 200);
    assert.equal((await atual(ocupa)).inicio, '2026-12-19T12:00:00.000Z', 'a outra continua onde estava');
  });

  test('reunião cancelada, que já começou, que não existe e id inválido', async () => {
    const cancelada = await reservar({ data: '2026-12-21', hora: '10:00', email: 'cancelada@exemplo.com', nome: 'Foi Cancelada', whatsapp: '(11) 91111-2222' });
    await dono.post(`/api/admin/agendamentos/${cancelada.id}/cancelar`, {});
    let r = await dono.post(rota(cancelada), { data: '2026-12-22', hora: '10:00' });
    assert.equal(r.status, 409);
    assert.equal(r.json.codigo, 'REUNIAO_CANCELADA');
    assert.equal((await horarios(cancelada, '2026-12-22')).status, 409);

    // já começou: instância própria, porque o relógio anda e a sessão de 12 h do dono venceria para os outros testes
    const p = await subir();
    try {
      const d = await entrarComo(p);
      const passada = (await d.post('/api/admin/encaixes', { nome: 'Ja Comecou', email: 'passada@exemplo.com', whatsapp: '(11) 90000-1111', data: '2026-12-11', hora: '09:00' })).json.agendamento;
      p.avancar(10 * 3_600_000); // 12:00 → 22:00 de quinta; a reunião é sexta 09:00
      p.avancar(24 * 3_600_000); // sexta 22:00: já passou
      const d2 = await entrarComo(p);
      r = await d2.post(`/api/admin/agendamentos/${passada.id}/remarcar`, { data: '2026-12-25', hora: '10:00' });
      assert.equal(r.status, 409);
      assert.equal(r.json.codigo, 'REUNIAO_JA_COMECOU');
    } finally {
      await p.fechar();
    }

    r = await dono.post('/api/admin/agendamentos/00000000-0000-4000-8000-000000000000/remarcar', { data: '2026-12-22', hora: '10:00' });
    assert.equal(r.status, 404);
    assert.equal((await dono.post('/api/admin/agendamentos/nao-e-id/remarcar', { data: '2026-12-22', hora: '10:00' })).status, 422);
  });

  test('cliente sem e-mail de verdade (combinado pelo WhatsApp): remarca e a resposta avisa que o aviso precisa ser à mão', async () => {
    const e = await dono.post('/api/admin/encaixes', { nome: 'Sem Email Real', email: emailDoWhatsapp('5511977776666'), whatsapp: '(11) 97777-6666', data: '2026-12-22', hora: '10:00' });
    assert.equal(e.status, 201, JSON.stringify(e.json));
    const ag = e.json.agendamento;
    const antes = s.mailer.enviados.length;
    const r = await dono.post(rota(ag), { data: '2026-12-23', hora: '10:00' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.semEmail, true);
    assert.equal(r.json.emailEnviado, false);
    assert.equal(s.mailer.enviados.length, antes, 'nenhum e-mail para endereço falso');
  });

  test('falha do e-mail nunca desfaz a remarcação', async () => {
    const f = await subir({ mailerExtra: (m) => ({ ...m, enviar: async (msg) => { if (/remarcad/i.test(msg.assunto)) throw new Error('Resend fora do ar'); return m.enviar(msg); } }) });
    try {
      const d = await entrarComo(f);
      const c = await cliente(f.url).post('/api/agendamentos', reserva({ data: '2026-12-11', hora: '10:00', email: 'falha@exemplo.com' }));
      assert.equal(c.status, 201);
      const ag = (await d.get('/api/admin/agendamentos?filtro=proximos')).json.agendamentos[0];
      const r = await d.post(`/api/admin/agendamentos/${ag.id}/remarcar`, { data: '2026-12-12', hora: '10:00' });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.equal(r.json.emailEnviado, false);
      assert.equal(r.json.semEmail, false);
      assert.equal((await d.get('/api/admin/agendamentos?filtro=proximos')).json.agendamentos[0].inicio, '2026-12-12T13:00:00.000Z');
    } finally {
      await f.fechar();
    }
  });

  test('acesso: sem login 401; quem não tem a área Reuniões 403; quem tem consegue', async () => {
    const ag = await reservar({ data: '2026-12-24', hora: '10:00', email: 'acesso@exemplo.com', nome: 'Teste Acesso', whatsapp: '(11) 98888-0000' });
    const anonimo = cliente(s.url);
    assert.equal((await anonimo.post(rota(ag), { data: '2026-12-26', hora: '10:00' })).status, 401);
    assert.equal((await anonimo.get(rota(ag, '/horarios?data=2026-12-26'))).status, 401);
    await dono.post('/api/admin/equipe', { email: 'so-crm2@exemplo.com', nome: 'Caio CRM', papel: 'membro', funcao: 'closer', permissoes: ['crm'] });
    const caio = await entrarComo(s, 'so-crm2@exemplo.com');
    assert.equal((await caio.post(rota(ag), { data: '2026-12-26', hora: '10:00' })).status, 403);
    assert.equal((await caio.get(rota(ag, '/horarios?data=2026-12-26'))).status, 403);
    await dono.post('/api/admin/equipe', { email: 'reunioes2@exemplo.com', nome: 'Rita Reuniões', papel: 'membro', funcao: 'atendente', permissoes: ['reunioes'] });
    const rita = await entrarComo(s, 'reunioes2@exemplo.com');
    assert.equal((await rita.post(rota(ag), { data: '2026-12-26', hora: '10:00' })).status, 200);
  });
});
