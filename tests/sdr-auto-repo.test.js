// Modo SDR da SDR IA: o repositório (memória e Postgres real, como o usuário limitado caju_app) e a migração 0022.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { IDS_MOTIVOS_DESCARTE } from '../shared/sdr-auto.js';
import { criarRepoMemoria } from '../server/repo/memoria.js';
import { criarRepoPostgres } from '../server/repo/postgres.js';

const pausa = (ms = 8) => new Promise((r) => setTimeout(r, ms));
const EMPRESA = (n) => ({ nome: `Barbearia ${n}`, instagram: { usuario: `barbearia${n}` }, whatsapp: { numero: `5511988880${String(n).padStart(3, '0')}` } });
const CHAVE = (n) => `5511988880${String(n).padStart(3, '0')}`;

function suite(nome, criar) {
  describe(`modo SDR · repositório · ${nome}`, () => {
    let repo;
    let fechar;
    before(async () => ({ repo, fechar } = await criar()));
    after(() => fechar?.());

    test('configuração: começa DESLIGADA e vazia; salvar muda só os campos pedidos e guarda os filtros', async () => {
      const c0 = await repo.obterSdrAuto();
      assert.deepEqual([c0.ligado, c0.segmento, c0.regiao, c0.filtros, c0.responsavel_email, c0.proximo_em], [false, '', '', {}, null, null]);
      const filtros = { site: 'sem', seguidores: { min: 1000, max: 10000, semNumero: true }, avaliacoes: { min: null, max: null, semNumero: false } };
      const c1 = await repo.salvarSdrAuto({ ligado: true, segmento: 'Barbearia', regiao: 'Tatuapé, São Paulo', filtros, responsavel_email: 'ana@exemplo.com', proximo_em: '2026-12-10T15:00:00Z' });
      assert.deepEqual([c1.ligado, c1.segmento, c1.regiao, c1.filtros, c1.responsavel_email], [true, 'Barbearia', 'Tatuapé, São Paulo', filtros, 'ana@exemplo.com']);
      assert.equal(new Date(c1.proximo_em).toISOString(), '2026-12-10T15:00:00.000Z');
      const c2 = await repo.salvarSdrAuto({ ligado: false });
      assert.deepEqual([c2.ligado, c2.segmento, c2.filtros], [false, 'Barbearia', filtros], 'o resto continua como estava');
      const c3 = await repo.salvarSdrAuto({ id: 7, hacker: 'x', segmento: 'Pet shop' });
      assert.deepEqual([c3.segmento, c3.id], ['Pet shop', 1], 'só colunas permitidas; a linha é uma só');
    });

    test('fila: a empresa entra uma vez; descartada libera um novo registro, mas continua registrada', async () => {
      const a = await repo.criarItemSdrAuto({ chave: CHAVE(1), nome: 'Barbearia 1', empresa: EMPRESA(1), nicho: 'Barbearia', regiao: 'Tatuapé' });
      assert.deepEqual([a.estado, a.motivo, a.tentativas, a.site_url, a.link_codigo, a.prospeccao_id], ['espera', null, 0, null, null, null]);
      assert.deepEqual(a.empresa, EMPRESA(1), 'o cartão volta como foi guardado');
      assert.equal(await repo.criarItemSdrAuto({ chave: CHAVE(1), nome: 'Barbearia 1 de novo', empresa: EMPRESA(1) }), null, 'nunca duas vezes ao mesmo tempo');
      await repo.atualizarItemSdrAuto(a.id, { estado: 'descartada', motivo: 'no-crm' });
      const b = await repo.criarItemSdrAuto({ chave: CHAVE(1), nome: 'Barbearia 1', empresa: EMPRESA(1) });
      assert.ok(b, 'descartada não trava o número para sempre');
      assert.notEqual(b.id, a.id);
      assert.deepEqual(await repo.chavesJaNaFilaSdrAuto([CHAVE(1), CHAVE(99)]), [CHAVE(1)], 'quem já passou pela fila (mesmo descartada) é lembrado, sem repetir');
      assert.deepEqual(await repo.chavesJaNaFilaSdrAuto([]), []);
      assert.equal((await repo.obterItemSdrAuto(a.id)).motivo, 'no-crm');
      assert.equal(await repo.obterItemSdrAuto('00000000-0000-4000-8000-000000000000'), null);
    });

    test('fila: atualizar só mexe nas colunas permitidas; reservar é atômico; listas na ordem certa; contagem do dia', async () => {
      await pausa();
      const x = await repo.criarItemSdrAuto({ chave: CHAVE(2), nome: 'Barbearia 2', empresa: EMPRESA(2) });
      await pausa();
      const y = await repo.criarItemSdrAuto({ chave: CHAVE(3), nome: 'Barbearia 3', empresa: EMPRESA(3) });
      const r1 = await repo.reservarItemSdrAuto(x.id, ['espera'], 'criando');
      assert.equal(r1.estado, 'criando');
      assert.equal(await repo.reservarItemSdrAuto(x.id, ['espera'], 'criando'), null, 'a segunda rodada perde: ninguém cria o site duas vezes');
      assert.equal(await repo.reservarItemSdrAuto('00000000-0000-4000-8000-000000000000', ['espera'], 'criando'), null);
      const pronto = await repo.atualizarItemSdrAuto(x.id, { estado: 'site-pronto', site_slug: 'barbearia-2-abc', site_url: 'https://barbearia-2-abc.vercel.app', link_codigo: 'aB3dE5gH', tentativas: 1, chave: 'hacker', id: 'x', nome: 'Outro' });
      assert.deepEqual([pronto.estado, pronto.site_url, pronto.link_codigo, pronto.tentativas, pronto.chave, pronto.nome], ['site-pronto', 'https://barbearia-2-abc.vercel.app', 'aB3dE5gH', 1, CHAVE(2), 'Barbearia 2']);
      assert.deepEqual((await repo.listarFilaSdrAuto({ estados: ['espera'] })).map((i) => i.nome), ['Barbearia 1', 'Barbearia 3'], 'do mais antigo ao mais novo');
      assert.deepEqual((await repo.listarFilaSdrAuto({ estados: ['espera', 'site-pronto'], limite: 2 })).length, 2, 'respeita o limite');
      await pausa();
      await repo.atualizarItemSdrAuto(y.id, { estado: 'enviada' });
      assert.equal((await repo.listarRecentesSdrAuto({ limite: 1 }))[0].nome, 'Barbearia 3', 'o que mudou por último vem primeiro');
      const ontem = new Date(Date.now() - 86_400_000).toISOString();
      assert.equal(await repo.contarFilaSdrAutoDesde(ontem, 'enviada'), 1);
      assert.equal(await repo.contarFilaSdrAutoDesde(new Date(Date.now() + 60_000).toISOString(), 'enviada'), 0);
      assert.deepEqual((await repo.nomesRecentesSdrAuto({ limite: 2 })), ['Barbearia 3', 'Barbearia 2']);
    });

    test('links curtos: o código não se repete, abrir sem contar não soma, abrir contando soma e guarda o último clique', async () => {
      assert.equal(await repo.criarLinkCurto({ codigo: 'aB3dE5gH', destino: 'https://barbearia-2-abc.vercel.app' }), true);
      assert.equal(await repo.criarLinkCurto({ codigo: 'aB3dE5gH', destino: 'https://outro.vercel.app' }), false, 'código repetido: quem chama sorteia outro');
      assert.equal(await repo.abrirLinkCurto('aB3dE5gH'), 'https://barbearia-2-abc.vercel.app');
      assert.equal((await repo.linksCurtos(['aB3dE5gH']))[0].cliques, 0);
      assert.equal(await repo.abrirLinkCurto('aB3dE5gH', { contar: true }), 'https://barbearia-2-abc.vercel.app');
      assert.equal(await repo.abrirLinkCurto('aB3dE5gH', { contar: true }), 'https://barbearia-2-abc.vercel.app');
      const [l] = await repo.linksCurtos(['aB3dE5gH', 'naoExiste']);
      assert.deepEqual([l.cliques, l.destino, !!l.ultimo_clique], [2, 'https://barbearia-2-abc.vercel.app', true]);
      assert.equal(await repo.abrirLinkCurto('naoExiste'), null);
      assert.equal(await repo.abrirLinkCurto('naoExiste', { contar: true }), null);
      assert.deepEqual(await repo.linksCurtos([]), []);
    });
  });
}

