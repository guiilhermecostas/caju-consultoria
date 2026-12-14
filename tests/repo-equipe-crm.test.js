// Mesma bateria para os dois repositórios (memória e Postgres real via PGlite + migrações 0001 a 0007):
// equipe convidada, leads do CRM, comentários, arquivos, etiquetas e checklists.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { criarRepoMemoria } from '../server/repo/memoria.js';
import { criarRepoPostgres } from '../server/repo/postgres.js';

const sql = (f) => readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), 'utf8');
const lead = (extra = {}) => ({ chave: `wa:5511${Math.floor(Math.random() * 1e9)}`, nome: 'Barbearia do Zé', ...extra });

function suite(nome, criar) {
  describe(`repositório ${nome}: equipe e CRM`, () => {
    let repo;
    let fechar;
    before(async () => ({ repo, fechar } = await criar()));
    after(() => fechar?.());

    test('membros: cria, não repete e-mail, lê, edita, registra acesso e remove', async () => {
      const m = await repo.criarMembro({ email: 'ana@x.com', nome: 'Ana', papel: 'membro', funcao: 'sdr', permissoes: ['sdr', 'crm'], convidadoPor: 'dono@x.com' });
      assert.ok(m.id);
      assert.equal(m.ativo, true);
      assert.deepEqual(m.permissoes, ['sdr', 'crm']);
      assert.equal(await repo.criarMembro({ email: 'ana@x.com', nome: 'Outra', papel: 'membro', funcao: 'sdr', permissoes: [] }), null, 'e-mail repetido');
      assert.equal((await repo.obterMembroPorEmail('ana@x.com')).id, m.id);
      assert.equal(await repo.obterMembroPorEmail('ninguem@x.com'), null);
      assert.equal(await repo.contarMembros(), 1);
      const e = await repo.atualizarMembro(m.id, { nome: 'Ana Souza', permissoes: ['crm'], ativo: false });
      assert.equal(e.nome, 'Ana Souza');
      assert.equal(e.ativo, false);
      assert.deepEqual(e.permissoes, ['crm']);
      assert.equal(await repo.atualizarMembro('00000000-0000-4000-8000-000000000000', { nome: 'x' }), null);
      await repo.registrarAcesso('ana@x.com', new Date());
      assert.ok((await repo.obterMembro(m.id)).ultimo_acesso);
      await repo.criarSessao({ tokenHash: 'sess-ana', email: 'ana@x.com', expiraEm: new Date(Date.now() + 60_000) });
      await repo.removerSessoesDoEmail('ana@x.com');
      assert.equal(await repo.obterSessao('sess-ana', new Date()), null);
      assert.equal((await repo.listarMembros()).length, 1);
      assert.equal((await repo.removerMembro(m.id)).email, 'ana@x.com');
      assert.equal(await repo.removerMembro(m.id), null);
    });

    test('leads: cria com padrões, não repete chave, atualiza só campos permitidos, ordena, conta e remove', async () => {
      const a = await repo.criarLead(lead({ chave: 'wa:551111111111', whatsapp: '551111111111', socios: [{ nome: 'Zé', qualificacao: 'Sócio' }], seguidores: 1200, cnpj: '11444777000161' }));
      assert.equal(a.etapa, 'primeiro-contato');
      assert.equal(a.origem, 'sdr');
      assert.equal(a.notas, '');
      assert.deepEqual(a.socios, [{ nome: 'Zé', qualificacao: 'Sócio' }]);
      assert.deepEqual(a.historico, []);
      assert.equal(a.email ?? null, null, 'e-mail começa vazio');
      assert.equal((await repo.atualizarLead(a.id, { email: 'contato@empresa.com.br' })).email, 'contato@empresa.com.br');
      assert.equal((await repo.atualizarLead(a.id, { email: null })).email, null, 'e-mail pode ser limpo');
      assert.equal(await repo.criarLead(lead({ chave: 'wa:551111111111' })), null, 'mesma chave = mesmo contato');
      assert.equal((await repo.obterLeadPorChave('wa:551111111111')).id, a.id);
      const b = await repo.criarLead(lead({ chave: 'ig:fulano', origem: 'manual', etapa: 'lead-quente', ordem: 5 }));
      const c = await repo.atualizarLead(a.id, { etapa: 'vendido', ordem: 1, notas: 'ligar amanhã', abordado_em: new Date('2030-01-01T10:00:00Z'), historico: [{ em: 'x', texto: 'y' }], id: 'tentativa-de-trocar-id', chave: 'wa:hack' });
      assert.equal(c.etapa, 'vendido');
      assert.equal(c.id, a.id, 'id não muda');
      assert.equal(c.chave, 'wa:551111111111', 'chave não muda');
      assert.equal(c.notas, 'ligar amanhã');
      assert.equal(new Date(c.abordado_em).toISOString(), '2030-01-01T10:00:00.000Z');
      assert.equal(c.historico.length, 1);
      assert.deepEqual((await repo.listarLeads()).map((x) => x.id), [a.id, b.id], 'ordenado por ordem');
      assert.equal(await repo.contarAbordagens(new Date('2029-12-31T00:00:00Z')), 1);
      assert.equal(await repo.contarAbordagens(new Date('2030-01-02T00:00:00Z')), 0);
      assert.equal(await repo.atualizarLead('00000000-0000-4000-8000-000000000000', { notas: 'x' }), null);
      await assert.rejects(repo.atualizarLead(a.id, { etapa: 'inventada' }), 'o banco recusa etapa fora da lista');
      assert.equal(await repo.removerLead(b.id), true);
      assert.equal(await repo.removerLead(b.id), false);
      assert.equal(await repo.contarLeads(), 1);
    });

    test('comentários e arquivos: criam, listam sem o conteúdo, entregam o conteúdo e somem com o lead', async () => {
      const l = await repo.criarLead(lead());
      const c1 = await repo.criarComentario({ leadId: l.id, autorEmail: 'a@x.com', autorNome: 'Ana', texto: 'Quer proposta até sexta.' });
      await repo.criarComentario({ leadId: l.id, autorEmail: 'b@x.com', autorNome: 'Beto', texto: 'Retornei.' });
      assert.equal(await repo.criarComentario({ leadId: '00000000-0000-4000-8000-000000000000', autorEmail: 'a@x.com', autorNome: 'Ana', texto: 'x' }), null, 'lead inexistente');
      assert.deepEqual((await repo.listarComentarios(l.id)).map((x) => x.autor_nome), ['Ana', 'Beto']);
      assert.equal((await repo.obterComentario(c1.id)).texto, 'Quer proposta até sexta.');

      const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 1, 2, 3]);
      const arq = await repo.criarArquivo({ leadId: l.id, nome: 'proposta.pdf', tipo: 'application/pdf', conteudo: bytes, enviadoPor: 'Ana' });
      assert.equal(arq.tamanho, bytes.length);
      assert.equal('conteudo' in arq, false, 'a resposta de criar não carrega o arquivo');
      const lista = await repo.listarArquivos(l.id);
      assert.equal(lista.length, 1);
      assert.equal('conteudo' in lista[0], false, 'a listagem não carrega o arquivo');
      const lido = await repo.obterArquivo(arq.id);
      assert.deepEqual([...lido.conteudo], [...bytes]);
      assert.equal(lido.tipo, 'application/pdf');
      assert.equal(await repo.criarArquivo({ leadId: '00000000-0000-4000-8000-000000000000', nome: 'x.pdf', tipo: 'application/pdf', conteudo: bytes, enviadoPor: 'Ana' }), null);
      assert.deepEqual((await repo.contagensPorLead())[l.id], { comentarios: 2, arquivos: 1 });
      assert.equal(await repo.removerComentario(c1.id), true);
      assert.equal(await repo.removerArquivo(arq.id), true);

      const outro = await repo.criarArquivo({ leadId: l.id, nome: 'b.pdf', tipo: 'application/pdf', conteudo: bytes, enviadoPor: 'Ana' });
      await repo.removerLead(l.id);
      assert.equal(await repo.obterArquivo(outro.id), null, 'arquivo some junto com o lead');
      assert.deepEqual(await repo.listarComentarios(l.id), []);
    });

    test('etiquetas: nome único (sem diferenciar maiúsculas), vínculo com leads, renomear, apagar limpa os vínculos', async () => {
      const l1 = await repo.criarLead(lead());
      const l2 = await repo.criarLead(lead());
      const entregue = await repo.criarEtiqueta({ nome: 'Entregue', cor: 'verde' });
      const aguardando = await repo.criarEtiqueta({ nome: 'Aguardando entrega', cor: 'amarelo' });
      assert.equal(await repo.criarEtiqueta({ nome: 'entregue', cor: 'azul' }), null, 'nome repetido');
      assert.deepEqual((await repo.listarEtiquetas()).map((e) => e.nome), ['Aguardando entrega', 'Entregue']);
      assert.deepEqual(await repo.definirEtiquetasDoLead(l1.id, [entregue.id, entregue.id, '00000000-0000-4000-8000-000000000000']), [entregue.id], 'ignora duplicado e inexistente');
      await repo.definirEtiquetasDoLead(l2.id, [entregue.id, aguardando.id]);
      assert.equal(await repo.definirEtiquetasDoLead('00000000-0000-4000-8000-000000000000', [entregue.id]), null);
      const mapa = await repo.etiquetasPorLead();
      assert.deepEqual(mapa[l1.id], [entregue.id]);
      assert.deepEqual([...mapa[l2.id]].sort(), [entregue.id, aguardando.id].sort());
      await repo.definirEtiquetasDoLead(l2.id, []);
      assert.equal((await repo.etiquetasPorLead())[l2.id], undefined);
      assert.equal((await repo.atualizarEtiqueta(entregue.id, { cor: 'azul' })).cor, 'azul');
      assert.equal(await repo.atualizarEtiqueta(entregue.id, { nome: 'AGUARDANDO ENTREGA' }), 'repetida');
      assert.equal((await repo.atualizarEtiqueta(entregue.id, { nome: 'Entregue ao cliente' })).nome, 'Entregue ao cliente');
      assert.equal(await repo.atualizarEtiqueta('00000000-0000-4000-8000-000000000000', { cor: 'azul' }), null);
      assert.equal(await repo.removerEtiqueta(entregue.id), true);
      assert.equal((await repo.etiquetasPorLead())[l1.id], undefined, 'apagar a etiqueta limpa os vínculos');
      assert.equal(await repo.removerEtiqueta(entregue.id), false);
    });

    test('checklists: criam, recebem tarefas, marcam feito, contam e somem em cascata', async () => {
      const l = await repo.criarLead(lead());
      const c = await repo.criarChecklist({ leadId: l.id, titulo: 'Antes da venda' });
      assert.deepEqual(c.itens, []);
      assert.equal(await repo.criarChecklist({ leadId: '00000000-0000-4000-8000-000000000000', titulo: 'x' }), null);
      const t1 = await repo.criarTarefa({ checklistId: c.id, texto: 'Enviar proposta' });
      const t2 = await repo.criarTarefa({ checklistId: c.id, texto: 'Marcar reunião' });
      assert.equal(t1.feito, false);
      assert.equal(await repo.criarTarefa({ checklistId: '00000000-0000-4000-8000-000000000000', texto: 'x' }), null);
      assert.equal(await repo.contarChecklists(l.id), 1);
      assert.equal(await repo.contarTarefas(c.id), 2);
      const feita = await repo.atualizarTarefa(t1.id, { feito: true, feito_por: 'Ana', feito_em: new Date('2030-01-01T10:00:00Z') });
      assert.equal(feita.feito, true);
      assert.equal(feita.feito_por, 'Ana');
      assert.equal(new Date(feita.feito_em).toISOString(), '2030-01-01T10:00:00.000Z');
      assert.equal((await repo.obterTarefa(t2.id)).lead_id, l.id);
      assert.equal((await repo.atualizarChecklist(c.id, { titulo: 'Pós-venda' })).titulo, 'Pós-venda');
      const lido = (await repo.listarChecklists(l.id))[0];
      assert.deepEqual(lido.itens.map((i) => i.texto), ['Enviar proposta', 'Marcar reunião']);
      assert.deepEqual((await repo.contagensPorLead())[l.id], { comentarios: 0, arquivos: 0, tarefas: 2, tarefasFeitas: 1 });
      assert.equal(await repo.removerTarefa(t2.id), true);
      assert.equal(await repo.removerTarefa(t2.id), false);
      await repo.removerLead(l.id);
      assert.equal(await repo.obterChecklist(c.id), null, 'checklist some com o lead');
      assert.equal(await repo.obterTarefa(t1.id), null, 'tarefa some com o lead');
    });

    test('vendas: venda e parcelas entram juntas, datas ficam como texto, pagar parcela, cascata', async () => {
      const l = await repo.criarLead(lead());
      const v = await repo.criarVenda({
        leadId: l.id,
        descricao: 'Site + consultoria',
        valorCentavos: 300_000,
        forma: 'pix',
        vendidoEm: '2030-01-31',
        criadoPor: 'Ana',
        parcelas: [
          { valorCentavos: 100_000, vencimento: '2030-01-31' },
          { valorCentavos: 100_000, vencimento: '2030-02-28' },
          { valorCentavos: 100_000, vencimento: '2030-03-31' },
        ],
      });
      assert.equal(v.valor_centavos, 300_000);
      assert.equal(v.vendido_em, '2030-01-31', 'data sem fuso: não pode andar um dia');
      assert.deepEqual(v.parcelas.map((p) => [p.numero, p.vencimento, p.pago_em]), [[1, '2030-01-31', null], [2, '2030-02-28', null], [3, '2030-03-31', null]]);
      assert.equal(await repo.criarVenda({ leadId: '00000000-0000-4000-8000-000000000000', valorCentavos: 1, forma: 'pix', vendidoEm: '2030-01-01', criadoPor: 'x', parcelas: [{ valorCentavos: 1, vencimento: '2030-01-01' }] }), null);
      await assert.rejects(repo.criarVenda({ leadId: l.id, valorCentavos: 1, forma: 'bitcoin', vendidoEm: '2030-01-01', criadoPor: 'x', parcelas: [{ valorCentavos: 1, vencimento: '2030-01-01' }] }), 'forma fora da lista');
      assert.equal(await repo.contarVendas(l.id), 1, 'venda recusada não deixa rastro');
      const p = await repo.atualizarParcela(v.parcelas[0].id, { pagoEm: '2030-02-01' });
      assert.equal(p.pago_em, '2030-02-01');
      assert.equal(p.lead_id, l.id);
      assert.equal((await repo.obterParcela(v.parcelas[1].id)).venda_id, v.id);
      assert.equal((await repo.atualizarParcela(v.parcelas[0].id, { pagoEm: null })).pago_em, null);
      assert.equal(await repo.atualizarParcela('00000000-0000-4000-8000-000000000000', { pagoEm: null }), null);
      assert.equal((await repo.listarVendas(l.id))[0].parcelas.length, 3);
      assert.ok((await repo.listarVendasComParcelas()).some((x) => x.id === v.id));
      assert.equal(await repo.removerVenda(v.id), true);
      assert.equal(await repo.obterVenda(v.id), null);
      const v2 = await repo.criarVenda({ leadId: l.id, valorCentavos: 5000, forma: 'dinheiro', vendidoEm: '2030-01-01', criadoPor: 'x', parcelas: [{ valorCentavos: 5000, vencimento: '2030-01-01' }] });
      await repo.removerLead(l.id);
      assert.equal(await repo.obterParcela(v2.parcelas[0].id), null, 'parcela some com o lead');
    });
  });
}

