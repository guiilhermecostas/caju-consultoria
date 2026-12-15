// Contrato digital: o repositório (memória e Postgres real, como o usuário limitado caju_app) e a migração 0025.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { criarRepoMemoria } from '../server/repo/memoria.js';
import { criarRepoPostgres } from '../server/repo/postgres.js';

const hash = (t) => createHash('sha256').update(t).digest('hex');
const AGORA = new Date('2026-12-10T15:00:00Z');
const DEPOIS = new Date('2026-12-24T15:00:00Z');
const PDF = Buffer.from('%PDF-1.4\n% contrato de teste');
const PNG = randomBytes(40);
const novoLead = (n) => ({ chave: `wa:5511${String(n).padStart(9, '0')}`, nome: `Cliente ${n}`, origem: 'manual', etapa: 'primeiro-contato', ordem: n });
const dados = (leadId, extra = {}) => ({ leadId, nome: 'Contrato.pdf', pdf: PDF, sha256: hash(PDF), paginas: 2, cajuNome: 'Beatriz Morelli', cajuCargo: 'Sócia', cajuAssinatura: PNG, cajuAssinouEm: AGORA, criadoPor: 'ana@exemplo.com', criadoPorNome: 'Ana', ...extra });
const provas = () => ({ rgFrente: 'v1.aaa', rgVerso: 'v1.bbb', selfie: 'v1.ccc', assinatura: 'v1.ddd' });
const assinatura = (extra = {}) => ({ em: AGORA, nome: 'Maria da Silva', cpf: '52998224725', cargo: 'socio', ip: '203.0.113.7', agente: 'Teste/1.0', pdfAssinado: Buffer.from('%PDF-assinado'), sha256Assinado: hash('assinado'), baixarAte: DEPOIS, provas: provas(), ...extra });

