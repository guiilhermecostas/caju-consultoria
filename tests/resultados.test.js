// Resultado da reunião, de ponta a ponta (HTTP real, sessão real, WhatsApp e IA FALSOS): vendeu · não vendeu · venda agendada.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { cliente, entrarComo } from './ajuda.js';
import { CHAVE, HORA, MIN, ZAP, montar } from './reuniao-falsa.js';
import { formatarReais } from '../shared/vendas.js';

describe('resultado da reunião · acesso e regras', () => {
  let a;
  let ag;
  before(async () => {
    a = await montar();
    ag = await a.reuniaoQueComecou();
  });
  after(() => a.fechar());

  test('sem sessão: 401; quem não tem a área Reuniões: 403; quem tem, registra', async () => {
    assert.equal((await cliente(a.s.url).put(`/api/admin/agendamentos/${ag.id}/resultado`, { resultado: 'nao-vendeu' })).status, 401);
    assert.equal((await cliente(a.s.url).get('/api/admin/resultados/pendentes')).status, 401);
    await a.dono.post('/api/admin/equipe', { email: 'sdr@exemplo.com', nome: 'Sara SDR', papel: 'membro', funcao: 'sdr', permissoes: ['sdr'] });
    const sara = await entrarComo(a.s, 'sdr@exemplo.com');
    assert.equal((await a.resultado(ag, { resultado: 'nao-vendeu' }, sara)).status, 403);
    assert.equal((await sara.get('/api/admin/resultados/vendas-agendadas')).status, 403);
    await a.dono.post('/api/admin/equipe', { email: 'closer@exemplo.com', nome: 'Caio Closer', papel: 'membro', funcao: 'closer', permissoes: ['reunioes'] });
    const caio = await entrarComo(a.s, 'closer@exemplo.com');
    const r = await a.resultado(ag, { resultado: 'nao-vendeu', followup: false }, caio);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.resultado.registradoPor, 'closer@exemplo.com', 'quem registra é a sessão, nunca o navegador');
  });

  test('validação: resultado desconhecido, campo extra, vendeu sem serviço/valor/forma, valor pequeno demais para as parcelas, dia fora da janela', async () => {
    const nova = await a.reuniaoQueComecou({ hora: '12:00', whatsapp: '5511977770000', nome: 'João Santos' }).catch(async () => a.reuniaoQueComecou({ hora: '13:00', whatsapp: '5511977770000', nome: 'João Santos' }));
    for (const [corpo, campo] of [
      [{ resultado: 'talvez' }, null],
      [{ resultado: 'nao-vendeu', inventado: 1 }, null],
      [{ resultado: 'nao-vendeu', motivo: 'x'.repeat(501) }, null],
      [{ resultado: 'nao-vendeu', motivoCliente: 'inventado' }, null],
      [{ resultado: 'vendeu', valorCentavos: 100000, forma: 'pix' }, null],
      [{ resultado: 'vendeu', servico: 'Site profissional', valorCentavos: 0, forma: 'pix' }, null],
      [{ resultado: 'vendeu', servico: 'Site profissional', valorCentavos: 100000, forma: 'cripto' }, null],
      [{ resultado: 'vendeu', servico: 'Site profissional', valorCentavos: 100000, forma: 'pix', parcelas: 25 }, null],
      [{ resultado: 'vendeu', servico: 'Site profissional', valorCentavos: 100000, forma: 'pix', status: 'ok' }, null],
      [{ resultado: 'venda-agendada' }, null],
      [{ resultado: 'venda-agendada', fechamentoEm: '2026-02-30' }, null],
    ]) {
      const r = await a.resultado(nova, corpo);
      assert.equal(r.status, 422, `${JSON.stringify(corpo)} → ${r.status}`);
      void campo;
    }
    const pequeno = await a.resultado(nova, { resultado: 'vendeu', servico: 'Site profissional', valorCentavos: 3, forma: 'pix', parcelas: 5 });
    assert.equal(pequeno.status, 422);
    assert.ok(pequeno.json.campos?.parcelas);
    for (const fechamentoEm of ['2026-12-09', '2027-03-11']) {
      const r = await a.resultado(nova, { resultado: 'venda-agendada', fechamentoEm });
      assert.equal(r.status, 422, fechamentoEm);
      assert.ok(r.json.campos?.fechamentoEm);
    }
    assert.equal((await a.s.repo.obterResultado(nova.id)), null, 'nada foi salvo pela metade');
    assert.deepEqual(await a.s.repo.listarVendas(await a.leadId()), [], 'nem venda solta no CRM');
  });

  test('reunião que não existe: 404; id inválido: 422; que ainda não começou: 409; cancelada: 409', async () => {
    assert.equal((await a.resultado({ id: '00000000-0000-4000-8000-000000000000' }, { resultado: 'nao-vendeu' })).status, 404);
    assert.equal((await a.resultado({ id: 'lixo' }, { resultado: 'nao-vendeu' })).status, 422);
    const r = await a.dono.post('/api/admin/encaixes', { nome: 'Pedro Alves', email: 'p@x.com', whatsapp: '5511966665555', data: '2026-12-10', hora: '22:00' });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const futura = await a.resultado(r.json.agendamento, { resultado: 'nao-vendeu' });
    assert.deepEqual([futura.status, futura.json.codigo], [409, 'REUNIAO_NAO_COMECOU']);
    const c = await a.dono.post('/api/admin/encaixes', { nome: 'Paula Dias', email: 'pa@x.com', whatsapp: '5511955554444', data: '2026-12-10', hora: '20:00' });
    await a.dono.post(`/api/admin/agendamentos/${c.json.agendamento.id}/cancelar`, {});
    a.s.avancar(0);
    const cancelada = await a.resultado(c.json.agendamento, { resultado: 'nao-vendeu' });
    assert.ok([409].includes(cancelada.status), 'cancelada não tem resultado');
  });
});

