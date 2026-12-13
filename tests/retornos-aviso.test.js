// Aviso automático dos retornos do CRM: e-mail 5 min antes ("hora de ligar"), uma vez só, nunca atrasado, nunca para concluído;
// remarcar zera o aviso; falha de e-mail tenta de novo (no máximo 3). Mais a rota que alimenta o aviso na tela
// (retornos devidos de quem está logado) e a mesma bateria do repositório em memória e no Postgres (PGlite com as migrações).
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { AVISO_RETORNO } from '../shared/retornos.js';
import { criarMailerMemoria } from '../server/mailer/mailers.js';
import { criarRepoMemoria } from '../server/repo/memoria.js';
import { criarRepoPostgres } from '../server/repo/postgres.js';
import { criarServicoAvisoRetornos } from '../server/services/retornos-aviso.js';
import { criarServicoCrm } from '../server/services/crm.js';
import { ADMIN, cliente, entrarComo, subir } from './ajuda.js';

const MIN = 60_000;
const HORARIO = new Date('2026-12-11T17:00:00Z'); // 14:00 em São Paulo
const mudo = { info() {}, warn() {}, error() {} };
const config = { siteUrl: 'https://caju.exemplo' };
const PESSOAS = [
  { email: 'ana@exemplo.com', nome: 'Ana Souza', ativo: true },
  { email: 'beto@exemplo.com', nome: 'Beto Lima', ativo: true },
];
const equipe = { pessoas: async () => PESSOAS };

function montar() {
  const relogio = { t: new Date(+HORARIO - 60 * MIN) };
  const hora = () => new Date(relogio.t);
  const repo = criarRepoMemoria({ relogio: hora });
  const mailer = criarMailerMemoria();
  const servico = criarServicoAvisoRetornos({ repo, equipe, mailer, config, relogio: hora, log: mudo });
  const crm = criarServicoCrm({ repo, equipe, relogio: hora });
  return { relogio, repo, mailer, servico, crm, faltam: (min) => (relogio.t = new Date(+HORARIO - min * MIN)) };
}
let seq = 0;
const novoLead = (repo, extra = {}) => repo.criarLead({ chave: `t:${++seq}`, nome: 'Barbearia do Zé', etapa: 'primeiro-contato', ordem: seq, whatsapp: '5511955554444', origem: 'manual', ...extra });