function suite(nome, criar) {
  describe(`contrato digital · ${nome}`, () => {
    let repo;
    let fechar;
    let lead;
    let n = 0;
    before(async () => {
      ({ repo, fechar } = await criar());
      lead = await repo.criarLead(novoLead(1));
    });
    after(() => fechar?.());
    const criar1 = async (extra) => repo.criarContrato(dados(lead.id, extra));
    const enviado = async (tokenHash = hash(`t${++n}${Math.random()}`), extra = {}) => {
      const c = await criar1();
      await repo.enviarContrato(c.id, { tokenHash, para: 'maria@padaria.com', em: AGORA, expiraEm: DEPOIS, ...extra });
      return { c, tokenHash };
    };

    test('criar: nasce rascunho com a assinatura da Caju; a lista e o "leve" nunca trazem PDF nem hash do link; cliente inexistente → null', async () => {
      const c = await criar1();
      assert.equal(c.status, 'rascunho');
      assert.deepEqual([c.caju_nome, c.caju_cargo, c.envios, c.tamanho, c.paginas, c.pdf_sha256], ['Beatriz Morelli', 'Sócia', 0, PDF.length, 2, hash(PDF)]);
      for (const proibido of ['pdf', 'pdf_assinado', 'caju_assinatura', 'token_hash']) assert.equal(proibido in c, false, `${proibido} não deveria sair`);
      const lista = await repo.listarContratos(lead.id);
      assert.ok(lista.some((x) => x.id === c.id));
      assert.equal('pdf' in lista[0], false);
      assert.equal(await repo.criarContrato(dados('00000000-0000-4000-8000-000000000000')), null);
      const completo = await repo.obterContrato(c.id, { completo: true });
      assert.deepEqual([Buffer.compare(completo.pdf, PDF), Buffer.compare(completo.caju_assinatura, PNG), completo.pdf_assinado], [0, 0, null]);
      assert.equal(await repo.obterContrato('00000000-0000-4000-8000-000000000000'), null);
    });

    test('enviar: gera o estado "enviado" com prazo; o hash do link acha o contrato; reenviar troca o link (o antigo morre) e conta o envio', async () => {
      const { c, tokenHash } = await enviado();
      const lido = await repo.obterContratoPorToken(tokenHash);
      assert.deepEqual([lido.id, lido.status, lido.enviado_para, lido.envios, lido.aberto_em], [c.id, 'enviado', 'maria@padaria.com', 1, null]);
      assert.equal(new Date(lido.expira_em).toISOString(), DEPOIS.toISOString());
      assert.equal((await repo.obterContratoPorToken(tokenHash, { completo: true })).token_hash, tokenHash);
      const novo = hash(`novo${Math.random()}`);
      const re = await repo.enviarContrato(c.id, { tokenHash: novo, para: 'outro@padaria.com', em: AGORA, expiraEm: DEPOIS });
      assert.deepEqual([re.envios, re.enviado_para], [2, 'outro@padaria.com']);
      assert.equal(await repo.obterContratoPorToken(tokenHash), null, 'o link antigo deixou de valer');
      assert.equal((await repo.obterContratoPorToken(novo)).id, c.id);
      assert.equal(await repo.obterContratoPorToken(hash('nunca existiu')), null);
      assert.equal(await repo.enviarContrato('00000000-0000-4000-8000-000000000000', { tokenHash: hash('x'), para: 'a@b.com', em: AGORA, expiraEm: DEPOIS }), null);
    });

    test('desfazer o primeiro envio volta a rascunho; depois do segundo envio não desfaz', async () => {
      const { c } = await enviado();
      const volta = await repo.desfazerEnvioContrato(c.id);
      assert.deepEqual([volta.status, volta.envios, volta.enviado_para, volta.expira_em], ['rascunho', 0, null, null]);
      await repo.enviarContrato(c.id, { tokenHash: hash(`a${Math.random()}`), para: 'a@b.com', em: AGORA, expiraEm: DEPOIS });
      await repo.enviarContrato(c.id, { tokenHash: hash(`b${Math.random()}`), para: 'a@b.com', em: AGORA, expiraEm: DEPOIS });
      assert.equal(await repo.desfazerEnvioContrato(c.id), null);
    });

    test('abertura: só a primeira conta; só vale enquanto enviado', async () => {
      const { c } = await enviado();
      assert.equal(await repo.registrarAberturaContrato(c.id, AGORA), true);
      assert.equal(await repo.registrarAberturaContrato(c.id, new Date(+AGORA + 60_000)), false);
      assert.equal(new Date((await repo.obterContrato(c.id)).aberto_em).toISOString(), AGORA.toISOString());
      const rascunho = await criar1();
      assert.equal(await repo.registrarAberturaContrato(rascunho.id, AGORA), false);
    });

    test('assinar: ATÔMICO e uma vez só; grava as provas junto; a segunda tentativa e o prazo vencido recebem null', async () => {
      const { c, tokenHash } = await enviado();
      const [um, dois] = await Promise.all([repo.assinarContrato(c.id, assinatura()), repo.assinarContrato(c.id, assinatura({ nome: 'Outra Pessoa' }))]);
      assert.equal([um, dois].filter(Boolean).length, 1, 'só uma assinatura vence');
      const a = um ?? dois;
      assert.deepEqual([a.status, a.signatario_cpf, a.signatario_cargo, a.assinado_ip, a.pdf_assinado_sha256], ['assinado', '52998224725', 'socio', '203.0.113.7', hash('assinado')]);
      assert.equal(new Date(a.expira_em).toISOString(), DEPOIS.toISOString(), 'o link passa a valer só para baixar');
      assert.deepEqual(Object.keys(await repo.obterProvasContrato(c.id)).sort().slice(0, 4), ['assinatura', 'criado_em', 'rg_frente', 'rg_verso']);
      assert.equal((await repo.obterProvasContrato(c.id)).selfie, 'v1.ccc');
      assert.equal((await repo.obterContratoPorToken(tokenHash, { completo: true })).pdf_assinado.toString(), '%PDF-assinado');
      assert.equal(await repo.assinarContrato(c.id, assinatura()), null, 'já assinado');
      assert.equal(await repo.enviarContrato(c.id, { tokenHash: hash('x'), para: 'a@b.com', em: AGORA, expiraEm: DEPOIS }), null, 'assinado não reenvia');
      assert.equal(await repo.cancelarContrato(c.id), null, 'assinado não cancela');
      assert.equal(await repo.removerContrato(c.id), false, 'assinado não se apaga');
      assert.equal(await repo.desfazerEnvioContrato(c.id), null);

      const vencido = await enviado(undefined, { expiraEm: new Date(+AGORA - 1000) });
      assert.equal(await repo.assinarContrato(vencido.c.id, assinatura()), null, 'prazo vencido');
      const rascunho = await criar1();
      assert.equal(await repo.assinarContrato(rascunho.id, assinatura()), null, 'rascunho não assina');
      assert.equal(await repo.obterProvasContrato(rascunho.id), null);
    });

    test('cancelar mata o link; só rascunho e cancelado se apagam; cópias respeitam o teto e só valem para assinado', async () => {
      const { c, tokenHash } = await enviado();
      assert.equal((await repo.cancelarContrato(c.id)).status, 'cancelado');
      assert.equal(await repo.obterContratoPorToken(tokenHash), null);
      assert.equal(await repo.cancelarContrato(c.id), null, 'já cancelado');
      assert.equal(await repo.enviarContrato(c.id, { tokenHash: hash('y'), para: 'a@b.com', em: AGORA, expiraEm: DEPOIS }), null, 'cancelado não reenvia');
      assert.equal(await repo.removerContrato(c.id), true);
      assert.equal(await repo.obterContrato(c.id), null);

      const { c: e } = await enviado();
      assert.equal(await repo.removerContrato(e.id), false, 'enviado precisa ser cancelado antes');
      assert.equal(await repo.somarCopiaContrato(e.id, 5), null, 'copia só do assinado');
      await repo.assinarContrato(e.id, assinatura());
      assert.equal((await repo.somarCopiaContrato(e.id, 2)).copias, 1);
      assert.equal((await repo.somarCopiaContrato(e.id, 2)).copias, 2);
      assert.equal(await repo.somarCopiaContrato(e.id, 2), null, 'teto');
    });

    test('trilha: eventos entram em ordem e só para contrato que existe; temContratoAssinado enxerga só os assinados', async () => {
      const outro = await repo.criarLead(novoLead(2));
      assert.equal(await repo.temContratoAssinado(outro.id), false);
      const c = await repo.criarContrato(dados(outro.id));
      await repo.registrarEventoContrato({ contratoId: c.id, tipo: 'criado', por: 'Ana', em: AGORA });
      await repo.registrarEventoContrato({ contratoId: c.id, tipo: 'enviado', por: 'Ana', detalhes: { para: 'a@b.com' }, em: new Date(+AGORA + 1000) });
      assert.deepEqual((await repo.listarEventosContrato(c.id)).map((e) => [e.tipo, e.por, e.detalhes.para ?? null]), [['criado', 'Ana', null], ['enviado', 'Ana', 'a@b.com']]);
      assert.equal(await repo.registrarEventoContrato({ contratoId: '00000000-0000-4000-8000-000000000000', tipo: 'criado', em: AGORA }), null);
      assert.equal(await repo.temContratoAssinado(outro.id), false, 'rascunho não conta');
      await repo.enviarContrato(c.id, { tokenHash: hash(`z${Math.random()}`), para: 'a@b.com', em: AGORA, expiraEm: DEPOIS });
      await repo.assinarContrato(c.id, assinatura());
      assert.equal(await repo.temContratoAssinado(outro.id), true);
    });

    test('apagar o cliente leva os contratos (e a trilha) junto; quem assina pela Caju: uma configuração só, atualizável', async () => {
      const cliente = await repo.criarLead(novoLead(3));
      const c = await repo.criarContrato(dados(cliente.id));
      await repo.registrarEventoContrato({ contratoId: c.id, tipo: 'criado', em: AGORA });
      await repo.removerLead(cliente.id);
      assert.equal(await repo.obterContrato(c.id), null);
      assert.deepEqual(await repo.listarEventosContrato(c.id), []);

      const antes = await repo.obterConfigContrato();
      assert.equal(antes === null || typeof antes.nome === 'string', true);
      await repo.salvarConfigContrato({ nome: 'Beatriz Morelli', cargo: 'Sócia', assinatura: PNG, por: 'dono@exemplo.com' });
      const depois = await repo.salvarConfigContrato({ nome: 'Beatriz M. Rodrigues', cargo: 'Diretora', assinatura: Buffer.from(PNG.subarray(0, 20)), por: 'dono@exemplo.com' });
      assert.deepEqual([depois.nome, depois.cargo, depois.assinatura.length], ['Beatriz M. Rodrigues', 'Diretora', 20]);
      assert.deepEqual([(await repo.obterConfigContrato()).nome, (await repo.obterConfigContrato()).atualizado_por], ['Beatriz M. Rodrigues', 'dono@exemplo.com']);
    });
  });
}

