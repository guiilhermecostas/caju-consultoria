// Reunião marcada pelo cartão do cliente do CRM. HTTP real, sessão real, relógio controlado (quinta 10/12/2026, 12:00 em São Paulo).
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { cliente, entrarComo, subir } from './ajuda.js';

const ID_FALSO = '00000000-0000-4000-8000-000000000000';
const pedido = (extra = {}) => ({ email: 'dono@barbearia.com', data: '2026-12-10', hora: '15:00', ...extra });

describe('reunião pelo cartão do cliente (CRM)', () => {
  let s;
  let dono;
  let lead;
  before(async () => {
    s = await subir();
    dono = await entrarComo(s);
    lead = (await dono.post('/api/admin/crm/leads', { nome: 'Barbearia do Zé', whatsapp: '5511988887777', categoria: 'Barbearia' })).json.lead;
  });
  after(() => s.fechar());

  const rota = (id = lead.id) => `/api/admin/crm/leads/${id}/reuniao`;
  const detalhe = async (id = lead.id) => (await dono.get(`/api/admin/crm/leads/${id}`)).json.lead;

  test('sem sessão: 401; sem a área CRM: 403 (mesmo tendo Reuniões); cliente inexistente: 404', async () => {
    assert.equal((await cliente(s.url).post(rota(), pedido())).status, 401);
    assert.equal((await cliente(s.url).get('/api/admin/crm/reuniao/horarios?data=2026-12-10')).status, 401);
    await dono.post('/api/admin/equipe', { email: 'so-reunioes@exemplo.com', nome: 'Rita Reuniões', papel: 'membro', funcao: 'atendente', permissoes: ['reunioes'] });
    const rita = await entrarComo(s, 'so-reunioes@exemplo.com');
    assert.equal((await rita.post(rota(), pedido())).status, 403);
    assert.equal((await rita.get('/api/admin/crm/reuniao/horarios?data=2026-12-10')).status, 403);
    assert.equal((await dono.post(rota(ID_FALSO), pedido())).status, 404);
    assert.equal((await dono.post(rota('nao-e-uuid'), pedido())).status, 422);
  });

  test('quem só tem o CRM (sem Reuniões) consegue ver os horários e marcar', async () => {
    await dono.post('/api/admin/equipe', { email: 'so-crm@exemplo.com', nome: 'Caio CRM', papel: 'membro', funcao: 'closer', permissoes: ['crm'] });
    const caio = await entrarComo(s, 'so-crm@exemplo.com');
    const h = await caio.get('/api/admin/crm/reuniao/horarios?data=2026-12-10');
    assert.equal(h.status, 200);
    assert.equal(h.json.horarios.length, 48);
    assert.equal((await caio.get('/api/admin/crm/reuniao/horarios?data=ontem')).status, 422);
    const meu = (await caio.post('/api/admin/crm/leads', { nome: 'Cliente do Caio', whatsapp: '5511999990001' })).json.lead;
    const r = await caio.post(rota(meu.id), pedido({ email: 'caio@cliente.com', hora: '13:00' }));
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal((await caio.get('/api/admin/agendamentos?filtro=proximos')).status, 403, 'e continua sem ver a lista da área Reuniões');
  });

  test('marca com os dados do cadastro: nome, empresa e WhatsApp do cliente; e-mail com o link; histórico; etapa vira "Reunião agendada"', async () => {
    s.mailer.enviados.length = 0;
    const r = await dono.post(rota(), pedido());
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.etapa, 'reuniao-agendada');
    assert.equal(r.json.emailEnviado, true);
    assert.match(r.json.link, /\/reuniao\/[\w-]{43}$/);
    assert.equal(new Date(r.json.inicio).toISOString(), '2026-12-10T18:00:00.000Z', '15:00 em São Paulo');

    const lista = (await dono.get('/api/admin/agendamentos?filtro=proximos')).json.agendamentos;
    const a = lista.find((x) => x.email === 'dono@barbearia.com');
    assert.equal(a.nome, 'Barbearia do Zé');
    assert.equal(a.empresa, 'Barbearia do Zé');
    assert.equal(a.whatsapp, '5511988887777');
    assert.equal(a.origem, 'encaixe');
    assert.equal(s.mailer.enviados.length, 1);
    assert.equal(s.mailer.enviados[0].para, 'dono@barbearia.com');
    assert.ok(s.mailer.enviados[0].texto.includes(r.json.link));

    const l = await detalhe();
    assert.equal(l.etapa, 'reuniao-agendada');
    assert.ok(l.historico.some((h) => /Marcou reunião para/.test(h.texto)), 'anotado no histórico');
    assert.ok(l.historico.some((h) => /Reunião agendada/.test(h.texto)), 'e a mudança de etapa também');
  });

  test('o horário fica ocupado para todo mundo: o mesmo horário e o vizinho que encosta dão 409', async () => {
    const outro = (await dono.post('/api/admin/crm/leads', { nome: 'Pet Shop Rex', whatsapp: '5511955554444' })).json.lead;
    const igual = await dono.post(rota(outro.id), pedido({ email: 'rex@pet.com' }));
    assert.equal(igual.status, 409);
    assert.equal(igual.json.codigo, 'HORARIO_INDISPONIVEL');
    assert.equal((await dono.post(rota(outro.id), pedido({ email: 'rex@pet.com', hora: '15:15' }))).status, 409, 'cada reunião dura 30 min');
    assert.equal((await detalhe(outro.id)).etapa, 'primeiro-contato', 'reunião que não saiu não mexe no cliente');
    assert.ok(!(await detalhe(outro.id)).historico.some((h) => /Marcou reunião/.test(h.texto)));
    const q = (await dono.get('/api/admin/crm/reuniao/horarios?data=2026-12-10')).json;
    assert.equal(q.horarios.find((h) => h.hora === '15:00').estado, 'ocupado');
    assert.ok(q.reunioes.includes('15:00'));
  });

  test('os campos preenchidos na tela valem mais que o cadastro; observação vai como "Combinado"', async () => {
    const l = (await dono.post('/api/admin/crm/leads', { nome: 'Studio Bela', whatsapp: '5511944443333' })).json.lead;
    s.mailer.enviados.length = 0;
    const r = await dono.post(rota(l.id), pedido({ email: 'bela@studio.com', hora: '16:00', nome: 'Isabela Souza', empresa: 'Bela Studio', whatsapp: '(11) 97777-6666', observacao: 'Mostrar o site novo' }));
    assert.equal(r.status, 201);
    const a = (await dono.get('/api/admin/agendamentos?filtro=proximos')).json.agendamentos.find((x) => x.email === 'bela@studio.com');
    assert.equal(a.nome, 'Isabela Souza');
    assert.equal(a.empresa, 'Bela Studio');
    assert.equal(a.whatsapp, '5511977776666');
    assert.ok(s.mailer.enviados[0].texto.includes('Mostrar o site novo'));
  });

  test('cliente que já estava em "Vendido" ou "Reunião agendada" não muda de etapa; "Recuperação" avança', async () => {
    const vendido = (await dono.post('/api/admin/crm/leads', { nome: 'Loja Vendida', whatsapp: '5511933332222' })).json.lead;
    await dono.post(`/api/admin/crm/leads/${vendido.id}/mover`, { etapa: 'vendido' });
    const r = await dono.post(rota(vendido.id), pedido({ email: 'v@loja.com', hora: '17:00' }));
    assert.equal(r.status, 201);
    assert.equal(r.json.etapa, 'vendido');
    assert.equal((await detalhe(vendido.id)).etapa, 'vendido');

    const frio = (await dono.post('/api/admin/crm/leads', { nome: 'Loja Fria', whatsapp: '5511922221111' })).json.lead;
    await dono.post(`/api/admin/crm/leads/${frio.id}/mover`, { etapa: 'recuperacao' });
    const f = await dono.post(rota(frio.id), pedido({ email: 'f@loja.com', hora: '18:00' }));
    assert.equal(f.json.etapa, 'reuniao-agendada');
  });

  test('cliente sem telefone: pede o WhatsApp (422 no campo); com WhatsApp informado funciona; nada é criado antes', async () => {
    const sem = (await dono.post('/api/admin/crm/leads', { nome: 'Sem Telefone', instagram: 'semtelefone' })).json.lead;
    const r = await dono.post(rota(sem.id), pedido({ email: 's@t.com', hora: '19:00' }));
    assert.equal(r.status, 422);
    assert.ok(r.json.campos?.whatsapp, JSON.stringify(r.json));
    const h = (await dono.get('/api/admin/crm/reuniao/horarios?data=2026-12-10')).json.horarios.find((x) => x.hora === '19:00');
    assert.equal(h.estado, 'livre', 'a recusa não reserva o horário');
    const ok = await dono.post(rota(sem.id), pedido({ email: 's@t.com', hora: '19:00', whatsapp: '11 96666-5555' }));
    assert.equal(ok.status, 201);
  });

  test('entradas ruins: e-mail inválido, horário que já passou, dia fora do prazo, campo desconhecido, corpo vazio', async () => {
    const l = (await dono.post('/api/admin/crm/leads', { nome: 'Ruim Todo', whatsapp: '5511911110000' })).json.lead;
    assert.equal((await dono.post(rota(l.id), pedido({ email: 'sem-arroba' }))).status, 422);
    const passou = await dono.post(rota(l.id), pedido({ hora: '11:30', email: 'a@b.com' }));
    assert.equal(passou.status, 422);
    assert.equal(passou.json.codigo, 'HORARIO_PASSOU');
    assert.equal((await dono.post(rota(l.id), pedido({ data: '2028-01-01', email: 'a@b.com' }))).status, 422);
    assert.equal((await dono.post(rota(l.id), { ...pedido({ email: 'a@b.com', hora: '20:00' }), etapa: 'vendido' })).status, 422, 'campo desconhecido');
    assert.equal((await dono.post(rota(l.id), {})).status, 422);
    assert.equal((await dono.post(rota(l.id), pedido({ email: 'a@b.com', hora: '20:00', observacao: 'curta' }))).status, 422, 'observação com menos de 10 letras');
    assert.equal((await detalhe(l.id)).etapa, 'primeiro-contato');
  });

  test('texto do cadastro com HTML não vira marcação no e-mail', async () => {
    const l = (await dono.post('/api/admin/crm/leads', { nome: '<b>Negrito</b> & Cia', whatsapp: '5511900009999' })).json.lead;
    s.mailer.enviados.length = 0;
    const r = await dono.post(rota(l.id), pedido({ email: 'x@y.com', hora: '21:00' }));
    assert.equal(r.status, 201);
    assert.ok(!s.mailer.enviados[0].html.includes('<b>Negrito</b>'), 'escapado');
  });

  test('E-MAIL NO CADASTRO: o cartão guarda o e-mail, a reunião usa ele sem digitar de novo e a confirmação vai para esse endereço', async () => {
    const l = (await dono.post('/api/admin/crm/leads', { nome: 'Padaria Doce', whatsapp: '5511955554444', email: 'Contato@Padaria-Doce.com.br' })).json.lead;
    assert.equal(l.email, 'contato@padaria-doce.com.br', 'guardado em minúsculas');
    s.mailer.enviados.length = 0;
    const r = await dono.post(rota(l.id), { data: '2026-12-10', hora: '20:30' }); // sem e-mail no pedido
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.emailEnviado, true);
    assert.equal(s.mailer.enviados.at(-1).para, 'contato@padaria-doce.com.br');
    const a = (await dono.get('/api/admin/agendamentos?filtro=proximos')).json.agendamentos.find((x) => x.email === 'contato@padaria-doce.com.br');
    assert.ok(a, 'a reunião ficou com o e-mail do cadastro (os lembretes por e-mail dependem dele)');
  });

  test('o e-mail digitado na hora de marcar vale e fica guardado no cadastro; cliente sem nenhum e-mail recebe 422 no campo', async () => {
    const l = (await dono.post('/api/admin/crm/leads', { nome: 'Oficina Rápida', whatsapp: '5511966665555' })).json.lead;
    assert.equal(l.email, null);
    const sem = await dono.post(rota(l.id), { data: '2026-12-10', hora: '23:00' });
    assert.equal(sem.status, 422);
    assert.ok(sem.json.campos?.email, JSON.stringify(sem.json));
    const ok = await dono.post(rota(l.id), pedido({ email: 'Oficina@Rapida.com', hora: '23:00' }));
    assert.equal(ok.status, 201, JSON.stringify(ok.json));
    assert.equal((await detalhe(l.id)).email, 'oficina@rapida.com');
    const outra = await dono.post(rota(l.id), pedido({ email: 'outro@rapida.com', hora: '23:30' }));
    assert.equal(outra.status, 201);
    assert.equal((await detalhe(l.id)).email, 'oficina@rapida.com', 'um e-mail já cadastrado não é trocado em silêncio por quem só marcou uma reunião');
  });

  test('o endereço "sem e-mail" do robô do WhatsApp cede ao e-mail do cadastro (e nunca entra no cadastro)', async () => {
    const l = (await dono.post('/api/admin/crm/leads', { nome: 'Floricultura Rosa', whatsapp: '5511977776666', email: 'rosa@flores.com' })).json.lead;
    const r = await dono.post(rota(l.id), pedido({ email: '5511977776666@whatsapp.invalid', hora: '22:00' }));
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.ok((await dono.get('/api/admin/agendamentos?filtro=proximos')).json.agendamentos.some((x) => x.email === 'rosa@flores.com' && x.whatsapp === '5511977776666'));
    const sem = (await dono.post('/api/admin/crm/leads', { nome: 'Chaveiro Zé', whatsapp: '5511988880000' })).json.lead;
    const r2 = await dono.post(rota(sem.id), pedido({ email: '5511988880000@whatsapp.invalid', hora: '22:30' }));
    assert.equal(r2.status, 201, 'sem e-mail no cadastro o fluxo do WhatsApp continua funcionando (o mailer dispensa o endereço falso)');
    assert.equal((await detalhe(sem.id)).email, null, 'o endereço falso não vai para o cadastro');
  });

  test('editar o e-mail pelo cartão: troca, limpa (null) e recusa formato inválido e o endereço falso do WhatsApp', async () => {
    const l = (await dono.post('/api/admin/crm/leads', { nome: 'Mercado Bom Preço', whatsapp: '5511912345678' })).json.lead;
    const url = `/api/admin/crm/leads/${l.id}`;
    const a = await dono.patch(url, { email: ' Compras@BomPreco.com ' });
    assert.equal(a.status, 200, JSON.stringify(a.json));
    assert.equal(a.json.lead.email, 'compras@bompreco.com');
    for (const ruim of ['sem-arroba', 'a@b', 'x'.repeat(260) + '@a.com', '5511912345678@whatsapp.invalid', 'dois@a.com, tres@b.com']) {
      const r = await dono.patch(url, { email: ruim });
      assert.equal(r.status, 422, ruim.slice(0, 30));
      assert.ok(r.json.campos?.email, ruim.slice(0, 30));
    }
    assert.equal((await detalhe(l.id)).email, 'compras@bompreco.com', 'a recusa não apaga o que estava salvo');
    const limpo = await dono.patch(url, { email: null });
    assert.equal(limpo.status, 200);
    assert.equal(limpo.json.lead.email, null);
  });
});