describe('aviso dos retornos: janela e e-mail', () => {
  test('antes dos 5 min nada; dentro da janela sai UM e-mail para quem vai ligar; repetir o ciclo não duplica', async () => {
    const { repo, mailer, servico, faltam } = montar();
    const lead = await novoLead(repo, { nome: 'Barbearia do Zé' });
    await repo.criarRetorno({ leadId: lead.id, quando: HORARIO, nota: 'Pediu para ligar depois do almoço', responsavel: 'ana@exemplo.com', criadoPor: 'beto@exemplo.com' });
    faltam(30);
    assert.equal(await servico.tique(), 0);
    faltam(AVISO_RETORNO.antesMin + 0.5);
    assert.equal(await servico.tique(), 0, 'ainda faltam mais de 5 minutos');
    faltam(AVISO_RETORNO.antesMin);
    assert.equal(await servico.tique(), 1);
    assert.equal(mailer.enviados.length, 1);
    const m = mailer.enviados[0];
    assert.equal(m.para, 'ana@exemplo.com', 'só quem ficou de ligar');
    assert.match(m.assunto, /Hora de ligar para Barbearia do Zé \(14:00\)/);
    assert.match(m.texto, /Ana, é hora de ligar para Barbearia do Zé/);
    assert.match(m.texto, /\(11\) 95555-4444/, 'telefone do cliente formatado');
    assert.match(m.texto, /Pediu para ligar depois do almoço/);
    assert.match(m.texto, /https:\/\/caju\.exemplo\/admin#crm/);
    assert.ok(m.chaveIdempotencia.startsWith('retorno-'));
    faltam(2);
    assert.equal(await servico.tique(), 0, 'já avisado: não repete');
    faltam(0);
    assert.equal(await servico.tique(), 0);
    assert.equal(mailer.enviados.length, 1);
  });

  test('nome do cliente e observação entram escapados no HTML (nada de tag solta)', async () => {
    const { repo, mailer, servico, faltam } = montar();
    const lead = await novoLead(repo, { nome: '<script>alert(1)</script> Padaria' });
    await repo.criarRetorno({ leadId: lead.id, quando: HORARIO, nota: '<img src=x onerror=alert(1)>', responsavel: 'ana@exemplo.com', criadoPor: 'ana@exemplo.com' });
    faltam(3);
    await servico.tique();
    const { html } = mailer.enviados[0];
    assert.ok(!html.includes('<script>') && !html.includes('<img'), 'tags escapadas');
    assert.ok(html.includes('&lt;script&gt;'));
  });

  test('nunca atrasado (mais de 30 min do horário), nunca concluído, nunca de cliente apagado', async () => {
    const { repo, mailer, servico, faltam } = montar();
    const lead = await novoLead(repo);
    const velho = await repo.criarRetorno({ leadId: lead.id, quando: HORARIO, nota: '', responsavel: 'ana@exemplo.com', criadoPor: 'ana@exemplo.com' });
    faltam(-(AVISO_RETORNO.atrasoMaxMin + 1));
    assert.equal(await servico.tique(), 0, 'o servidor ficou fora do ar e voltou tarde demais');
    faltam(-AVISO_RETORNO.atrasoMaxMin);
    assert.equal(await servico.tique(), 1, 'até 30 min depois ainda vale (servidor reiniciando)');
    const lead2 = await novoLead(repo, { nome: 'Outro', whatsapp: '5511944443333' });
    const feito = await repo.criarRetorno({ leadId: lead2.id, quando: new Date(+HORARIO + 20 * MIN), nota: '', responsavel: 'ana@exemplo.com', criadoPor: 'ana@exemplo.com' });
    await repo.atualizarRetorno(feito.id, { feito_em: new Date(+HORARIO).toISOString(), feito_por: 'ana@exemplo.com' });
    assert.equal(await servico.tique(), 0, 'concluído não avisa');
    const lead3 = await novoLead(repo, { nome: 'Sumiu', whatsapp: '5511933332222' });
    await repo.criarRetorno({ leadId: lead3.id, quando: new Date(+HORARIO + 25 * MIN), nota: '', responsavel: 'ana@exemplo.com', criadoPor: 'ana@exemplo.com' });
    await repo.removerLead(lead3.id);
    assert.equal(await servico.tique(), 0, 'cliente apagado leva o retorno junto');
    assert.equal(mailer.enviados.length, 1);
    assert.ok(velho.id);
  });

  test('remarcar ou trocar quem liga zera o aviso (o novo horário/pessoa é avisado); mudar só a observação não', async () => {
    const { repo, mailer, servico, crm, faltam, relogio } = montar();
    const lead = await novoLead(repo);
    const ator = { email: 'ana@exemplo.com', nome: 'Ana Souza', papel: 'dono', permissoes: ['crm'] };
    const { retorno } = await crm.marcarRetorno(ator, lead.id, { data: '2026-12-11', hora: '14:00', responsavel: 'ana@exemplo.com' });
    faltam(4);
    assert.equal(await servico.tique(), 1);
    // mudar só a observação: nada novo
    await crm.editarRetorno(ator, retorno.id, { nota: 'Trazer proposta' });
    assert.equal(await servico.tique(), 0);
    // trocar quem liga: a nova pessoa recebe
    await crm.editarRetorno(ator, retorno.id, { responsavel: 'beto@exemplo.com' });
    assert.equal(await servico.tique(), 1);
    assert.equal(mailer.enviados.at(-1).para, 'beto@exemplo.com');
    // remarcar para daqui a 1 hora: avisa de novo quando chegar a hora
    await crm.editarRetorno(ator, retorno.id, { data: '2026-12-11', hora: '15:00' });
    assert.equal(await servico.tique(), 0, 'ainda faltam 59 minutos');
    relogio.t = new Date('2026-12-11T17:56:00Z'); // 14:56: faltam 4 min para as 15:00
    assert.equal(await servico.tique(), 1);
    assert.equal(mailer.enviados.length, 3);
  });

  test('falha do e-mail devolve a reserva e tenta de novo a cada minuto, no máximo 3 vezes; depois que volta, avisa uma vez só', async () => {
    const { repo, mailer, servico, faltam, relogio } = montar();
    const lead = await novoLead(repo);
    const r = await repo.criarRetorno({ leadId: lead.id, quando: HORARIO, nota: '', responsavel: 'ana@exemplo.com', criadoPor: 'ana@exemplo.com' });
    mailer.falhar = true;
    faltam(4);
    assert.equal(await servico.tique(), 0);
    assert.equal((await repo.obterRetorno(r.id)).avisado_em, null, 'reserva devolvida');
    faltam(3.5);
    assert.equal(await servico.tique(), 0, 'espera 1 minuto entre as tentativas');
    mailer.falhar = false;
    faltam(3);
    assert.equal(await servico.tique(), 1, 'a Resend voltou: o aviso sai');
    faltam(2);
    assert.equal(await servico.tique(), 0);
    // três falhas seguidas: desiste (não fica tentando para sempre)
    const antes = mailer.enviados.length;
    const lead2 = await novoLead(repo, { nome: 'Outra', whatsapp: '5511944443333' });
    const quando2 = new Date(+HORARIO + 60 * MIN);
    const r2 = await repo.criarRetorno({ leadId: lead2.id, quando: quando2, nota: '', responsavel: 'ana@exemplo.com', criadoPor: 'ana@exemplo.com' });
    mailer.falhar = true;
    const tentar = (min) => {
      relogio.t = new Date(+quando2 - min * MIN);
      return servico.tique();
    };
    for (const min of [4, 3, 2]) assert.equal(await tentar(min), 0, `falha às ${min} min antes`);
    mailer.falhar = false;
    assert.equal(await tentar(1), 0, 'depois de 3 falhas não insiste, mesmo com o e-mail de volta');
    assert.equal(mailer.enviados.length, antes);
    assert.equal((await repo.obterRetorno(r2.id)).avisado_em, null, 'sem reserva presa: o painel continua mostrando o atrasado');
  });

  test('dois processos ao mesmo tempo (mesmo banco) não duplicam o aviso', async () => {
    const { repo, mailer, faltam, relogio } = montar();
    const lead = await novoLead(repo);
    await repo.criarRetorno({ leadId: lead.id, quando: HORARIO, nota: '', responsavel: 'ana@exemplo.com', criadoPor: 'ana@exemplo.com' });
    const hora = () => new Date(relogio.t);
    const a = criarServicoAvisoRetornos({ repo, equipe, mailer, config, relogio: hora, log: mudo });
    const b = criarServicoAvisoRetornos({ repo, equipe, mailer, config, relogio: hora, log: mudo });
    faltam(3);
    const [x, y] = await Promise.all([a.tique(), b.tique()]);
    assert.equal(x + y, 1);
    assert.equal(mailer.enviados.length, 1);
  });
});

describe('retornos devidos (aviso na tela)', () => {
  test('só os DELA, pendentes, que faltam até 5 min ou já passaram; com os dados do cliente para ligar', async () => {
    const { repo, crm, relogio } = montar();
    const ana = { email: 'ana@exemplo.com', nome: 'Ana Souza', papel: 'dono', permissoes: ['crm'] };
    const l1 = await novoLead(repo, { nome: 'Daqui a pouco', whatsapp: '5511955554444' });
    const l2 = await novoLead(repo, { nome: 'Atrasado', whatsapp: '5511944443333' });
    const l3 = await novoLead(repo, { nome: 'Longe', whatsapp: '5511933332222' });
    const l4 = await novoLead(repo, { nome: 'Do Beto', whatsapp: '5511922221111' });
    const l5 = await novoLead(repo, { nome: 'Concluído', whatsapp: '5511911110000' });
    const em = (min) => new Date(+relogio.t + min * MIN);
    await repo.criarRetorno({ leadId: l1.id, quando: em(4), nota: '', responsavel: ana.email, criadoPor: ana.email });
    await repo.criarRetorno({ leadId: l2.id, quando: em(-90), nota: 'ligar!', responsavel: ana.email, criadoPor: ana.email });
    await repo.criarRetorno({ leadId: l3.id, quando: em(20), nota: '', responsavel: ana.email, criadoPor: ana.email });
    await repo.criarRetorno({ leadId: l4.id, quando: em(1), nota: '', responsavel: 'beto@exemplo.com', criadoPor: ana.email });
    const f = await repo.criarRetorno({ leadId: l5.id, quando: em(-5), nota: '', responsavel: ana.email, criadoPor: ana.email });
    await repo.atualizarRetorno(f.id, { feito_em: relogio.t.toISOString(), feito_por: ana.email });
    const r = await crm.retornosDevidos(ana);
    assert.deepEqual(r.retornos.map((x) => x.cliente.nome), ['Atrasado', 'Daqui a pouco']);
    assert.equal(r.agora, relogio.t.toISOString());
    const [atrasado, logo] = r.retornos;
    assert.equal(atrasado.situacao, 'perdido', 'passou há 90 min e ninguém mexeu: perdido (o aviso continua aparecendo para a pessoa agir)');
    assert.equal(logo.situacao, 'em-breve', 'ainda não passou do horário (falta menos de 1 hora: amarelo)');
    assert.equal(atrasado.cliente.whatsapp, '5511944443333');
    assert.equal(atrasado.nota, 'ligar!');
    assert.equal(atrasado.avisado_em, undefined, 'campo interno não sai');
    assert.deepEqual((await crm.retornosDevidos({ email: 'beto@exemplo.com' })).retornos.map((x) => x.cliente.nome), ['Do Beto']);
    assert.deepEqual((await crm.retornosDevidos({ email: 'ninguem@exemplo.com' })).retornos, []);
  });
});

describe('retornos devidos: rota HTTP', () => {
  let s;
  let dono;
  before(async () => {
    s = await subir();
    dono = await entrarComo(s);
  });
  after(() => s.fechar());

  test('exige sessão e a área CRM; devolve só os retornos de quem pediu, com o relógio do servidor', async () => {
    assert.equal((await cliente(s.url).get('/api/admin/crm/retornos/devidos')).status, 401);
    await dono.post('/api/admin/equipe', { email: 'sdr@exemplo.com', nome: 'Sofia SDR', papel: 'membro', funcao: 'sdr', permissoes: ['sdr'] });
    await dono.post('/api/admin/equipe', { email: 'crm@exemplo.com', nome: 'Caio CRM', papel: 'membro', funcao: 'closer', permissoes: ['crm'] });
    const sdr = await entrarComo(s, 'sdr@exemplo.com');
    const caio = await entrarComo(s, 'crm@exemplo.com');
    assert.equal((await sdr.get('/api/admin/crm/retornos/devidos')).status, 403);

    const lead = (await dono.post('/api/admin/crm/leads', { nome: 'Padaria Estrela', whatsapp: '5511955554444' })).json.lead;
    const marcado = await dono.post(`/api/admin/crm/leads/${lead.id}/retornos`, { data: '2026-12-10', hora: '12:03' }); // 3 min depois do "agora" (12:00 em SP)
    assert.equal(marcado.status, 201);
    const meus = await dono.get('/api/admin/crm/retornos/devidos');
    assert.equal(meus.status, 200);
    assert.equal(meus.json.agora, s.relogio.t.toISOString());
    assert.equal(meus.json.retornos.length, 1);
    assert.equal(meus.json.retornos[0].cliente.nome, 'Padaria Estrela');
    assert.equal(meus.json.retornos[0].responsavel.email, ADMIN);
    assert.deepEqual((await caio.get('/api/admin/crm/retornos/devidos')).json.retornos, [], 'o de outra pessoa não aparece');
    assert.equal(JSON.stringify(meus.json).includes('avisado'), false);
    // fora da janela (daqui a 1 hora) não aparece
    const outro = (await dono.post('/api/admin/crm/leads', { nome: 'Barbearia Norte', whatsapp: '5511944443333' })).json.lead;
    await dono.post(`/api/admin/crm/leads/${outro.id}/retornos`, { data: '2026-12-10', hora: '13:00' });
    assert.equal((await dono.get('/api/admin/crm/retornos/devidos')).json.retornos.length, 1);
    // quando o tempo passa, o outro entra; concluir tira da lista
    s.avancar(56 * MIN);
    assert.equal((await dono.get('/api/admin/crm/retornos/devidos')).json.retornos.length, 2);
    await dono.post(`/api/admin/crm/retornos/${meus.json.retornos[0].id}/concluir`, { feito: true });
    assert.equal((await dono.get('/api/admin/crm/retornos/devidos')).json.retornos.length, 1);
  });
});

/* ───────── o repositório: memória e Postgres com a mesma bateria ───────── */
const sql = (f) => readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), 'utf8');
const migracoes = () => readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter((f) => f.endsWith('.sql')).sort();

