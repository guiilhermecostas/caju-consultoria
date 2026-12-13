// KPI do SDR, de ponta a ponta: HTTP real, sessão real. O que a equipe faz (buscar, salvar, ligar, marcar reunião…) vira registro
// e aparece em GET /api/admin/kpi — só para dono e quem tem acesso total. Relógio controlado: quinta 10/12/2026, 12:00 em São Paulo.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { chaveUrl } from '../server/services/claude-leads.js';
import { cliente, entrarComo, subir } from './ajuda.js';

const CHAVE = 'sk-ant-chave-secreta-de-teste-que-nunca-pode-vazar';
const ZAP = (n) => `55119888877${String(n).padStart(2, '0')}`;

const ia = { itens: [], buscar: async () => ({ itens: ia.itens, urls: new Set(ia.itens.flatMap((i) => i.fontes).map(chaveUrl)), uso: { entrada: 1, saida: 1, pesquisas: 1 } }) };
const empresaDaIa = (nome) => ({ nome, categoria: 'Barbearia', endereco: `Rua ${nome}`, telefone: null, site: null, instagram: null, whatsapp: null, fontes: [`https://fonte.com/${encodeURIComponent(nome)}`], observacao: 'ok' });

describe('KPI · acesso e validação', () => {
  let s;
  let dono;
  before(async () => {
    s = await subir();
    dono = await entrarComo(s);
  });
  after(() => s.fechar());

  test('sem sessão: 401; SDR e membro com várias áreas: 403; acesso total e dono: 200 (sem cache)', async () => {
    assert.equal((await cliente(s.url).get('/api/admin/kpi')).status, 401);
    await dono.post('/api/admin/equipe', { email: 'sdr@exemplo.com', nome: 'Sara SDR', papel: 'membro', funcao: 'sdr', permissoes: ['sdr', 'crm', 'suporte', 'reunioes', 'meet'] });
    const sara = await entrarComo(s, 'sdr@exemplo.com');
    const negado = await sara.get('/api/admin/kpi');
    assert.equal(negado.status, 403, 'nem com todas as áreas: KPI é só de quem tem acesso total');
    assert.equal(negado.json.codigo, 'SEM_PERMISSAO');
    await dono.post('/api/admin/equipe', { email: 'gestor@exemplo.com', nome: 'Gil Gestor', papel: 'admin', funcao: 'gestao', permissoes: [] });
    const gil = await entrarComo(s, 'gestor@exemplo.com');
    const r = await gil.get('/api/admin/kpi');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('cache-control'), /no-store/);
    assert.equal((await dono.get('/api/admin/kpi')).status, 200);
  });

  test('o que a rota devolve tem período resolvido no servidor e a estrutura que a tela usa', async () => {
    const r = (await dono.get('/api/admin/kpi?periodo=7d')).json;
    assert.deepEqual(r.periodo, { periodo: '7d', de: '2026-12-04', ate: '2026-12-10', dias: 7 });
    for (const campo of ['resumo', 'funil', 'tempoAteReuniao', 'porSdr', 'porNicho', 'porPorte', 'serie', 'recentes', 'opcoes', 'truncado', 'geradoEm']) assert.ok(campo in r, campo);
    assert.equal(r.serie.pontos.length, 7);
    assert.equal(r.truncado, false);
    assert.ok(r.opcoes.sdrs.some((p) => p.email === 'sdr@exemplo.com'), 'toda a equipe aparece no filtro, mesmo sem ação');
  });

  test('entrada inválida → 422, e nada de GET com corpo estranho passa', async () => {
    const ruins = [
      'periodo=ontem',
      'periodo=custom',
      'periodo=custom&de=2026-12-10',
      'periodo=custom&de=2026-12-10&ate=2026-12-01',
      'periodo=custom&de=2024-01-01&ate=2026-12-10',
      'periodo=custom&de=2026-02-31&ate=2026-03-01',
      'periodo=7d&de=2026-12-01&ate=2026-12-02',
      'sdr=nao-e-email',
      'nicho=',
      'extra=1',
      'periodo=7d&periodo=30d',
    ];
    for (const q of ruins) assert.equal((await dono.get(`/api/admin/kpi?${q}`)).status, 422, q);
    assert.equal((await dono.get('/api/admin/kpi?periodo=custom&de=2026-12-01&ate=2026-12-10')).status, 200);
    assert.equal((await dono.get(`/api/admin/kpi?periodo=custom&de=2025-12-10&ate=2026-12-10`)).status, 200, '366 dias é o máximo');
  });

  test('KPI não aceita escrita (só leitura)', async () => {
    assert.equal((await dono.post('/api/admin/kpi', {})).status, 404);
    assert.equal((await dono.apagar('/api/admin/kpi')).status, 404);
  });

  test('a navegação para a aba KPI entra no contador de atividade (aceita pelo servidor)', async () => {
    const gil = await entrarComo(s, 'gestor@exemplo.com');
    const r = await gil.post('/api/admin/atividade', { eventos: [{ t: 'navegacao', secao: 'kpi' }] });
    assert.equal(r.status, 200, JSON.stringify(r.json));
  });
});

