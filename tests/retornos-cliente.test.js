// Retornos do CRM: (1) mensagem AUTOMÁTICA ao cliente pelo WhatsApp 30 min antes do horário combinado;
// (2) as fases "perdido" (ninguém mexeu) e "cliente sumiu" (ligaram e ele não atendeu), decididas pelo servidor com as ligações reais.
// Relógio controlado; WhatsApp falso; memória e Postgres real (PGlite com as migrações, como caju_app) usam a mesma bateria.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { TEXTO_AVISO_CLIENTE_RETORNO } from '../shared/retornos.js';
import { ErroHttp } from '../server/lib/erros.js';
import { criarRepoMemoria } from '../server/repo/memoria.js';
import { criarRepoPostgres } from '../server/repo/postgres.js';
import { criarServicoCrm } from '../server/services/crm.js';
import { criarServicoAvisoClienteRetornos } from '../server/services/retornos-cliente.js';

const MIN = 60_000;
const HORARIO = new Date('2026-12-11T17:00:00Z'); // retorno às 14:00 em São Paulo
const mudo = { info() {}, warn() {}, error() {} };
const PESSOAS = [{ email: 'ana@exemplo.com', nome: 'Ana Souza', ativo: true }];
const equipe = { pessoas: async () => PESSOAS };
const ANA = { email: 'ana@exemplo.com', nome: 'Ana Souza', papel: 'dono', permissoes: ['crm'] };
let seq = 0;

async function montar(ctx, { avisoCliente = true, conectado = true } = {}) {
  const repo = ctx.repo;
  const relogio = ctx.relogio; // o MESMO relógio do repositório (ligação criada "às 14:05" fica com 14:05)
  relogio.t = new Date(+HORARIO - 60 * MIN);
  for (const r of await repo.listarRetornos({ feito: false, limite: 2000 })) await repo.atualizarRetorno(r.id, { feito_em: relogio.t, feito_por: ANA.email }); // cada teste começa sem retornos pendentes dos outros
  const hora = () => new Date(relogio.t);
  const enviados = [];
  const estado = { conectado, falhas: 0, erro: null };
  const whatsapp = {
    estado: () => ({ estado: estado.conectado ? 'conectado' : 'desconectado' }),
    iniciarConversa: async (numero, texto, opcoes) => {
      if (estado.erro) throw estado.erro;
      if (estado.falhas > 0) {
        estado.falhas -= 1;
        throw new Error('WhatsApp fora do ar');
      }
      enviados.push({ numero, texto, opcoes });
    },
  };
  const crm = criarServicoCrm({ repo, equipe, relogio: hora, log: mudo });
  const servico = criarServicoAvisoClienteRetornos({ repo, whatsapp, crm, config: { retornos: { avisoCliente } }, relogio: hora, log: mudo });
  return { relogio, hora, enviados, estado, servico, crm, faltam: (min) => (relogio.t = new Date(+HORARIO - min * MIN)) };
}
const novoLead = (repo, extra = {}) => repo.criarLead({ chave: `rc:${++seq}`, nome: 'Barbearia do Zé', etapa: 'primeiro-contato', ordem: seq, whatsapp: '5511955554444', origem: 'manual', ...extra });
const novoRetorno = (repo, lead, extra = {}) => repo.criarRetorno({ leadId: lead.id, quando: HORARIO, nota: '', responsavel: ANA.email, criadoPor: ANA.email, ...extra });

