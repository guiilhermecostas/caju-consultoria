// Overview/desempenho: as duas leituras novas do repositório (vendas com quem registrou, reuniões por data) devolvem o mesmo
// na memória e no Postgres real (como o usuário limitado caju_app).
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { criarRepoMemoria } from '../server/repo/memoria.js';
import { criarRepoPostgres } from '../server/repo/postgres.js';

const pasta = new URL('../supabase/migrations/', import.meta.url);
const arquivos = readdirSync(pasta).filter((x) => x.endsWith('.sql')).sort();

function suite(nome, criar) {
  describe(`repositório: desempenho (${nome})`, () => {
    let ctx;
    let repo;
    before(async () => {
      ctx = await criar();
      repo = ctx.repo;
    });
    after(() => ctx.fechar?.());

    test('vendas: lead, valor em número, quem registrou (nome) e o instante em ISO', async () => {
      const lead = await repo.criarLead({ chave: 'desemp-1', nome: 'Oficina', whatsapp: '5511988887777' });
      await repo.criarVenda({ leadId: lead.id, valorCentavos: 150_000, forma: 'pix', vendidoEm: '2026-12-10', criadoPor: 'Ana Souza', parcelas: [{ valorCentavos: 150_000, vencimento: '2026-12-20' }] });
      const v = await repo.desempenhoVendas();
      assert.equal(v.length, 1);
      assert.equal(v[0].lead_id, lead.id);
      assert.strictEqual(v[0].valor_centavos, 150_000);
      assert.equal(v[0].criado_por, 'Ana Souza');
      assert.match(v[0].criado_em, /^\d{4}-\d\d-\d\dT.*Z$/);
      assert.deepEqual(Object.keys(v[0]).sort(), ['criado_em', 'criado_por', 'lead_id', 'valor_centavos'], 'só o necessário (nada de parcelas)');
    });

    test('reuniões: as criadas OU que começam depois de `desde`; só id, situação, origem e instantes', async () => {
      const futuro = new Date(Date.now() + 5 * 86_400_000);
      futuro.setUTCHours(13, 0, 0, 0);
      const fim = new Date(+futuro + 30 * 60_000);
      const a = await repo.criarAgendamento({ inicio: futuro.toISOString(), fim: fim.toISOString(), nome: 'Zeca', empresa: 'Barbearia', instagram: 'zeca', equipe: '2-5', faturamento: '10k-30k', dor: 'Preciso de clientes novos agora', email: 'zeca@exemplo.com', whatsapp: '5511988887777', interesse: null, sala: 'a'.repeat(43), origem: 'site' });
      const antes = await repo.desempenhoAgendamentos({ desde: new Date(Date.now() - 86_400_000) });
      assert.ok(antes.some((x) => x.id === a.id));
      const linha = antes.find((x) => x.id === a.id);
      assert.deepEqual(Object.keys(linha).sort(), ['criado_em', 'id', 'inicio', 'origem', 'status']);
      assert.equal(linha.status, 'confirmado');
      assert.match(linha.inicio, /Z$/);
      const depois = await repo.desempenhoAgendamentos({ desde: new Date(Date.now() + 30 * 86_400_000) });
      assert.ok(!depois.some((x) => x.id === a.id), 'nem criada nem iniciada depois de `desde`');
    });
  });
}

suite('memória', async () => ({ repo: criarRepoMemoria() }));
suite('Postgres, como o usuário limitado caju_app', async () => {
  const db = new PGlite();
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
  for (const f of arquivos) await db.exec(readFileSync(new URL(f, pasta), 'utf8'));
  await db.exec('set role caju_app');
  return { repo: criarRepoPostgres(db), fechar: () => db.close() };
});