suite('em memória', async () => ({ repo: criarRepoMemoria() }));

suite('Postgres (migrações 0001 a 0007)', async () => {
  const db = new PGlite();
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
  for (const arquivo of readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter((f) => f.endsWith('.sql')).sort()) await db.exec(sql(arquivo));
  await db.exec(sql('0007_equipe_crm.sql')); // idempotente: rodar de novo não pode falhar nem duplicar
  await db.exec('set role caju_app'); // roda COMO o usuário limitado, igual em produção
  return { repo: criarRepoPostgres(db), fechar: () => db.close() };
});

describe('migração 0007 no Postgres: o que o banco garante sozinho', () => {
  let db;
  before(async () => {
    db = new PGlite();
    await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
    await db.exec(`create table public.accounts (id int primary key, saldo numeric); insert into public.accounts values (1, 100);`); // "outro sistema"
    for (const arquivo of readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter((f) => f.endsWith('.sql')).sort()) await db.exec(sql(arquivo));
    await db.exec('set role caju_app');
  });
  after(() => db.close());
  const codigo = (p) => p.then(() => null, (e) => e.code);

  test('constraints recusam dados fora do padrão', async () => {
    assert.equal(await codigo(db.query(`insert into caju_membros (email, nome, papel, funcao) values ('A@X.COM', 'a', 'membro', 'sdr')`)), '23514', 'e-mail só em minúsculas');
    assert.equal(await codigo(db.query(`insert into caju_membros (email, nome, papel, funcao) values ('a@x.com', 'a', 'superuser', 'sdr')`)), '23514');
    assert.equal(await codigo(db.query(`insert into caju_membros (email, nome, papel, funcao, permissoes) values ('a@x.com', 'a', 'membro', 'sdr', array['reunioes','hackear'])`)), '23514');
    assert.equal(await codigo(db.query(`insert into caju_crm_leads (chave, nome, whatsapp) values ('wa:1', 'x', '12ab')`)), '23514');
    assert.equal(await codigo(db.query(`insert into caju_crm_leads (chave, nome, instagram) values ('ig:1', 'x', 'com espaço')`)), '23514');
    assert.equal(await codigo(db.query(`insert into caju_crm_etiquetas (nome, cor) values ('x', 'rgb(0,0,0)')`)), '23514', 'cor só da lista fixa');
    assert.equal(await codigo(db.query(`insert into caju_crm_leads (chave, nome, notas) values ('nt:1', 'x', repeat('a', 4001))`)), '23514');
    for (const ruim of ['sem-arroba', 'a@b', 'com espaco@x.com', '5511900000000@whatsapp.invalid']) assert.equal(await codigo(db.query(`insert into caju_crm_leads (chave, nome, email) values ('em:${ruim.length}', 'x', $1)`, [ruim])), '23514', `e-mail recusado pelo banco: ${ruim}`);
    assert.equal(await codigo(db.query(`insert into caju_crm_leads (chave, nome, email) values ('em:ok', 'x', 'contato@empresa.com.br')`)), null);
    assert.equal(await codigo(db.query(`insert into caju_crm_leads (chave, nome, email) values ('em:nulo', 'x', null)`)), null, 'e-mail é opcional');
  });

  test('arquivo: tamanho precisa bater com o conteúdo e respeitar 5 MB', async () => {
    const l = (await db.query(`insert into caju_crm_leads (chave, nome) values ('nm:arq', 'x') returning id`)).rows[0].id;
    assert.equal(await codigo(db.query(`insert into caju_crm_arquivos (lead_id, nome, tipo, tamanho, conteudo, enviado_por) values ($1, 'a.txt', 'text/plain', 99, 'abc'::bytea, 'x')`, [l])), '23514');
    assert.equal(await codigo(db.query(`insert into caju_crm_arquivos (lead_id, nome, tipo, tamanho, conteudo, enviado_por) values ($1, 'a.txt', 'text/plain', 3, 'abc'::bytea, 'x')`, [l])), null);
  });

  test('caju_app não alcança tabelas de outro sistema e a migração não mexeu nelas', async () => {
    assert.equal(await codigo(db.query('select * from public.accounts')), '42501');
    assert.equal(await codigo(db.query('alter table public.caju_membros add column x int')), '42501');
    await db.exec('reset role');
    assert.equal((await db.query('select saldo from public.accounts')).rows[0].saldo, '100');
  });
});