suite('memória', async () => ({ repo: criarRepoMemoria() }));

async function bancoPostgres() {
  const db = new PGlite();
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;');
  const pasta = new URL('../supabase/migrations/', import.meta.url);
  for (const f of readdirSync(pasta).filter((x) => x.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, pasta), 'utf8'));
  return { db, pasta };
}
suite('Postgres, como o usuário limitado caju_app', async () => {
  const { db } = await bancoPostgres();
  await db.exec('set role caju_app');
  return { repo: criarRepoPostgres(db), fechar: () => db.close() };
});

describe('migração 0022 (Postgres real)', () => {
  let db;
  let pasta;
  before(async () => ({ db, pasta } = await bancoPostgres()));
  after(() => db.close());
  const sql = (texto, ...p) => db.query(texto, p);
  const comoApp = async (fn) => {
    await db.exec('set role caju_app');
    try {
      return await fn();
    } finally {
      await db.exec('reset role');
    }
  };
  const inserir = (chave, estado = 'espera', motivo = null, extra = {}) => comoApp(() => sql(`insert into public.caju_sdrauto_fila (chave, nome, empresa, estado, motivo, site_url, tentativas) values ($1, 'Empresa', '{}'::jsonb, $2, $3, $4, $5)`, chave, estado, motivo, extra.site ?? null, extra.tentativas ?? 0));

  test('é idempotente', async () => {
    const f = readFileSync(new URL('0022_sdr_auto.sql', pasta), 'utf8');
    await db.exec(f);
    await db.exec(f);
  });

  test('a configuração é uma linha só e começa desligada', async () => {
    await comoApp(() => sql(`insert into public.caju_sdrauto_config (id) values (1)`));
    assert.equal((await sql(`select ligado from public.caju_sdrauto_config`)).rows[0].ligado, false);
    await assert.rejects(comoApp(() => sql(`insert into public.caju_sdrauto_config (id) values (2)`)), /caju_sdrauto_unica/);
    await assert.rejects(comoApp(() => sql(`update public.caju_sdrauto_config set segmento = $1`, 'x'.repeat(81))), /caju_sdrauto_textos/);
    await assert.rejects(comoApp(() => sql(`update public.caju_sdrauto_config set regiao = $1`, 'x'.repeat(101))), /caju_sdrauto_textos/);
  });

  test('regras da fila: estado e motivo conhecidos, "descartada" sempre com motivo (e só ela), número válido, site só https, tentativas limitadas', async () => {
    await assert.rejects(inserir('5511911110001', 'voando'), /caju_sdrauto_estado/);
    await assert.rejects(inserir('5511911110001', 'descartada', 'inventado'), /caju_sdrauto_motivo/);
    await assert.rejects(inserir('5511911110001', 'descartada', null), /caju_sdrauto_fim/);
    await assert.rejects(inserir('5511911110001', 'espera', 'no-crm'), /caju_sdrauto_fim/);
    await assert.rejects(inserir('123'), /caju_sdrauto_chave/);
    await assert.rejects(inserir('5511911110001', 'espera', null, { site: 'http://inseguro.example' }), /caju_sdrauto_site/);
    await assert.rejects(inserir('5511911110001', 'espera', null, { site: 'javascript:alert(1)' }), /caju_sdrauto_site/);
    await assert.rejects(inserir('5511911110001', 'espera', null, { tentativas: 21 }), /caju_sdrauto_contagem/);
    await inserir('5511911110001', 'espera', null, { site: 'https://ok.vercel.app' });
    await assert.rejects(inserir('5511911110001'), /duplicate key|unique/, 'a mesma empresa não entra duas vezes');
    await inserir('5511911110001', 'descartada', 'no-crm'); // descartada não trava
  });

  test('a lista de motivos do banco é a mesma do código', async () => {
    const def = (await sql(`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'caju_sdrauto_motivo'`)).rows[0].def;
    for (const m of IDS_MOTIVOS_DESCARTE) assert.ok(def.includes(`'${m}'`), `o banco não conhece o motivo ${m}`);
    assert.equal((def.match(/'[a-z-]+'/g) ?? []).length, IDS_MOTIVOS_DESCARTE.length);
  });

  test('links: código e destino válidos (https, até 300 letras), contador nunca negativo', async () => {
    const ins = (codigo, destino) => comoApp(() => sql(`insert into public.caju_links (codigo, destino) values ($1, $2)`, codigo, destino));
    await assert.rejects(ins('ab', 'https://x.vercel.app'), /caju_links_codigo/);
    await assert.rejects(ins('abc/../def', 'https://x.vercel.app'), /caju_links_codigo/);
    await assert.rejects(ins('abcdefgh', 'http://x.vercel.app'), /caju_links_destino/);
    await assert.rejects(ins('abcdefgh', `https://x.vercel.app/${'a'.repeat(300)}`), /caju_links_destino/);
    await ins('abcdefgh', 'https://x.vercel.app');
    await assert.rejects(ins('abcdefgh', 'https://y.vercel.app'), /duplicate key|unique/);
    await assert.rejects(comoApp(() => sql(`update public.caju_links set cliques = -1`)), /caju_links_cliques/);
  });

  test('o app lê, inclui e atualiza, mas NUNCA apaga (o histórico de quem já foi sugerido fica); anon e authenticated não enxergam nada (RLS)', async () => {
    await comoApp(async () => {
      for (const t of ['caju_sdrauto_config', 'caju_sdrauto_fila', 'caju_links']) await assert.rejects(sql(`delete from public.${t}`), /permission denied/);
    });
    for (const tabela of ['caju_sdrauto_config', 'caju_sdrauto_fila', 'caju_links']) {
      assert.equal((await sql(`select relrowsecurity from pg_class where relname = $1`, tabela)).rows[0].relrowsecurity, true);
      for (const papel of ['anon', 'authenticated']) {
        assert.equal((await sql(`select has_table_privilege($1, $2, 'select') as p`, papel, `public.${tabela}`)).rows[0].p, false, `${papel} não lê ${tabela}`);
      }
    }
  });

  test('apagar a conversa da prospecção só solta o vínculo da fila (o registro da empresa continua)', async () => {
    const p = (await sql(`insert into public.caju_prospeccoes (chave, numero, responsavel_email) values ('5511911119999', '5511911119999', 'a@exemplo.com') returning id`)).rows[0].id;
    await sql(`insert into public.caju_sdrauto_fila (chave, nome, empresa, estado, prospeccao_id) values ('5511911119999', 'Com conversa', '{}'::jsonb, 'enviada', $1)`, p);
    await sql(`delete from public.caju_prospeccoes where id = $1`, p);
    const f = (await sql(`select estado, prospeccao_id from public.caju_sdrauto_fila where chave = '5511911119999'`)).rows[0];
    assert.deepEqual([f.estado, f.prospeccao_id], ['enviada', null]);
  });
});