suite('memória', async () => ({ repo: criarRepoMemoria({ relogio: () => AGORA }) }));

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

describe('migração 0025 (Postgres real)', () => {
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
  const lead = async () => (await sql(`insert into public.caju_crm_leads (chave, nome, origem) values ($1, 'Cliente', 'manual') returning id`, `k${Math.random()}`)).rows[0].id;
  const inserir = (leadId, extra = '', valores = []) =>
    comoApp(() =>
      sql(
        `insert into public.caju_contratos (lead_id, nome, pdf, pdf_sha256, tamanho, paginas, caju_nome, caju_cargo, caju_assinatura, criado_por${extra ? `, ${extra.split('=')[0]}` : ''}) values ($1, 'Contrato.pdf', $2, $3, 10, 1, 'B', 'Sócia', $2, 'a@exemplo.com'${extra ? `, ${extra.split('=')[1]}` : ''}) returning id`,
        leadId,
        Buffer.from('%PDF-1.4'),
        hash('x'),
        ...valores,
      ),
    );

  test('é idempotente', async () => {
    const f = readFileSync(new URL('0025_contratos.sql', pasta), 'utf8');
    await db.exec(f);
    await db.exec(f);
  });

  test('regras do banco: status, hash, CPF, "enviado" completo e "assinado" completo (não existe meio assinado)', async () => {
    const l = await lead();
    await assert.rejects(inserir(l, 'status=$4', ['talvez']), /caju_ctr_status/);
    await assert.rejects(comoApp(() => sql(`insert into public.caju_contratos (lead_id, nome, pdf, pdf_sha256, tamanho, paginas, caju_nome, caju_cargo, caju_assinatura, criado_por) values ($1, 'Contrato.pdf', $2, 'curto', 10, 1, 'B', 'S', $2, 'a@x.com')`, l, Buffer.from('x'))), /caju_ctr_hash/);
    await assert.rejects(inserir(l, 'status=$4', ['enviado']), /caju_ctr_enviado/, 'enviado sem link, destinatário e prazo');
    await assert.rejects(inserir(l, 'status=$4', ['assinado']), /caju_ctr_assinado/, 'assinado sem registro');
    await assert.rejects(inserir(l, 'signatario_cpf=$4', ['123']), /caju_ctr_cpf/);
    const { rows } = await inserir(l);
    await assert.rejects(comoApp(() => sql(`update public.caju_contratos set status = 'assinado' where id = $1`, rows[0].id)), /caju_ctr_assinado/);
    await assert.rejects(comoApp(() => sql(`update public.caju_contratos set token_hash = 'nao-e-hash' where id = $1`, rows[0].id)), /caju_ctr_token/);
  });

  test('o link é único no banco (dois contratos nunca dividem o mesmo hash)', async () => {
    const l = await lead();
    const a = (await inserir(l)).rows[0].id;
    const b = (await inserir(l)).rows[0].id;
    const t = hash('mesmo-link');
    const enviar = (id) => comoApp(() => sql(`update public.caju_contratos set status = 'enviado', token_hash = $2, enviado_para = 'a@b.com', expira_em = now() + interval '1 day' where id = $1`, id, t));
    await enviar(a);
    await assert.rejects(enviar(b), /duplicate key|unique/);
  });

  test('o app NÃO apaga provas, trilha nem configuração; só apaga contrato (e a regra de estado é do servidor); ninguém além do app lê (RLS)', async () => {
    const l = await lead();
    const id = (await inserir(l)).rows[0].id;
    await sql(`insert into public.caju_contrato_provas (contrato_id, rg_frente, rg_verso, selfie, assinatura) values ($1, 'a', 'b', 'c', 'd')`, id);
    await comoApp(async () => {
      await assert.rejects(sql(`delete from public.caju_contrato_provas`), /permission denied/);
      await assert.rejects(sql(`delete from public.caju_contrato_eventos`), /permission denied/);
      await assert.rejects(sql(`delete from public.caju_contrato_config`), /permission denied/);
      await assert.rejects(sql(`update public.caju_contrato_provas set selfie = 'x'`), /permission denied/);
      await assert.rejects(sql(`update public.caju_contrato_eventos set tipo = 'criado'`), /permission denied/);
    });
    for (const tabela of ['caju_contratos', 'caju_contrato_provas', 'caju_contrato_eventos', 'caju_contrato_config']) {
      assert.equal((await sql(`select relrowsecurity from pg_class where relname = $1`, tabela)).rows[0].relrowsecurity, true);
      for (const papel of ['anon', 'authenticated']) assert.equal((await sql(`select has_table_privilege($1, $2, 'select') as p`, papel, `public.${tabela}`)).rows[0].p, false, `${papel} não lê ${tabela}`);
    }
  });

  test('evento só de tipo conhecido; apagar o cliente apaga contrato, provas e trilha (cascade)', async () => {
    const l = await lead();
    const id = (await inserir(l)).rows[0].id;
    await assert.rejects(comoApp(() => sql(`insert into public.caju_contrato_eventos (contrato_id, tipo) values ($1, 'inventado')`, id)), /caju_cev_tipo/);
    await comoApp(() => sql(`insert into public.caju_contrato_eventos (contrato_id, tipo) values ($1, 'criado')`, id));
    await sql(`insert into public.caju_contrato_provas (contrato_id, rg_frente, rg_verso, selfie, assinatura) values ($1, 'a', 'b', 'c', 'd')`, id);
    await sql(`delete from public.caju_crm_leads where id = $1`, l);
    for (const t of ['caju_contratos', 'caju_contrato_provas', 'caju_contrato_eventos']) {
      assert.equal((await sql(`select count(*)::int as n from public.${t} where ${t === 'caju_contratos' ? 'id' : 'contrato_id'} = $1`, id)).rows[0].n, 0, t);
    }
  });

  test('configuração da Caju: uma linha só (id = 1) e textos com tamanho', async () => {
    await assert.rejects(comoApp(() => sql(`insert into public.caju_contrato_config (id, nome, cargo, assinatura, atualizado_por) values (2, 'Beatriz', 'Sócia', $1, 'a@x.com')`, Buffer.from('x'))), /caju_cfg_unica/);
    await assert.rejects(comoApp(() => sql(`insert into public.caju_contrato_config (id, nome, cargo, assinatura, atualizado_por) values (1, 'B', 'Sócia', $1, 'a@x.com')`, Buffer.from('x'))), /caju_cfg_texto/);
  });
});