function suite(nome, criar) {
  describe(`repositório ${nome}: retornos com aviso`, () => {
    let repo;
    let fechar;
    before(async () => {
      ({ repo, fechar } = await criar());
    });
    after(() => fechar?.());

    test('reservarAvisoRetorno é atômico (só uma chamada ganha), não vale para concluído e o filtro semAviso/ate/desde/responsavel funciona', async () => {
      const lead = await repo.criarLead({ chave: 'wa:5511955554444', nome: 'Padaria', etapa: 'primeiro-contato', ordem: 1, whatsapp: '5511955554444', origem: 'manual' });
      const base = new Date('2026-12-11T17:00:00Z');
      const mk = (min, resp = 'ana@exemplo.com') => repo.criarRetorno({ leadId: lead.id, quando: new Date(+base + min * MIN), nota: '', responsavel: resp, criadoPor: 'ana@exemplo.com' });
      const a = await mk(0);
      const b = await mk(10);
      const c = await mk(20, 'beto@exemplo.com');
      assert.equal(a.avisado_em, null);
      const [x, y] = await Promise.all([repo.reservarAvisoRetorno(a.id, base), repo.reservarAvisoRetorno(a.id, base)]);
      assert.equal([x, y].filter(Boolean).length, 1, 'uma só reserva');
      assert.equal((await repo.obterRetorno(a.id)).avisado_em, base.toISOString());
      const lista = (o) => repo.listarRetornos({ feito: false, ...o }).then((l) => l.map((r) => r.id));
      assert.deepEqual(await lista({ semAviso: true }), [b.id, c.id], 'o já avisado sai');
      assert.deepEqual(await lista({ ate: new Date(+base + 10 * MIN) }), [a.id, b.id]);
      assert.deepEqual(await lista({ desde: new Date(+base + 5 * MIN) }), [b.id, c.id]);
      assert.deepEqual(await lista({ responsavel: 'beto@exemplo.com' }), [c.id]);
      // concluído não reserva
      await repo.atualizarRetorno(b.id, { feito_em: base.toISOString(), feito_por: 'ana@exemplo.com' });
      assert.equal(await repo.reservarAvisoRetorno(b.id, base), null);
      // devolver a reserva (falha do e-mail) deixa avisar de novo
      await repo.atualizarRetorno(a.id, { avisado_em: null });
      assert.ok(await repo.reservarAvisoRetorno(a.id, base));
      assert.equal(await repo.reservarAvisoRetorno('00000000-0000-4000-8000-000000000000', base), null);
    });
  });
}
suite('em memória', async () => ({ repo: criarRepoMemoria() }));
suite('Postgres (migrações aplicadas)', async () => {
  const db = new PGlite();
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
  for (const arquivo of migracoes()) await db.exec(sql(arquivo));
  await db.exec(sql('0015_retornos_aviso.sql')); // idempotente
  await db.exec('set role caju_app');
  return { repo: criarRepoPostgres(db), fechar: () => db.close() };
});