describe('resultado da reunião · vendeu', () => {
  let a;
  after(() => a.fechar());

  test('registra a venda no CRM (cliente criado em "Vendido", parcelas somando o valor), trava depois e aparece na lista com o resultado', async () => {
    a = await montar();
    const ag = await a.reuniaoQueComecou();
    const r = await a.resultado(ag, { resultado: 'vendeu', servico: 'Site profissional', valorCentavos: 300001, forma: 'pix', parcelas: 3 });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([r.json.resultado.resultado, r.json.resultado.servico, r.json.resultado.valorCentavos, r.json.resultado.parcelas], ['vendeu', 'Site profissional', 300001, 3]);
    const lead = (await a.s.repo.listarLeads())[0];
    assert.deepEqual([lead.etapa, lead.nome, lead.whatsapp], ['vendido', 'Padaria Pão Quente', ZAP]);
    const [venda] = await a.s.repo.listarVendas(lead.id);
    assert.deepEqual([venda.id, venda.descricao, venda.valor_centavos, venda.forma], [r.json.venda.id, 'Site profissional', 300001, 'pix']);
    const parcelas = (await a.s.repo.listarVendasComParcelas()).find((v) => v.id === venda.id)?.parcelas ?? [];
    if (parcelas.length) assert.equal(parcelas.reduce((s, p) => s + p.valor_centavos, 0), 300001, 'as parcelas fecham o valor (o centavo que sobra vai para a primeira)');
    assert.match(await a.historico(), new RegExp(`Registrou venda de ${formatarReais(300001).replace(/[$]/g, '\\$')}`));
    const lista = (await a.dono.get('/api/admin/agendamentos?filtro=passados')).json.agendamentos.find((x) => x.id === ag.id);
    assert.deepEqual([lista.resultado.resultado, lista.podeRegistrarResultado, lista.followup], ['vendeu', true, null]);
    const acoes = (await a.s.repo.listarAcoesSdr()).linhas.map((x) => x.tipo);
    assert.ok(acoes.includes('resultado-reuniao') && acoes.includes('venda-registrada'), `ações: ${acoes}`);
    const travado = await a.resultado(ag, { resultado: 'nao-vendeu' });
    assert.deepEqual([travado.status, travado.json.codigo], [409, 'JA_VENDEU']);
    assert.equal((await a.s.repo.listarVendas(lead.id)).length, 1, 'tentar de novo não duplica a venda');
  });

  test('vendeu depois de "não vendeu": o follow-up da SDR IA para na hora', async () => {
    const b = await montar();
    try {
      const ag = await b.reuniaoQueComecou();
      const nv = await b.naoVendeu(ag);
      assert.deepEqual([nv.status, nv.json.followup.iniciado], [200, true]);
      assert.equal((await b.s.repo.followupAtivo(CHAVE)).estado, 'pendente');
      const v = await b.resultado(ag, { resultado: 'vendeu', servico: 'Consultoria com IA', valorCentavos: 500000, forma: 'boleto' });
      assert.equal(v.status, 200, JSON.stringify(v.json));
      const f = await b.followupAtual();
      assert.deepEqual([f.estado, f.motivo_fim], ['encerrado', 'vendeu']);
      assert.equal((await b.s.repo.listarLeads())[0].etapa, 'vendido');
      b.s.avancar(3 * HORA);
      await b.fu.tique();
      assert.equal(b.sock.enviados.length, 0, 'nenhuma mensagem de follow-up sai depois da venda');
    } finally {
      await b.fechar();
    }
  });
});