describe('KPI · tudo o que o SDR faz fica registrado e aparece nos números', () => {
  let s;
  let dono;
  let ana;
  let nada;
  before(async () => {
    s = await subir({ configExtra: { ANTHROPIC_API_KEY: CHAVE }, sdrDeps: { clienteIa: ia, baixarHtml: async () => ({ status: 200, html: '' }) } });
    dono = await entrarComo(s);
    await dono.post('/api/admin/equipe', { email: 'ana@exemplo.com', nome: 'Ana Souza', papel: 'membro', funcao: 'sdr', permissoes: ['sdr', 'crm'] });
    ana = await entrarComo(s, 'ana@exemplo.com');
    nada = null;
  });
  after(() => s.fechar());

  const kpi = async (q = 'periodo=hoje') => (await dono.get(`/api/admin/kpi?${q}`)).json;
  const linha = (lista, chave) => lista.find((l) => l.chave === chave);
  let zeca;

  test('buscar empresas registra quem buscou, o nicho, a região e quantas achou', async () => {
    ia.itens = [empresaDaIa('Barbearia Um'), empresaDaIa('Barbearia Dois')];
    const r = await ana.post('/api/admin/sdr/buscar', { segmento: 'Barbearia', local: 'Pinheiros, São Paulo - SP', fonte: 'ia' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    await new Promise((ok) => setTimeout(ok, 20));
    const k = await kpi();
    assert.equal(k.resumo.buscas, 1);
    const ev = k.recentes.find((a) => a.tipo === 'busca');
    assert.equal(ev.por, 'Ana Souza');
    assert.match(ev.detalhe, /Barbearia · Pinheiros, São Paulo - SP · 2 achadas/);
  });

  test('busca que falha NÃO é registrada', async () => {
    const antes = (await kpi()).resumo.buscas;
    assert.equal((await ana.post('/api/admin/sdr/buscar', { segmento: 'x', local: 'y' })).status, 422);
    assert.equal((await kpi()).resumo.buscas, antes);
  });

  test('salvar no CRM guarda nicho, região, avaliações e nota do cliente e registra a ação; salvar de novo não repete', async () => {
    const empresa = { nome: 'Barbearia do Zeca', whatsapp: ZAP(1), categoria: 'Barbearia', instagram: 'zeca.barbearia', seguidores: 12_500, nicho: 'Barbearia', regiao: 'Pinheiros, São Paulo - SP', avaliacoes: 132, nota: 4.84, googleStatus: 'on' };
    const r = await ana.post('/api/admin/sdr/salvar', { empresa });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    zeca = r.json.lead;
    const guardado = (await s.repo.listarLeads()).find((l) => l.id === zeca.id);
    assert.deepEqual([guardado.nicho, guardado.regiao, guardado.avaliacoes, guardado.nota], ['Barbearia', 'Pinheiros, São Paulo - SP', 132, 4.8], 'a nota é arredondada para 1 casa');
    assert.equal((await ana.post('/api/admin/sdr/salvar', { empresa })).status, 200, 'já existia');
    const k = await kpi();
    assert.equal(k.resumo.salvos, 1, 'o segundo "salvar" não conta de novo');
    assert.equal(linha(k.porSdr, 'ana@exemplo.com').salvos, 1);
  });

  test('cliente que já estava no CRM sem nicho ganha o nicho da nova busca (e só o que estava vazio)', async () => {
    const l = (await ana.post('/api/admin/sdr/salvar', { empresa: { nome: 'Pet Antigo', whatsapp: ZAP(2) } })).json.lead;
    assert.equal((await s.repo.obterLead(l.id)).nicho, null);
    await ana.post('/api/admin/sdr/salvar', { empresa: { nome: 'Pet Antigo', whatsapp: ZAP(2), nicho: 'Pet shop', regiao: 'Moema', avaliacoes: 40 } });
    const depois = await s.repo.obterLead(l.id);
    assert.deepEqual([depois.nicho, depois.regiao, depois.avaliacoes], ['Pet shop', 'Moema', 40]);
    await ana.post('/api/admin/sdr/salvar', { empresa: { nome: 'Pet Antigo', whatsapp: ZAP(2), nicho: 'Outro', avaliacoes: 99 } });
    assert.deepEqual([(await s.repo.obterLead(l.id)).nicho, (await s.repo.obterLead(l.id)).avaliacoes], ['Pet shop', 40], 'não sobrescreve o que já tinha');
  });

  test('lista de ligações registra uma ação com o total; empresas com dado inválido não entram na conta', async () => {
    const r = await ana.post('/api/admin/sdr/salvar-lote', { empresas: [{ nome: 'Lote Um', whatsapp: ZAP(3), nicho: 'Barbearia' }, { nome: 'Lote Dois', whatsapp: ZAP(4), nicho: 'Barbearia' }] });
    assert.equal(r.status, 200);
    const ev = (await kpi()).recentes.find((a) => a.tipo === 'lista-ligacoes');
    assert.equal(ev.detalhe, '2 empresas');
  });

  test('ligação terminada registra de quem foi (quem discou, não quem está logado), e a taxa de atendimento sai da tabela de ligações', async () => {
    const lig = async (lead, status, duracao) => {
      const l = await s.repo.criarLigacao({ leadId: lead, numero: '+5511988887701', nome: 'x', membroEmail: 'ana@exemplo.com', membroNome: 'Ana Souza' });
      const callSid = `CA${'a'.repeat(31)}${Math.floor(Math.random() * 10)}`;
      await s.repo.iniciarLigacao(l.id, { callSid, em: s.relogio.t });
      await s.servicos.ligacoes.aoTerminar(l.id, { CallSid: callSid, DialCallStatus: status, DialCallDuration: String(duracao) });
      return l;
    };
    const atendida = await lig(zeca.id, 'completed', 90);
    await lig(zeca.id, 'no-answer', 0);
    await lig(zeca.id, 'busy', 0);
    await lig(zeca.id, 'failed', 0);
    await s.servicos.ligacoes.registrarResultado({ email: 'ana@exemplo.com', nome: 'Ana Souza', papel: 'membro', permissoes: ['sdr'] }, atendida.id, { resultado: 'conversou' });
    const k = await kpi();
    assert.equal(k.resumo.ligacoes, 3, 'atendida, sem resposta e ocupado; a falha técnica fica de fora');
    assert.equal(k.resumo.falhas, 1);
    assert.equal(k.resumo.atendidas, 1);
    assert.equal(k.resumo.conversas, 1);
    assert.equal(k.resumo.taxaAtendimento, 1 / 3);
    assert.equal(linha(k.porSdr, 'ana@exemplo.com').ligacoes, 3);
    assert.equal(linha(k.porNicho, 'barbearia').ligacoes, 3, 'a ligação vai para o nicho do cliente');
    assert.ok(k.recentes.some((a) => a.tipo === 'ligacao' && /atendida/.test(a.detalhe)));
    assert.ok(k.recentes.some((a) => a.tipo === 'resultado-ligacao' && /conversou/.test(a.detalhe)));
  });

  test('mover de etapa, marcar retorno, agendar reunião e vender ficam registrados; o tempo até a reunião é calculado', async () => {
    assert.equal((await ana.post(`/api/admin/crm/leads/${zeca.id}/mover`, { etapa: 'lead-quente' })).status, 200);
    s.avancar(5 * 3600_000); // cinco horas depois (a sessão de teste dura 12 h)
    const mover = await ana.post(`/api/admin/crm/leads/${zeca.id}/mover`, { etapa: 'reuniao-agendada' });
    assert.equal(mover.status, 200);
    assert.equal((await ana.post(`/api/admin/crm/leads/${zeca.id}/retornos`, { data: '2026-12-12', hora: '10:00', nota: '' })).status, 201);
    const k = await kpi('periodo=7d');
    const tipos = k.recentes.map((a) => a.tipo);
    for (const t of ['etapa-alterada', 'retorno-marcado']) assert.ok(tipos.includes(t), t);
    assert.ok(k.recentes.some((a) => a.tipo === 'etapa-alterada' && a.detalhe.includes('Lead quente → Reunião agendada')));
    assert.equal(k.resumo.reunioes, 1);
    assert.equal(k.tempoAteReuniao.n, 1);
    assert.ok(k.tempoAteReuniao.medianaSeg >= 5 * 3600, 'do 1º contato (a ligação, na hora 0) até a reunião');
    assert.equal(k.resumo.agendados, 1);
    assert.equal(k.resumo.taxaAgendamento, 1, 'a única empresa contatada virou reunião');
  });

  test('reunião marcada pelo cartão do cliente e venda registrada entram na conta', async () => {
    const outro = (await ana.post('/api/admin/sdr/salvar', { empresa: { nome: 'Oficina Alfa', whatsapp: ZAP(5), nicho: 'Oficina' } })).json.lead;
    const r = await ana.post(`/api/admin/crm/leads/${outro.id}/reuniao`, { email: 'dono@oficina.com', data: '2026-12-11', hora: '14:00' });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const v = await dono.post(`/api/admin/crm/leads/${outro.id}/vendas`, { valorCentavos: 300_000, forma: 'pix', parcelas: [{ valorCentavos: 300_000, vencimento: '2026-12-20' }] });
    assert.equal(v.status, 201, JSON.stringify(v.json));
    const k = await kpi('periodo=7d');
    assert.ok(k.recentes.some((a) => a.tipo === 'reuniao-marcada' && a.empresa === 'Oficina Alfa'));
    assert.ok(k.recentes.some((a) => a.tipo === 'venda-registrada' && a.empresa === 'Oficina Alfa'));
    assert.equal(k.resumo.vendas, 1);
    assert.equal(k.resumo.valorCentavos, 300_000);
    assert.equal(linha(k.porNicho, 'oficina').vendas, 1);
  });

  test('filtros por SDR e por nicho chegam ao cálculo; nicho vem como chave sem acento/maiúscula', async () => {
    const soAna = await kpi('periodo=7d&sdr=ana@exemplo.com');
    assert.equal(soAna.filtros.sdr, 'ana@exemplo.com');
    assert.ok(soAna.resumo.ligacoes >= 3);
    const soOutro = await kpi('periodo=7d&sdr=outra@exemplo.com');
    assert.deepEqual([soOutro.resumo.ligacoes, soOutro.resumo.leads, soOutro.resumo.buscas], [0, 0, 0]);
    const barbearia = await kpi('periodo=7d&nicho=BARBEARIA');
    assert.equal(barbearia.filtros.nicho, 'barbearia');
    assert.equal(barbearia.resumo.ligacoes, 3);
    assert.ok(barbearia.porNicho.every((l) => l.chave === 'barbearia'));
  });

  test('falha ao gravar o registro NUNCA desfaz nem atrapalha o trabalho da pessoa', async () => {
    const original = s.repo.registrarAcaoSdr;
    s.repo.registrarAcaoSdr = async () => {
      throw new Error('banco fora do ar');
    };
    try {
      const r = await ana.post('/api/admin/sdr/salvar', { empresa: { nome: 'Cliente Mesmo Assim', whatsapp: ZAP(6), nicho: 'Barbearia' } });
      assert.equal(r.status, 201, 'o cliente foi salvo');
      assert.equal((await ana.post('/api/admin/sdr/salvar-lote', { empresas: [{ nome: 'Lote Falha', whatsapp: ZAP(7) }] })).status, 200);
    } finally {
      s.repo.registrarAcaoSdr = original;
    }
  });

  test('registro de ação não guarda texto de mensagem nem dado sensível: só quem, quando, empresa e resumo curto', async () => {
    const { linhas } = await s.repo.listarAcoesSdr();
    assert.ok(linhas.length > 8);
    for (const a of linhas) {
      assert.ok(Object.keys(a.detalhes).every((k) => /^[a-zA-Z]{1,24}$/.test(k)));
      assert.ok(JSON.stringify(a.detalhes).length <= 600);
      assert.ok(!/whatsapp|telefone|texto|mensagem/i.test(JSON.stringify(a.detalhes)));
    }
    void nada;
  });
});