function bateria(nome, criar) {
  describe(`retornos do cliente (${nome})`, () => {
    let ctx;
    let repo;
    before(async () => {
      ctx = await criar();
      repo = ctx.repo;
    });
    after(() => ctx.fechar?.());

    describe('aviso ao cliente 30 min antes', () => {
      test('antes de faltar 30 min nada; entre 30 e 10 min sai UMA mensagem com o texto combinado; repetir o ciclo não duplica', async () => {
        const m = await montar(ctx);
        const lead = await novoLead(repo);
        await novoRetorno(repo, lead);
        m.faltam(31);
        assert.equal(await m.servico.tique(), 0, 'ainda falta mais de 30 min');
        m.faltam(30);
        assert.equal(await m.servico.tique(), 1);
        assert.equal(m.enviados.length, 1);
        assert.equal(m.enviados[0].numero, '5511955554444');
        assert.equal(m.enviados[0].texto, 'Olá, tudo bem? Quando estiver faltando cerca de 5 minutos do horário combinado eu já entro em contato, combinado?');
        assert.equal(m.enviados[0].texto, TEXTO_AVISO_CLIENTE_RETORNO);
        assert.equal(m.enviados[0].opcoes.auto, true, 'aparece no Suporte como mensagem automática');
        m.faltam(25);
        assert.equal(await m.servico.tique(), 0, 'já avisou');
        m.faltam(12);
        assert.equal(await m.servico.tique(), 0);
        assert.equal(m.enviados.length, 1);
      });

      test('nunca atrasado: com menos de 10 min para o horário não avisa; concluído não recebe', async () => {
        const m = await montar(ctx);
        const tarde = await novoLead(repo);
        await novoRetorno(repo, tarde);
        m.faltam(9);
        assert.equal(await m.servico.tique(), 0);
        const feito = await novoLead(repo, { whatsapp: '5511966660010' });
        const r = await novoRetorno(repo, feito);
        await repo.atualizarRetorno(r.id, { feito_em: m.hora(), feito_por: ANA.email });
        m.faltam(20);
        const antes = m.enviados.length;
        await m.servico.tique();
        assert.ok(!m.enviados.slice(antes).some((e) => e.numero === feito.whatsapp));
      });

      test('só das 07:00 às 21:00 em São Paulo (fora disso espera; se a janela do retorno passar, não manda)', async () => {
        const m = await montar(ctx);
        const lead = await novoLead(repo, { whatsapp: '5511966660001' });
        const quando = new Date('2026-12-12T02:00:00Z'); // 23:00 de SP
        await repo.criarRetorno({ leadId: lead.id, quando, nota: '', responsavel: ANA.email, criadoPor: ANA.email });
        m.relogio.t = new Date(+quando - 20 * MIN); // 22:40 em SP
        assert.equal(await m.servico.tique(), 0, 'madrugada/noite: ninguém recebe mensagem automática');
        const cedo = await novoLead(repo, { whatsapp: '5511966660002' });
        const manha = new Date('2026-12-12T10:00:00Z'); // 07:00 de SP
        await repo.criarRetorno({ leadId: cedo.id, quando: manha, nota: '', responsavel: ANA.email, criadoPor: ANA.email });
        m.relogio.t = new Date(+manha - 20 * MIN); // 06:40 em SP
        assert.equal(await m.servico.tique(), 0, 'antes das 07:00 não');
        m.relogio.t = new Date(+manha - 10 * MIN); // 06:50
        assert.equal(await m.servico.tique(), 0);
      });

      test('WhatsApp desconectado espera a conexão sem gastar o aviso; com RETORNO_AVISO_CLIENTE=0 nada sai', async () => {
        const m = await montar(ctx, { conectado: false });
        const lead = await novoLead(repo, { whatsapp: '5511966660003' });
        await novoRetorno(repo, lead);
        m.faltam(25);
        assert.equal(await m.servico.tique(), 0);
        m.estado.conectado = true;
        assert.equal(await m.servico.tique(), 1, 'conectou dentro da janela: o aviso sai');
        const off = await montar(ctx, { avisoCliente: false });
        const outro = await novoLead(repo, { whatsapp: '5511966660004' });
        await novoRetorno(repo, outro);
        off.faltam(25);
        assert.equal(await off.servico.tique(), 0);
        assert.equal(off.enviados.length, 0);
      });

      test('cliente sem WhatsApp no cadastro e cliente que pediu para parar não recebem', async () => {
        const m = await montar(ctx);
        const sem = await novoLead(repo, { whatsapp: null, telefone: '(11) 3333-4444' });
        await novoRetorno(repo, sem);
        const bloqueado = await novoLead(repo, { whatsapp: '5511966660005' });
        await novoRetorno(repo, bloqueado);
        const p = await repo.criarProspeccao({ chave: '5511966660005', numero: '5511966660005', nome: 'X', responsavel: ANA.email });
        await repo.atualizarProspeccao(p.id, { estado: 'encerrado', motivo_fim: 'pediu-parar' });
        m.faltam(20);
        assert.equal(await m.servico.tique(), 0);
        assert.equal(m.enviados.length, 0);
      });

      test('falha de envio devolve a reserva e tenta de novo no minuto seguinte (no máximo 3 vezes); número sem WhatsApp é dispensado', async () => {
        const m = await montar(ctx);
        const lead = await novoLead(repo, { whatsapp: '5511966660006' });
        const r = await novoRetorno(repo, lead);
        m.estado.falhas = 2;
        m.faltam(25);
        assert.equal(await m.servico.tique(), 0, '1ª tentativa falha');
        assert.equal((await repo.obterRetorno(r.id)).cliente_avisado_em, null, 'a reserva voltou');
        assert.equal(await m.servico.tique(), 0, 'ainda dentro do minuto de espera');
        m.faltam(23.9);
        assert.equal(await m.servico.tique(), 0, '2ª falha');
        m.faltam(21);
        assert.equal(await m.servico.tique(), 1, '3ª tentativa sai');
        const sem = await novoLead(repo, { whatsapp: '5511966660007' });
        const r2 = await novoRetorno(repo, sem);
        m.estado.erro = new ErroHttp(422, 'SEM_WHATSAPP', 'Este número não tem WhatsApp.');
        m.faltam(20);
        assert.equal(await m.servico.tique(), 0);
        assert.ok((await repo.obterRetorno(r2.id)).cliente_avisado_em, 'fica marcado: repetir não adianta');
      });

      test('remarcar o retorno zera o aviso (o novo horário também é avisado); trocar só a nota não', async () => {
        const m = await montar(ctx);
        const lead = await novoLead(repo, { whatsapp: '5511966660008' });
        const r = await novoRetorno(repo, lead);
        m.faltam(20);
        assert.equal(await m.servico.tique(), 1);
        await m.crm.editarRetorno(ANA, r.id, { nota: 'só a nota' });
        assert.ok((await repo.obterRetorno(r.id)).cliente_avisado_em, 'mudar a nota não reavisa');
        await m.crm.editarRetorno(ANA, r.id, { data: '2026-12-11', hora: '15:00' });
        assert.equal((await repo.obterRetorno(r.id)).cliente_avisado_em, null, 'novo horário: o aviso vale de novo');
        m.relogio.t = new Date(Date.parse('2026-12-11T18:00:00Z') - 20 * MIN);
        const antes = m.enviados.length;
        assert.equal(await m.servico.tique(), 1);
        assert.equal(m.enviados.length, antes + 1);
      });

      test('anota no cartão do cliente que ele foi avisado', async () => {
        const m = await montar(ctx);
        const lead = await novoLead(repo, { whatsapp: '5511966660009' });
        await novoRetorno(repo, lead);
        m.faltam(20);
        await m.servico.tique();
        assert.ok((await repo.obterLead(lead.id)).historico.some((h) => /Avisou o cliente pelo WhatsApp/.test(h.texto) && h.por === 'Atendimento automático (WhatsApp)'));
      });
    });

    describe('fases do retorno: perdido e cliente sumiu', () => {
      const fase = async (m, retornoId) => {
        const lista = (await m.crm.retornos(ANA)).retornos;
        return lista.find((r) => r.id === retornoId);
      };
      const ligacao = async (lead, status, quando) => {
        const antes = ctx.relogio.t;
        ctx.relogio.t = new Date(quando);
        const l = await repo.criarLigacao({ leadId: lead.id, numero: '+5511955554444', nome: 'x', membroEmail: ANA.email, membroNome: 'Ana' });
        ctx.relogio.t = antes;
        await ctx.fixarLigacao(l.id, quando);
        if (status !== 'preparada') {
          await repo.iniciarLigacao(l.id, { callSid: `CA${String(++seq).padStart(32, '0')}`, em: quando });
          await repo.atualizarLigacao(l.id, { status, encerrada_em: quando });
        }
        return l;
      };

      test('hoje (roxo) → em breve (amarelo) → atrasado → perdido, só com o passar do tempo e sem ninguém mexer', async () => {
        const m = await montar(ctx);
        const lead = await novoLead(repo);
        const r = await novoRetorno(repo, lead);
        m.faltam(180);
        assert.equal((await fase(m, r.id)).situacao, 'hoje');
        m.faltam(61);
        assert.equal((await fase(m, r.id)).situacao, 'hoje');
        m.faltam(60);
        assert.equal((await fase(m, r.id)).situacao, 'em-breve');
        m.faltam(-10);
        assert.equal((await fase(m, r.id)).situacao, 'atrasado', 'passou há 10 min: ainda dá tempo');
        m.faltam(-31);
        const perdido = await fase(m, r.id);
        assert.equal(perdido.situacao, 'perdido');
        assert.equal(perdido.tentativa, null);
        const painel = await m.crm.painel(ANA);
        assert.equal(painel.leads.find((l) => l.id === lead.id).proximoRetorno.situacao, 'perdido');
        assert.ok(painel.retornos.meusAtrasados >= 1, 'perdido entra no aviso de "atrasados"');
      });

      test('ligaram e o cliente não atendeu (sem resposta, ocupado ou cancelada) = "cliente sumiu", mesmo logo depois do horário', async () => {
        for (const status of ['nao-atendida', 'ocupado', 'cancelada']) {
          const m = await montar(ctx);
          const lead = await novoLead(repo);
          const r = await novoRetorno(repo, lead);
          m.faltam(-5);
          await ligacao(lead, status, m.hora());
          const x = await fase(m, r.id);
          assert.equal(x.situacao, 'sumiu', status);
          assert.equal(x.tentativa, 'sem-resposta');
        }
      });

      test('sumiu vale também mais tarde (não vira "perdido"); atendida = só falta concluir; falha técnica não é contato', async () => {
        const m = await montar(ctx);
        const sumiu = await novoLead(repo);
        const rs = await novoRetorno(repo, sumiu);
        const falou = await novoLead(repo);
        const rf = await novoRetorno(repo, falou);
        const tecnica = await novoLead(repo);
        const rt = await novoRetorno(repo, tecnica);
        const nunca = await novoLead(repo);
        const rn = await novoRetorno(repo, nunca);
        m.faltam(-2);
        await ligacao(sumiu, 'nao-atendida', m.hora());
        await ligacao(falou, 'nao-atendida', m.hora());
        await ligacao(falou, 'atendida', m.hora());
        await ligacao(tecnica, 'falhou', m.hora());
        await ligacao(nunca, 'preparada', m.hora());
        m.faltam(-120);
        assert.equal((await fase(m, rs.id)).situacao, 'sumiu');
        assert.equal((await fase(m, rf.id)).situacao, 'atrasado', 'falaram com ele: concluir o retorno é com a equipe');
        assert.equal((await fase(m, rt.id)).situacao, 'perdido', 'falha técnica da operadora não conta como tentativa');
        assert.equal((await fase(m, rn.id)).situacao, 'perdido', 'preparada (nunca discou) não conta');
      });

      test('ligação de OUTRO cliente ou de muito antes do horário não conta; concluir (ou reagendar) tira o retorno de "perdido/sumiu"', async () => {
        const m = await montar(ctx);
        const lead = await novoLead(repo);
        const outro = await novoLead(repo);
        const r = await novoRetorno(repo, lead);
        m.faltam(-90);
        await ligacao(outro, 'nao-atendida', m.hora());
        const cedo = new Date(+HORARIO - 2 * 3_600_000);
        await ligacao(lead, 'nao-atendida', cedo); // 2 h antes do horário: era de outro assunto
        assert.equal((await fase(m, r.id)).situacao, 'perdido');
        await m.crm.concluirRetorno(ANA, r.id, { feito: true });
        assert.equal((await m.crm.detalhe(lead.id)).retornos[0].situacao, 'feito');
      });

      test('o cartão do cliente (detalhe) e o aviso "hora de ligar" trazem a mesma fase', async () => {
        const m = await montar(ctx);
        const lead = await novoLead(repo);
        const r = await novoRetorno(repo, lead);
        m.faltam(-3);
        await ligacao(lead, 'ocupado', m.hora());
        assert.equal((await m.crm.detalhe(lead.id)).retornos.find((x) => x.id === r.id).situacao, 'sumiu');
        assert.equal((await m.crm.retornosDevidos(ANA)).retornos.find((x) => x.id === r.id).situacao, 'sumiu');
      });
    });
  });
}

bateria('memória', async () => {
  const relogio = { t: new Date(+HORARIO - 60 * MIN) };
  return { relogio, repo: criarRepoMemoria({ relogio: () => new Date(relogio.t) }), fixarLigacao: async () => {} };
});
bateria('Postgres, como o usuário limitado caju_app', async () => {
  const db = new PGlite();
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
  const pasta = new URL('../supabase/migrations/', import.meta.url);
  for (const f of readdirSync(pasta).filter((x) => x.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, pasta), 'utf8'));
  await db.exec('set role caju_app');
  const relogio = { t: new Date(+HORARIO - 60 * MIN) };
  // no Postgres quem carimba a hora é o banco: para o teste "viajar no tempo", acertamos a hora da ligação depois de criar
  const fixarLigacao = (id, quando) => db.query('update public.caju_ligacoes set criado_em = $2 where id = $1', [id, new Date(quando).toISOString()]);
  return { relogio, repo: criarRepoPostgres(db), fixarLigacao, fechar: () => db.close() };
});