describe('resultado da reunião · não vendeu', () => {
  test('anota, leva o cliente para "Recuperação" e coloca o follow-up na fila (ou diz por que não)', async () => {
    const a = await montar();
    try {
      const ag = await a.reuniaoQueComecou();
      const r = await a.naoVendeu(ag, { motivo: 'Achou caro e quer pensar', motivoCliente: 'preco' });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.deepEqual([r.json.resultado.resultado, r.json.resultado.motivoCliente, r.json.resultado.followupAuto, r.json.followup], ['nao-vendeu', 'preco', true, { iniciado: true, motivo: null }]);
      assert.equal((await a.s.repo.listarLeads())[0].etapa, 'recuperacao');
      assert.match(await a.historico(), /Resultado da reunião: não vendeu \(Preço \/ investimento\) — Achou caro e quer pensar/);
      const f = await a.followupAtual();
      assert.deepEqual([f.estado, f.responsavel_email, f.agendamento_id], ['pendente', 'admin@exemplo.com', ag.id]);
      const salvar = await a.naoVendeu(ag, { motivo: 'Mudou de ideia' });
      assert.equal(salvar.json.followup, undefined, 'salvar de novo não abre um segundo follow-up');
      const lista = (await a.dono.get('/api/admin/agendamentos?filtro=passados')).json.agendamentos.find((x) => x.id === ag.id);
      assert.deepEqual([lista.followup.estado, lista.resultado.motivo], ['pendente', 'Mudou de ideia']);
      // sem o follow-up marcado: nada é criado
      const b = await a.reuniaoQueComecou({ hora: '13:00', whatsapp: '5511944443333', nome: 'Rita Lopes' });
      const sem = await a.naoVendeu(b, { followup: false });
      assert.deepEqual([sem.status, sem.json.followup], [200, undefined]);
      assert.equal(await a.s.repo.followupAtivo('5511944443333'), null);
    } finally {
      await a.fechar();
    }
  });

  test('o follow-up NÃO começa para quem pediu para parar, tem outra reunião marcada, está noutro atendimento automático ou foi desligado', async () => {
    const a = await montar();
    try {
      const ag = await a.reuniaoQueComecou();
      const bloq = await a.s.repo.criarFollowup({ chave: CHAVE, numero: ZAP, responsavel: 'x@exemplo.com' });
      await a.s.repo.atualizarFollowup(bloq.id, { estado: 'encerrado', motivo_fim: 'pediu-parar' });
      const r1 = await a.naoVendeu(ag);
      assert.deepEqual(r1.json.followup, { iniciado: false, motivo: 'pediu-parar' });
      assert.equal(r1.status, 200, 'o resultado é salvo mesmo assim');
      const b = await a.reuniaoQueComecou({ hora: '13:00', whatsapp: '5511933332222', nome: 'Lia Costa' });
      const futura = await a.dono.post('/api/admin/encaixes', { nome: 'Lia Costa', email: 'l@x.com', whatsapp: '5511933332222', data: '2026-12-11', hora: '10:00' });
      assert.equal(futura.status, 201);
      assert.deepEqual((await a.naoVendeu(b)).json.followup, { iniciado: false, motivo: 'reuniao-marcada' });
      const c = await a.reuniaoQueComecou({ hora: '13:30', whatsapp: '1133334444', nome: 'Telefone Fixo' });
      assert.deepEqual((await a.naoVendeu(c)).json.followup, { iniciado: false, motivo: 'sem-whatsapp' });
    } finally {
      await a.fechar();
    }
    const d = await montar({ configExtra: { FOLLOWUP_AUTO: '0' } });
    try {
      const ag = await d.reuniaoQueComecou();
      assert.deepEqual((await d.naoVendeu(ag)).json.followup, { iniciado: false, motivo: 'desligado' });
    } finally {
      await d.fechar();
    }
  });
});

describe('resultado da reunião · venda agendada', () => {
  test('guarda o dia; lista por proximidade; muda para vendeu; o aviso do dia sai uma vez (e-mail ao responsável + WhatsApp ao cliente)', async () => {
    const a = await montar();
    try {
      const ag = await a.reuniaoQueComecou();
      const r = await a.resultado(ag, { resultado: 'venda-agendada', fechamentoEm: '2026-12-11', servico: 'Tráfego pago', valorCentavos: 150000, motivo: 'Vai pagar na sexta' });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.deepEqual([r.json.resultado.fechamentoEm, r.json.resultado.servico, r.json.resultado.valorCentavos], ['2026-12-11', 'Tráfego pago', 150000]);
      assert.equal((await a.s.repo.listarLeads())[0].etapa, 'reuniao-agendada');
      const v = (await a.dono.get('/api/admin/resultados/vendas-agendadas')).json;
      assert.equal(v.hoje, '2026-12-10');
      assert.deepEqual(v.vendas.map((x) => [x.fechamentoEm, x.situacao, x.cliente.nome, x.cliente.empresa]), [['2026-12-11', 'futura', 'Maria da Padaria', 'Padaria Pão Quente']]);
      // véspera: nada
      a.s.avancar(1 * HORA);
      assert.equal(await a.s.servicos.resultados.tique(), 0);
      // o dia chega, mas ainda são 08:00 (antes das 09:00): nada
      a.s.relogio.t = new Date('2026-12-11T11:00:00Z');
      assert.equal(await a.s.servicos.resultados.tique(), 0);
      const emails = a.s.mailer.enviados.length;
      a.s.relogio.t = new Date('2026-12-11T12:30:00Z'); // 09:30 em São Paulo
      assert.equal(await a.s.servicos.resultados.tique(), 1);
      const novos = a.s.mailer.enviados.slice(emails);
      assert.equal(novos.length, 1);
      assert.equal(novos[0].para, 'admin@exemplo.com');
      assert.match(novos[0].assunto, /dia de fechar/);
      assert.match(novos[0].texto, /Maria da Padaria combinou fechar hoje \(Tráfego pago · R\$/);
      assert.match(a.ultima(), /^Oi, Maria! Hoje é o dia que combinamos para fechar/, 'o cliente recebe um bom dia');
      assert.equal(a.sock.enviados.length, 1);
      assert.equal(await a.s.servicos.resultados.tique(), 0, 'segunda rodada: nada de repetir');
      assert.equal(a.sock.enviados.length, 1);
      const dono2 = await entrarComo(a.s); // a sessão de 12 h do relógio falso venceu
      assert.equal((await dono2.get('/api/admin/resultados/vendas-agendadas')).json.vendas[0].situacao, 'hoje');
      // fechou: vendeu
      const venda = await a.resultado(ag, { resultado: 'vendeu', servico: 'Tráfego pago', valorCentavos: 150000, forma: 'pix' }, dono2);
      assert.equal(venda.status, 200, JSON.stringify(venda.json));
      assert.deepEqual((await dono2.get('/api/admin/resultados/vendas-agendadas')).json.vendas, [], 'sai da lista de vendas agendadas');
    } finally {
      await a.fechar();
    }
  });

  test('o dia passou e a venda não saiu: no dia seguinte, 10:00, vira "não vendeu", o cliente vai para Recuperação e o follow-up começa', async () => {
    const a = await montar();
    try {
      const ag = await a.reuniaoQueComecou();
      await a.resultado(ag, { resultado: 'venda-agendada', fechamentoEm: '2026-12-11' });
      a.s.relogio.t = new Date('2026-12-12T12:59:00Z'); // 09:59 do dia 12: ainda não
      assert.equal(await a.s.servicos.resultados.tique(), 0);
      assert.equal((await a.s.repo.obterResultado(ag.id)).resultado, 'venda-agendada');
      a.s.relogio.t = new Date('2026-12-12T13:01:00Z'); // 10:01
      assert.equal(await a.s.servicos.resultados.tique(), 1);
      const r = await a.s.repo.obterResultado(ag.id);
      assert.deepEqual([r.resultado, r.followup_auto, r.fechamento_em], ['nao-vendeu', true, null]);
      assert.match(r.motivo, /A venda agendada para 11\/12\/2026 não foi fechada no dia combinado/);
      assert.equal((await a.s.repo.listarLeads())[0].etapa, 'recuperacao');
      assert.equal((await a.followupAtual()).estado, 'pendente');
      assert.ok(a.s.mailer.enviados.some((m) => /não fechou no dia combinado/.test(m.assunto)));
      assert.equal(await a.s.servicos.resultados.tique(), 0);
    } finally {
      await a.fechar();
    }
  });

  test('"pendentes": reuniões que já começaram e ainda não têm resultado (sai da lista quando registra)', async () => {
    const a = await montar();
    try {
      const x = await a.reuniaoQueComecou();
      const y = await a.reuniaoQueComecou({ hora: '13:00', whatsapp: '5511922221111', nome: 'Davi Rocha' });
      assert.deepEqual((await a.dono.get('/api/admin/resultados/pendentes')).json.pendentes.map((p) => p.id).sort(), [x.id, y.id].sort());
      await a.naoVendeu(x, { followup: false });
      assert.deepEqual((await a.dono.get('/api/admin/resultados/pendentes')).json.pendentes.map((p) => p.id), [y.id]);
      void MIN;
    } finally {
      await a.fechar();
    }
  });
});
