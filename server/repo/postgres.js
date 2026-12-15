// Repositório Postgres (Supabase via pooler, com o usuário limitado caju_app). Mesmo contrato de repo/memoria.js.
// Recebe `db` com `query(texto, parametros) => { rows }` (pg.Pool em produção, PGlite nos testes).
// Só consultas parametrizadas: nada de montar SQL com texto vindo do cliente.
import pg from 'pg';
import { ConflitoHorario } from '../lib/erros.js';
import { MAX_TENTATIVAS_LEMBRETE } from '../../shared/lembretes.js';

const iso = (d) => new Date(d).toISOString();
// Colunas que o servidor pode gravar num retorno (lista fechada, igual à do repositório em memória).
const COLUNAS_RETORNO = ['quando', 'nota', 'responsavel_email', 'feito_em', 'feito_por', 'avisado_em', 'cliente_avisado_em'];
const retorno = (r) => ({ ...r, quando: iso(r.quando), feito_em: r.feito_em ? iso(r.feito_em) : null, avisado_em: r.avisado_em ? iso(r.avisado_em) : null, cliente_avisado_em: r.cliente_avisado_em ? iso(r.cliente_avisado_em) : null, criado_em: iso(r.criado_em), atualizado_em: iso(r.atualizado_em) });
// Colunas que o servidor pode gravar numa ligação (lista fechada).
const COLUNAS_LIGACAO = ['status', 'duracao_s', 'resultado', 'nota', 'encerrada_em'];
const itemSdrIa = (r) => (r ? { ...r, criado_em: iso(r.criado_em), atualizado_em: r.atualizado_em ? iso(r.atualizado_em) : undefined } : null);
const conversaSdrIa = (r) => (r ? { ...r, criada_em: iso(r.criada_em), atualizada_em: iso(r.atualizada_em) } : null);
const acaoSdr = (r) => (r ? { ...r, criado_em: iso(r.criado_em) } : null);
const ligacao = (r) => (r ? { ...r, duracao_s: Number(r.duracao_s), criado_em: iso(r.criado_em), iniciada_em: r.iniciada_em ? iso(r.iniciada_em) : null, encerrada_em: r.encerrada_em ? iso(r.encerrada_em) : null } : null);
// Colunas que o servidor pode gravar numa prospecção (lista fechada: nome de coluna nunca vem do cliente).
const COLUNAS_PROSPECCAO = ['lead_id', 'nome', 'responsavel_email', 'estado', 'motivo_fim', 'contexto', 'toques', 'msgs_bot', 'tentativas_envio', 'remarcacoes', 'proximo_em', 'ultima_nossa_msg', 'ultima_nossa_em', 'ultima_cliente_em', 'lida_em', 'retorno_id'];
const TEMPOS_PROSPECCAO = ['proximo_em', 'ultima_nossa_em', 'ultima_cliente_em', 'lida_em'];
// Follow-up automático e resultado da reunião (listas fechadas: nome de coluna nunca vem do cliente).
const COLUNAS_FOLLOWUP = ['lead_id', 'nome', 'responsavel_email', 'estado', 'motivo_fim', 'contexto', 'toques', 'msgs_bot', 'tentativas_envio', 'proximo_em', 'ultima_nossa_msg', 'ultima_nossa_em', 'ultima_cliente_em'];
const TEMPOS_FOLLOWUP = ['proximo_em', 'ultima_nossa_em', 'ultima_cliente_em'];
const followup = (r) => (r ? { ...r, criado_em: iso(r.criado_em), atualizado_em: iso(r.atualizado_em), proximo_em: r.proximo_em ? iso(r.proximo_em) : null, ultima_nossa_em: r.ultima_nossa_em ? iso(r.ultima_nossa_em) : null, ultima_cliente_em: r.ultima_cliente_em ? iso(r.ultima_cliente_em) : null } : null);
// date do Postgres sai como texto 'AAAA-MM-DD' (o driver o transformaria em Date no fuso do servidor).
const SELECT_RESULTADO = `r.id, r.agendamento_id, r.lead_id, r.resultado, r.servico, r.valor_centavos, r.forma, r.parcelas, r.motivo, r.fechamento_em::text as fechamento_em, r.venda_id, r.motivo_cliente, r.followup_auto, r.fechamento_avisado_em, r.registrado_por, r.registrado_em, r.atualizado_em`;
const resultado = (r) => (r ? { ...r, valor_centavos: r.valor_centavos === null ? null : Number(r.valor_centavos), fechamento_avisado_em: r.fechamento_avisado_em ? iso(r.fechamento_avisado_em) : null, registrado_em: iso(r.registrado_em), atualizado_em: iso(r.atualizado_em) } : null);
// Modo SDR (fila de empresas, configuração e links curtos): listas fechadas, nome de coluna nunca vem do cliente.
const COLUNAS_FILA_SDRAUTO = ['estado', 'motivo', 'tentativas', 'site_slug', 'site_url', 'link_codigo', 'prospeccao_id'];
const COLUNAS_CONFIG_SDRAUTO = ['ligado', 'segmento', 'regiao', 'filtros', 'responsavel_email', 'proximo_em'];
const configSdrAuto = (r) => ({ id: 1, ligado: false, segmento: '', regiao: '', filtros: {}, responsavel_email: null, proximo_em: null, atualizado_em: null, ...(r ?? {}), ...(r ? { proximo_em: r.proximo_em ? iso(r.proximo_em) : null, atualizado_em: iso(r.atualizado_em) } : {}) });
const itemSdrAuto = (r) => (r ? { ...r, criado_em: iso(r.criado_em), atualizado_em: iso(r.atualizado_em) } : null);
const linkCurto = (r) => (r ? { ...r, cliques: Number(r.cliques), ultimo_clique: r.ultimo_clique ? iso(r.ultimo_clique) : null, criado_em: iso(r.criado_em) } : null);
const prospeccao = (r) => (r ? { ...r, criado_em: iso(r.criado_em), atualizado_em: iso(r.atualizado_em), proximo_em: r.proximo_em ? iso(r.proximo_em) : null, ultima_nossa_em: r.ultima_nossa_em ? iso(r.ultima_nossa_em) : null, ultima_cliente_em: r.ultima_cliente_em ? iso(r.ultima_cliente_em) : null, lida_em: r.lida_em ? iso(r.lida_em) : null } : null);
const normalizar = (r) => (r ? { ...r, inicio: iso(r.inicio), fim: iso(r.fim), criado_em: iso(r.criado_em), cancelado_em: r.cancelado_em ? iso(r.cancelado_em) : null } : null);

const tempo = (v) => (v ? iso(v) : null);
// Apresentações da reunião: as colunas "leves" (sem o PDF) que as listas e a API usam.
const SELECT_APRESENTACAO = `id, titulo, nome_arquivo, pdf_sha256, tamanho, paginas, criado_por, criado_por_nome, criado_em, atualizado_em`;
const apresentacao = (r) => (r ? { ...r, criado_em: iso(r.criado_em), atualizado_em: iso(r.atualizado_em) } : null);
// Contrato digital: as colunas "leves" (sem os PDFs nem o hash do link) que as listas e a API usam.
const SELECT_CONTRATO = `id, lead_id, nome, pdf_sha256, tamanho, paginas, status, caju_nome, caju_cargo, caju_assinou_em, enviado_para, enviado_em, expira_em, envios, aberto_em, signatario_nome, signatario_cpf, signatario_cargo, assinado_em, assinado_ip, assinado_agente, pdf_assinado_sha256, copias, criado_por, criado_por_nome, criado_em, atualizado_em`;
const contrato = (r) => (r ? { ...r, caju_assinou_em: iso(r.caju_assinou_em), enviado_em: tempo(r.enviado_em), expira_em: tempo(r.expira_em), aberto_em: tempo(r.aberto_em), assinado_em: tempo(r.assinado_em), criado_em: iso(r.criado_em), atualizado_em: iso(r.atualizado_em) } : null);
const bufferOuNulo = (v) => (v ? Buffer.from(v) : null);
const membro = (r) => (r ? { ...r, criado_em: iso(r.criado_em), ultimo_acesso: tempo(r.ultimo_acesso) } : null);
const tempos = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]));
const venda = (r) => ({ ...tempos(r), valor_centavos: Number(r.valor_centavos), vendido_em: String(r.vendido_em) });
const parcela = (r) => ({ ...tempos(r), valor_centavos: Number(r.valor_centavos), vencimento: String(r.vencimento), pago_em: r.pago_em ? String(r.pago_em) : null });
// date do Postgres sai como texto 'AAAA-MM-DD' (o driver transformaria em Date no fuso do servidor e a data poderia "andar" um dia).
const SELECT_VENDA = `id, lead_id, descricao, valor_centavos, forma, vendido_em::text as vendido_em, criado_por, criado_em`;
const SELECT_PARCELA = `id, venda_id, numero, valor_centavos, vencimento::text as vencimento, pago_em::text as pago_em`;
const SELECT_META = `id, titulo, descricao, responsavel_email, responsavel_nome, tipo, alvo, nicho, regiao, inicio::text as inicio, prazo::text as prazo, progresso_manual, cancelada_em, criado_por, criado_em, atualizado_em`;
const COLUNAS_META = ['titulo', 'descricao', 'responsavel_email', 'responsavel_nome', 'tipo', 'alvo', 'nicho', 'regiao', 'inicio', 'prazo', 'progresso_manual', 'cancelada_em']; // lista fixa: nome de coluna nunca vem do cliente
const meta = (r) => (r ? { ...r, criado_em: iso(r.criado_em), atualizado_em: iso(r.atualizado_em), cancelada_em: r.cancelada_em ? iso(r.cancelada_em) : null } : null);
const lead = (r) => (r ? { ...r, nota: r.nota == null ? null : Number(r.nota), ordem: Number(r.ordem), criado_em: iso(r.criado_em), atualizado_em: iso(r.atualizado_em), abordado_em: tempo(r.abordado_em) } : null);

// Colunas que o servidor pode gravar (lista fechada: o texto do SQL nunca contém nome de coluna vindo do cliente).
const COLUNAS_MEMBRO = ['nome', 'papel', 'funcao', 'permissoes', 'ativo'];
const COLUNAS_LEAD = ['nome', 'categoria', 'endereco', 'whatsapp', 'telefone', 'email', 'instagram', 'seguidores', 'site', 'cnpj', 'razao_social', 'socios', 'google_status', 'nicho', 'regiao', 'avaliacoes', 'nota', 'etapa', 'ordem', 'sdr_email', 'closer_email', 'notas', 'abordado_em', 'historico'];
const JSONB = new Set(['socios', 'historico']);
const valorLead = (coluna, v) => (JSONB.has(coluna) ? JSON.stringify(v ?? []) : v ?? null);
const LIMITE_LEADS = 5000;

export function criarPoolPostgres({ url, ssl = true }) {
  const pool = new pg.Pool({
    connectionString: url,
    max: 5,
    connectionTimeoutMillis: 8_000,
    idleTimeoutMillis: 30_000,
    ssl: ssl ? { rejectUnauthorized: false } : false, // conexão criptografada (o pooler usa certificado próprio da Supabase)
  });
  pool.on('error', (e) => console.error('[postgres] conexão ociosa caiu:', e.message));
  return pool;
}

export function criarRepoPostgres(db) {
  const q = async (operacao, texto, params) => {
    try {
      return await db.query(texto, params);
    } catch (erro) {
      if (erro.code === '23505') throw erro; // tratado por quem chama
      const e = new Error(`postgres:${operacao}:${erro.code ?? 'erro'}`); // sem vazar SQL nem dados nos logs
      e.cause = erro;
      throw e;
    }
  };

  return {
    nome: 'postgres',

    async listarOcupados(de, ate) {
      const r = await q('listarOcupados', `select inicio from public.caju_agendamentos where status = 'confirmado' and inicio >= $1 and inicio < $2`, [de, ate]);
      return r.rows.map((x) => iso(x.inicio));
    },

    async contarFuturosPorEmail(email, aPartirDe) {
      const r = await q('contarFuturosPorEmail', `select count(*)::int as n from public.caju_agendamentos where email = $1 and status = 'confirmado' and inicio >= $2`, [email, aPartirDe]);
      return r.rows[0].n;
    },

    async criarAgendamento(a) {
      try {
        const r = await q(
          'criarAgendamento',
          `insert into public.caju_agendamentos (inicio, fim, nome, empresa, instagram, equipe, faturamento, dor, email, whatsapp, interesse, sala, origem)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning *`,
          [a.inicio, a.fim, a.nome, a.empresa, a.instagram ?? null, a.equipe ?? null, a.faturamento ?? null, a.dor ?? null, a.email, a.whatsapp, a.interesse ?? null, a.sala, a.origem ?? 'site'],
        );
        return normalizar(r.rows[0]);
      } catch (erro) {
        if (erro.code === '23505') throw new ConflitoHorario(); // índice único: outro cliente pegou o horário antes
        throw erro;
      }
    },

    async obterPorSala(sala) {
      const r = await q('obterPorSala', 'select * from public.caju_agendamentos where sala = $1', [sala]);
      return normalizar(r.rows[0]);
    },

    async criarSala({ sala, expiraEm }) {
      await q('criarSala', 'insert into public.caju_salas (sala, criada_em, expira_em) values ($1, now(), $2)', [sala, expiraEm]);
    },

    async obterSalaAvulsa(sala) {
      const r = await q('obterSalaAvulsa', 'select sala, criada_em, expira_em from public.caju_salas where sala = $1', [sala]);
      const x = r.rows[0];
      return x ? { sala: x.sala, criada_em: iso(x.criada_em), expira_em: iso(x.expira_em) } : null;
    },

    async marcarEmail(id, enviado) {
      await q('marcarEmail', 'update public.caju_agendamentos set email_enviado = $2 where id = $1', [id, enviado]);
    },

    async listarAgendamentos({ filtro, agora, limite = 200 }) {
      const consultas = {
        proximos: [`select * from public.caju_agendamentos where status = 'confirmado' and inicio >= $1 order by inicio asc limit $2`, [agora, limite]],
        passados: [`select * from public.caju_agendamentos where status = 'confirmado' and inicio < $1 order by inicio desc limit $2`, [agora, limite]],
        cancelados: [`select * from public.caju_agendamentos where status = 'cancelado' order by cancelado_em desc limit $1`, [limite]],
      };
      const [texto, params] = consultas[filtro] ?? consultas.proximos;
      return (await q('listarAgendamentos', texto, params)).rows.map(normalizar);
    },

    async cancelarAgendamento(id, quando) {
      const r = await q('cancelarAgendamento', `update public.caju_agendamentos set status = 'cancelado', cancelado_em = $2 where id = $1 and status = 'confirmado' returning *`, [id, quando]);
      return normalizar(r.rows[0]);
    },

    async obterAgendamento(id) {
      const r = await q('obterAgendamento', 'select * from public.caju_agendamentos where id = $1', [id]);
      return normalizar(r.rows[0]);
    },

    // Uma instrução só: muda o horário E apaga os lembretes da reunião (valem de novo para o horário novo). Se o horário já estiver
    // ocupado, o índice único recusa e NADA muda (nem os lembretes).
    async remarcarAgendamento(id, { inicio, fim }) {
      try {
        const r = await q(
          'remarcarAgendamento',
          `with apagados as (
             delete from public.caju_lembretes
              where agendamento_id = $1 and exists (select 1 from public.caju_agendamentos where id = $1 and status = 'confirmado')
           )
           update public.caju_agendamentos set inicio = $2, fim = $3 where id = $1 and status = 'confirmado' returning *`,
          [id, inicio, fim],
        );
        return normalizar(r.rows[0]);
      } catch (erro) {
        if (erro.code === '23505') throw new ConflitoHorario();
        throw erro;
      }
    },

    async renomearAgendamento(id, nome) {
      const r = await q('renomearAgendamento', `update public.caju_agendamentos set nome = $2 where id = $1 and status = 'confirmado' returning *`, [id, nome]);
      return normalizar(r.rows[0]);
    },

    async novoCodigo({ email, hash, expiraEm, maxPorHora }) {
      const r = await q('novoCodigo', 'select public.caju_admin_novo_codigo($1, $2, $3, $4) as ok', [email, hash, expiraEm, maxPorHora]);
      return r.rows[0].ok === true;
    },

    async tentarCodigo({ email, hash }) {
      const r = await q('tentarCodigo', 'select public.caju_admin_tentar_codigo($1, $2) as ok', [email, hash]);
      return r.rows[0].ok === true;
    },

    async criarSessao({ tokenHash, email, expiraEm }) {
      await q('criarSessao', 'insert into public.caju_admin_sessoes (token_hash, email, expira_em) values ($1, $2, $3)', [tokenHash, email, expiraEm]);
    },

    async obterSessao(tokenHash, agora) {
      const r = await q('obterSessao', 'select email from public.caju_admin_sessoes where token_hash = $1 and expira_em > $2', [tokenHash, agora]);
      return r.rows[0] ?? null;
    },

    async removerSessao(tokenHash) {
      await q('removerSessao', 'delete from public.caju_admin_sessoes where token_hash = $1', [tokenHash]);
    },

    // ───────── equipe (membros convidados) ─────────
    async listarMembros() {
      return (await q('listarMembros', 'select * from public.caju_membros order by criado_em asc limit 200')).rows.map(membro);
    },

    async obterMembro(id) {
      return membro((await q('obterMembro', 'select * from public.caju_membros where id = $1', [id])).rows[0]);
    },

    async obterMembroPorEmail(email) {
      return membro((await q('obterMembroPorEmail', 'select * from public.caju_membros where email = $1', [email])).rows[0]);
    },

    async contarMembros() {
      return (await q('contarMembros', 'select count(*)::int as n from public.caju_membros')).rows[0].n;
    },

    async criarMembro({ email, nome, papel, funcao, permissoes, convidadoPor = null }) {
      const r = await q(
        'criarMembro',
        `insert into public.caju_membros (email, nome, papel, funcao, permissoes, convidado_por)
         values ($1, $2, $3, $4, $5, $6) on conflict (email) do nothing returning *`,
        [email, nome, papel, funcao, permissoes, convidadoPor],
      );
      return membro(r.rows[0]);
    },

    async atualizarMembro(id, campos) {
      const chaves = COLUNAS_MEMBRO.filter((c) => c in campos);
      if (!chaves.length) return this.obterMembro(id);
      const sets = chaves.map((c, i) => `${c} = $${i + 2}`).join(', ');
      const r = await q('atualizarMembro', `update public.caju_membros set ${sets} where id = $1 returning *`, [id, ...chaves.map((c) => campos[c])]);
      return membro(r.rows[0]);
    },

    async removerMembro(id) {
      return membro((await q('removerMembro', 'delete from public.caju_membros where id = $1 returning *', [id])).rows[0]);
    },

    async removerSessoesDoEmail(email) {
      await q('removerSessoesDoEmail', 'delete from public.caju_admin_sessoes where email = $1', [email]);
    },

    async registrarAcesso(email, quando) {
      await q('registrarAcesso', 'update public.caju_membros set ultimo_acesso = $2 where email = $1', [email, quando]);
    },

    // ───────── atividade da equipe no painel ─────────
    async registrarAtividade(lista) {
      if (!lista.length) return;
      await q(
        'registrarAtividade',
        `insert into public.caju_atividade (email, nome, tipo, secao, alvo, em)
         select * from unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::timestamptz[])`,
        [lista.map((e) => e.email), lista.map((e) => e.nome), lista.map((e) => e.tipo), lista.map((e) => e.secao ?? null), lista.map((e) => e.alvo ?? null), lista.map((e) => new Date(e.em).toISOString())],
      );
    },

    async listarAtividade({ de, ate, email = null, limite = 50_000 }) {
      const r = await q(
        'listarAtividade',
        `select id, email, nome, tipo, secao, alvo, em from public.caju_atividade
         where em >= $1 and em < $2 and ($3::text is null or email = $3) order by em asc limit $4`,
        [new Date(de).toISOString(), new Date(ate).toISOString(), email, limite],
      );
      return r.rows.map((x) => ({ ...x, em: iso(x.em) }));
    },

    async contarAtividade(email, desde) {
      const r = await q('contarAtividade', 'select count(*)::int as n from public.caju_atividade where email = $1 and em >= $2', [email, new Date(desde).toISOString()]);
      return r.rows[0].n;
    },

    async apagarAtividadeAntes(antes) {
      const r = await q('apagarAtividadeAntes', 'delete from public.caju_atividade where em < $1', [new Date(antes).toISOString()]);
      return r.rowCount ?? 0;
    },

    // ───────── metas da equipe ─────────
    async criarMeta(m) {
      const r = await q(
        'criarMeta',
        `insert into public.caju_metas (titulo, descricao, responsavel_email, responsavel_nome, tipo, alvo, nicho, regiao, inicio, prazo, criado_por)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning ${SELECT_META}`,
        [m.titulo, m.descricao ?? '', m.responsavel_email, m.responsavel_nome, m.tipo, m.alvo, m.nicho ?? null, m.regiao ?? null, m.inicio, m.prazo, m.criado_por],
      );
      return meta(r.rows[0]);
    },

    async listarMetas({ responsavel = null, limite = 500 } = {}) {
      const r = await q('listarMetas', `select ${SELECT_META} from public.caju_metas where ($1::text is null or responsavel_email = $1) order by prazo asc, criado_em asc limit $2`, [responsavel, limite]);
      return r.rows.map(meta);
    },

    async obterMeta(id) {
      return meta((await q('obterMeta', `select ${SELECT_META} from public.caju_metas where id = $1`, [id])).rows[0]);
    },

    async atualizarMeta(id, campos) {
      const chaves = COLUNAS_META.filter((c) => c in campos);
      if (!chaves.length) return this.obterMeta(id);
      const sets = chaves.map((c, i) => `${c} = $${i + 2}`).join(', ');
      const r = await q('atualizarMeta', `update public.caju_metas set ${sets}, atualizado_em = now() where id = $1 returning ${SELECT_META}`, [id, ...chaves.map((c) => campos[c])]);
      return meta(r.rows[0]);
    },

    async removerMeta(id) {
      return (await q('removerMeta', 'delete from public.caju_metas where id = $1', [id])).rowCount > 0;
    },

    // ───────── lembretes de reunião ─────────
    async reservarLembrete({ agendamentoId, tipo, canal, agora }) {
      try {
        const r = await q(
          'reservarLembrete',
          `insert into public.caju_lembretes (agendamento_id, tipo, canal, estado, tentativas, atualizado_em) values ($1, $2, $3, 'enviando', 1, $4)
           on conflict (agendamento_id, tipo, canal) do update set estado = 'enviando', tentativas = public.caju_lembretes.tentativas + 1, atualizado_em = $4
           where public.caju_lembretes.estado = 'falhou' and public.caju_lembretes.tentativas < $5`,
          [agendamentoId, tipo, canal, new Date(agora).toISOString(), MAX_TENTATIVAS_LEMBRETE],
        );
        return (r.rowCount ?? 0) > 0;
      } catch (erro) {
        if (erro.cause?.code === '23503') return false; // a reunião não existe mais (chave estrangeira)
        throw erro;
      }
    },

    async concluirLembrete({ agendamentoId, tipo, canal, estado, agora }) {
      await q('concluirLembrete', 'update public.caju_lembretes set estado = $4, atualizado_em = $5 where agendamento_id = $1 and tipo = $2 and canal = $3', [agendamentoId, tipo, canal, estado, new Date(agora).toISOString()]);
    },

    async listarLembretes(ids) {
      if (!ids.length) return [];
      const r = await q('listarLembretes', 'select agendamento_id, tipo, canal, estado, tentativas, atualizado_em from public.caju_lembretes where agendamento_id = any($1::uuid[])', [ids]);
      return r.rows.map((x) => ({ ...x, atualizado_em: iso(x.atualizado_em) }));
    },

    // ───────── CRM ─────────
    async listarLeads() {
      return (await q('listarLeads', 'select * from public.caju_crm_leads order by ordem asc, criado_em asc limit $1', [LIMITE_LEADS])).rows.map(lead);
    },

    async obterLead(id) {
      return lead((await q('obterLead', 'select * from public.caju_crm_leads where id = $1', [id])).rows[0]);
    },

    async obterLeadPorChave(chave) {
      return lead((await q('obterLeadPorChave', 'select * from public.caju_crm_leads where chave = $1', [chave])).rows[0]);
    },

    async contarLeads() {
      return (await q('contarLeads', 'select count(*)::int as n from public.caju_crm_leads')).rows[0].n;
    },

    async criarLead(entrada) {
      const dados = { origem: 'sdr', ...entrada };
      const colunas = ['chave', 'origem', ...COLUNAS_LEAD.filter((c) => dados[c] !== undefined)];
      const params = colunas.map((c) => valorLead(c, dados[c]));
      const marcas = colunas.map((c, i) => (JSONB.has(c) ? `$${i + 1}::jsonb` : `$${i + 1}`)).join(', ');
      const r = await q('criarLead', `insert into public.caju_crm_leads (${colunas.join(', ')}) values (${marcas}) on conflict (chave) do nothing returning *`, params);
      return lead(r.rows[0]);
    },

    async atualizarLead(id, campos) {
      const chaves = COLUNAS_LEAD.filter((c) => c in campos);
      if (!chaves.length) return this.obterLead(id);
      const sets = chaves.map((c, i) => `${c} = $${i + 2}${JSONB.has(c) ? '::jsonb' : ''}`).join(', ');
      const r = await q('atualizarLead', `update public.caju_crm_leads set ${sets}, atualizado_em = now() where id = $1 returning *`, [id, ...chaves.map((c) => valorLead(c, campos[c]))]);
      return lead(r.rows[0]);
    },

    async removerLead(id) {
      return (await q('removerLead', 'delete from public.caju_crm_leads where id = $1', [id])).rowCount > 0;
    },

    async listarEtiquetas() {
      return (await q('listarEtiquetas', 'select * from public.caju_crm_etiquetas order by lower(nome) asc limit 100')).rows.map((e) => ({ ...e, criado_em: iso(e.criado_em) }));
    },

    async criarEtiqueta({ nome, cor }) {
      try {
        const e = (await q('criarEtiqueta', 'insert into public.caju_crm_etiquetas (nome, cor) values ($1, $2) returning *', [nome, cor])).rows[0];
        return { ...e, criado_em: iso(e.criado_em) };
      } catch (erro) {
        if (erro.code === '23505') return null; // índice único em lower(nome)
        throw erro;
      }
    },

    async atualizarEtiqueta(id, campos) {
      const chaves = ['nome', 'cor'].filter((c) => campos[c] !== undefined);
      if (!chaves.length) return (await q('obterEtiqueta', 'select * from public.caju_crm_etiquetas where id = $1', [id])).rows[0] ?? null;
      try {
        const sets = chaves.map((c, i) => `${c} = $${i + 2}`).join(', ');
        const e = (await q('atualizarEtiqueta', `update public.caju_crm_etiquetas set ${sets} where id = $1 returning *`, [id, ...chaves.map((c) => campos[c])])).rows[0];
        return e ? { ...e, criado_em: iso(e.criado_em) } : null;
      } catch (erro) {
        if (erro.code === '23505') return 'repetida';
        throw erro;
      }
    },

    async removerEtiqueta(id) {
      return (await q('removerEtiqueta', 'delete from public.caju_crm_etiquetas where id = $1', [id])).rowCount > 0;
    },

    async definirEtiquetasDoLead(leadId, ids) {
      const existe = (await q('leadExiste', 'select 1 from public.caju_crm_leads where id = $1', [leadId])).rows.length > 0;
      if (!existe) return null;
      await q('limparEtiquetasDoLead', 'delete from public.caju_crm_lead_etiquetas where lead_id = $1', [leadId]);
      const r = await q(
        'gravarEtiquetasDoLead',
        `insert into public.caju_crm_lead_etiquetas (lead_id, etiqueta_id)
         select $1, e.id from public.caju_crm_etiquetas e where e.id = any($2::uuid[]) on conflict do nothing returning etiqueta_id`,
        [leadId, [...new Set(ids)]],
      );
      return r.rows.map((x) => x.etiqueta_id);
    },

    async etiquetasPorLead() {
      const r = await q('etiquetasPorLead', 'select lead_id, array_agg(etiqueta_id) as ids from public.caju_crm_lead_etiquetas group by lead_id');
      return Object.fromEntries(r.rows.map((x) => [x.lead_id, x.ids]));
    },

    async listarVendasComParcelas() {
      const vs = (await q('listarVendasTodas', `select ${SELECT_VENDA} from public.caju_crm_vendas order by criado_em asc limit 5000`)).rows;
      if (!vs.length) return [];
      const ps = (await q('listarParcelasTodas', `select ${SELECT_PARCELA} from public.caju_crm_parcelas order by venda_id, numero limit 100000`)).rows.map(parcela);
      return vs.map((v) => ({ ...venda(v), parcelas: ps.filter((p) => p.venda_id === v.id) }));
    },

    async listarVendas(leadId) {
      const vs = (await q('listarVendas', `select ${SELECT_VENDA} from public.caju_crm_vendas where lead_id = $1 order by criado_em asc limit 100`, [leadId])).rows;
      if (!vs.length) return [];
      const ps = (await q('listarParcelas', `select ${SELECT_PARCELA} from public.caju_crm_parcelas where venda_id = any($1::uuid[]) order by numero`, [vs.map((v) => v.id)])).rows.map(parcela);
      return vs.map((v) => ({ ...venda(v), parcelas: ps.filter((p) => p.venda_id === v.id) }));
    },

    async obterVenda(id) {
      const v = (await q('obterVenda', `select ${SELECT_VENDA} from public.caju_crm_vendas where id = $1`, [id])).rows[0];
      if (!v) return null;
      const ps = (await q('obterParcelasDaVenda', `select ${SELECT_PARCELA} from public.caju_crm_parcelas where venda_id = $1 order by numero`, [id])).rows.map(parcela);
      return { ...venda(v), parcelas: ps };
    },

    async contarVendas(leadId) {
      return (await q('contarVendas', 'select count(*)::int as n from public.caju_crm_vendas where lead_id = $1', [leadId])).rows[0].n;
    },

    async criarVenda({ leadId, descricao = null, valorCentavos, forma, vendidoEm, criadoPor, parcelas }) {
      const itens = parcelas.map((p, i) => ({ numero: i + 1, valor: p.valorCentavos, vencimento: p.vencimento }));
      try {
        // um único comando: a venda e TODAS as parcelas entram juntas ou nenhuma entra
        const r = await q(
          'criarVenda',
          `with v as (
             insert into public.caju_crm_vendas (lead_id, descricao, valor_centavos, forma, vendido_em, criado_por)
             values ($1, $2, $3, $4, $5::date, $6) returning id
           ), p as (
             insert into public.caju_crm_parcelas (venda_id, numero, valor_centavos, vencimento)
             select v.id, x.numero, x.valor, x.vencimento::date from v, jsonb_to_recordset($7::jsonb) as x(numero int, valor bigint, vencimento text)
             returning 1
           )
           select id from v`,
          [leadId, descricao, valorCentavos, forma, vendidoEm, criadoPor, JSON.stringify(itens)],
        );
        return this.obterVenda(r.rows[0].id);
      } catch (erro) {
        if (erro.cause?.code === '23503') return null;
        throw erro;
      }
    },

    async removerVenda(id) {
      return (await q('removerVenda', 'delete from public.caju_crm_vendas where id = $1', [id])).rowCount > 0;
    },

    async obterParcela(id) {
      const r = (await q('obterParcela', `select p.id, p.venda_id, p.numero, p.valor_centavos, p.vencimento::text as vencimento, p.pago_em::text as pago_em, v.lead_id from public.caju_crm_parcelas p join public.caju_crm_vendas v on v.id = p.venda_id where p.id = $1`, [id])).rows[0];
      return r ? { ...parcela(r), lead_id: r.lead_id } : null;
    },

    async atualizarParcela(id, { pagoEm }) {
      const ok = (await q('atualizarParcela', 'update public.caju_crm_parcelas set pago_em = $2::date where id = $1', [id, pagoEm])).rowCount > 0;
      return ok ? this.obterParcela(id) : null;
    },

    async listarChecklists(leadId) {
      const cs = (await q('listarChecklists', 'select * from public.caju_crm_checklists where lead_id = $1 order by criado_em asc, id asc limit 50', [leadId])).rows;
      if (!cs.length) return [];
      const ts = (await q('listarTarefas', 'select * from public.caju_crm_tarefas where checklist_id = any($1::uuid[]) order by criado_em asc, id asc', [cs.map((c) => c.id)])).rows;
      return cs.map((c) => ({ ...tempos(c), itens: ts.filter((t) => t.checklist_id === c.id).map((t) => tempos(t)) }));
    },

    async obterChecklist(id) {
      const c = (await q('obterChecklist', 'select * from public.caju_crm_checklists where id = $1', [id])).rows[0];
      if (!c) return null;
      const ts = (await q('listarTarefasDe', 'select * from public.caju_crm_tarefas where checklist_id = $1 order by criado_em asc, id asc', [id])).rows;
      return { ...tempos(c), itens: ts.map((t) => tempos(t)) };
    },

    async contarChecklists(leadId) {
      return (await q('contarChecklists', 'select count(*)::int as n from public.caju_crm_checklists where lead_id = $1', [leadId])).rows[0].n;
    },

    async criarChecklist({ leadId, titulo }) {
      try {
        const c = (await q('criarChecklist', 'insert into public.caju_crm_checklists (lead_id, titulo) values ($1, $2) returning *', [leadId, titulo])).rows[0];
        return { ...tempos(c), itens: [] };
      } catch (erro) {
        if (erro.cause?.code === '23503') return null;
        throw erro;
      }
    },

    async atualizarChecklist(id, { titulo }) {
      const r = await q('atualizarChecklist', 'update public.caju_crm_checklists set titulo = $2 where id = $1 returning id', [id, titulo]);
      return r.rows[0] ? this.obterChecklist(id) : null;
    },

    async removerChecklist(id) {
      return (await q('removerChecklist', 'delete from public.caju_crm_checklists where id = $1', [id])).rowCount > 0;
    },

    async contarTarefas(checklistId) {
      return (await q('contarTarefas', 'select count(*)::int as n from public.caju_crm_tarefas where checklist_id = $1', [checklistId])).rows[0].n;
    },

    async criarTarefa({ checklistId, texto }) {
      try {
        return tempos((await q('criarTarefa', 'insert into public.caju_crm_tarefas (checklist_id, texto) values ($1, $2) returning *', [checklistId, texto])).rows[0]);
      } catch (erro) {
        if (erro.cause?.code === '23503') return null;
        throw erro;
      }
    },

    async obterTarefa(id) {
      const t = (await q('obterTarefa', 'select t.*, c.lead_id from public.caju_crm_tarefas t join public.caju_crm_checklists c on c.id = t.checklist_id where t.id = $1', [id])).rows[0];
      return t ? tempos(t) : null;
    },

    async atualizarTarefa(id, campos) {
      const chaves = ['texto', 'feito', 'feito_por', 'feito_em'].filter((c) => c in campos);
      if (!chaves.length) return this.obterTarefa(id);
      const sets = chaves.map((c, i) => `${c} = $${i + 2}`).join(', ');
      const t = (await q('atualizarTarefa', `update public.caju_crm_tarefas set ${sets} where id = $1 returning *`, [id, ...chaves.map((c) => campos[c])])).rows[0];
      return t ? tempos(t) : null;
    },

    async removerTarefa(id) {
      return (await q('removerTarefa', 'delete from public.caju_crm_tarefas where id = $1', [id])).rowCount > 0;
    },

    async contagensPorLead() {
      const r = await q(
        'contagensPorLead',
        `select l.id, (select count(*)::int from public.caju_crm_comentarios c where c.lead_id = l.id) as comentarios,
                      (select count(*)::int from public.caju_crm_arquivos a where a.lead_id = l.id) as arquivos,
                      (select count(*)::int from public.caju_crm_tarefas t join public.caju_crm_checklists c on c.id = t.checklist_id where c.lead_id = l.id) as tarefas,
                      (select count(*)::int from public.caju_crm_tarefas t join public.caju_crm_checklists c on c.id = t.checklist_id where c.lead_id = l.id and t.feito) as tarefas_feitas
           from public.caju_crm_leads l`,
      );
      return Object.fromEntries(
        r.rows
          .filter((x) => x.comentarios || x.arquivos || x.tarefas)
          .map((x) => [x.id, { comentarios: x.comentarios, arquivos: x.arquivos, ...(x.tarefas ? { tarefas: x.tarefas, tarefasFeitas: x.tarefas_feitas } : {}) }]),
      );
    },

    async listarComentarios(leadId) {
      return (await q('listarComentarios', 'select * from public.caju_crm_comentarios where lead_id = $1 order by criado_em asc limit 500', [leadId])).rows.map((c) => ({ ...c, criado_em: iso(c.criado_em) }));
    },

    async obterComentario(id) {
      const c = (await q('obterComentario', 'select * from public.caju_crm_comentarios where id = $1', [id])).rows[0];
      return c ? { ...c, criado_em: iso(c.criado_em) } : null;
    },

    async criarComentario({ leadId, autorEmail, autorNome, texto }) {
      try {
        const c = (await q('criarComentario', 'insert into public.caju_crm_comentarios (lead_id, autor_email, autor_nome, texto) values ($1, $2, $3, $4) returning *', [leadId, autorEmail, autorNome, texto])).rows[0];
        return { ...c, criado_em: iso(c.criado_em) };
      } catch (erro) {
        if (erro.cause?.code === '23503') return null; // lead apagado no meio do caminho
        throw erro;
      }
    },

    async removerComentario(id) {
      return (await q('removerComentario', 'delete from public.caju_crm_comentarios where id = $1', [id])).rowCount > 0;
    },

    // ───────── retornos (ligar de novo ao cliente) ─────────
    async criarRetorno({ leadId, quando, nota, responsavel, criadoPor }) {
      try {
        const r = (await q('criarRetorno', 'insert into public.caju_crm_retornos (lead_id, quando, nota, responsavel_email, criado_por) values ($1, $2, $3, $4, $5) returning *', [leadId, new Date(quando).toISOString(), nota, responsavel, criadoPor])).rows[0];
        return retorno(r);
      } catch (erro) {
        if (erro.cause?.code === '23503') return null; // cliente apagado no meio do caminho
        throw erro;
      }
    },

    async obterRetorno(id) {
      const r = (await q('obterRetorno', 'select * from public.caju_crm_retornos where id = $1', [id])).rows[0];
      return r ? retorno(r) : null;
    },

    async listarRetornos({ feito = false, leadId = null, limite = 500, responsavel = null, ate = null, desde = null, semAviso = false, semAvisoCliente = false } = {}) {
      const ordem = feito ? 'feito_em desc' : 'quando asc';
      const ouNulo = (d) => (d ? iso(d) : null);
      const r = await q(
        'listarRetornos',
        `select * from public.caju_crm_retornos where (feito_em is not null) = $1 and ($2::uuid is null or lead_id = $2) and ($4::text is null or responsavel_email = $4) and ($5::timestamptz is null or quando <= $5) and ($6::timestamptz is null or quando >= $6) and (not $7 or avisado_em is null) and (not $8 or cliente_avisado_em is null) order by ${ordem} limit $3`,
        [feito, leadId, Math.min(limite, 2000), responsavel, ouNulo(ate), ouNulo(desde), semAviso, semAvisoCliente],
      );
      return r.rows.map(retorno);
    },

    async contarRetornosPendentes(leadId = null) {
      return (await q('contarRetornosPendentes', 'select count(*)::int as n from public.caju_crm_retornos where feito_em is null and ($1::uuid is null or lead_id = $1)', [leadId])).rows[0].n;
    },

    async atualizarRetorno(id, campos) {
      const chaves = COLUNAS_RETORNO.filter((c) => c in campos);
      if (!chaves.length) return this.obterRetorno(id);
      const sets = chaves.map((c, i) => `${c} = $${i + 2}`).join(', ');
      const r = await q('atualizarRetorno', `update public.caju_crm_retornos set ${sets}, atualizado_em = now() where id = $1 returning *`, [id, ...chaves.map((c) => (c === 'quando' || c === 'feito_em' || c === 'avisado_em' || c === 'cliente_avisado_em') && campos[c] ? new Date(campos[c]).toISOString() : campos[c])]);
      return r.rows[0] ? retorno(r.rows[0]) : null;
    },

    /** Marca "avisado" UMA vez só (atômico no banco): devolve o retorno se esta chamada reservou o aviso; null se já foi avisado, concluído ou sumiu. */
    async reservarAvisoRetorno(id, em) {
      const r = (await q('reservarAvisoRetorno', 'update public.caju_crm_retornos set avisado_em = $2 where id = $1 and avisado_em is null and feito_em is null returning *', [id, new Date(em).toISOString()])).rows[0];
      return r ? retorno(r) : null;
    },

    /** Marca "cliente avisado" UMA vez só (atômico): devolve o retorno se esta chamada reservou; null se já avisado, concluído ou apagado. */
    async reservarAvisoClienteRetorno(id, em) {
      const r = (await q('reservarAvisoClienteRetorno', 'update public.caju_crm_retornos set cliente_avisado_em = $2 where id = $1 and cliente_avisado_em is null and feito_em is null returning *', [id, new Date(em).toISOString()])).rows[0];
      return r ? retorno(r) : null;
    },

    async removerRetorno(id) {
      return (await q('removerRetorno', 'delete from public.caju_crm_retornos where id = $1', [id])).rowCount > 0;
    },

    // ───────── ligações pelo painel (Twilio) ─────────
    async criarLigacao({ leadId = null, numero, nome = '', membroEmail, membroNome = '' }) {
      // lead_id desconhecido (cliente apagado no meio do caminho) vira "sem cliente", nunca erro.
      const r = (await q('criarLigacao', 'insert into public.caju_ligacoes (lead_id, numero, nome, membro_email, membro_nome) values ((select id from public.caju_crm_leads where id = $1), $2, $3, $4, $5) returning *', [leadId, numero, nome, membroEmail, membroNome])).rows[0];
      return ligacao(r);
    },

    async obterLigacao(id) {
      return ligacao((await q('obterLigacao', 'select * from public.caju_ligacoes where id = $1', [id])).rows[0]);
    },

    /** Passa de "preparada" para "chamando" UMA vez só (atômico no banco): devolve null se já foi usada. */
    async iniciarLigacao(id, { callSid, em }) {
      return ligacao((await q('iniciarLigacao', `update public.caju_ligacoes set status = 'chamando', call_sid = $2, iniciada_em = $3 where id = $1 and status = 'preparada' returning *`, [id, callSid, new Date(em).toISOString()])).rows[0]);
    },

    async atualizarLigacao(id, campos) {
      const chaves = COLUNAS_LIGACAO.filter((c) => c in campos);
      if (!chaves.length) return this.obterLigacao(id);
      const sets = chaves.map((c, i) => `${c} = $${i + 2}`).join(', ');
      const r = await q('atualizarLigacao', `update public.caju_ligacoes set ${sets} where id = $1 returning *`, [id, ...chaves.map((c) => (c === 'encerrada_em' && campos[c] ? new Date(campos[c]).toISOString() : campos[c]))]);
      return ligacao(r.rows[0]);
    },

    async listarLigacoes({ numero = null, limite = 20 } = {}) {
      const r = await q('listarLigacoes', 'select * from public.caju_ligacoes where ($1::text is null or numero = $1) order by criado_em desc limit $2', [numero, Math.min(limite, 200)]);
      return r.rows.map(ligacao);
    },

    async contarLigacoesDesde(desdeIso) {
      return (await q('contarLigacoesDesde', 'select count(*)::int as n from public.caju_ligacoes where criado_em >= $1', [new Date(desdeIso).toISOString()])).rows[0].n;
    },

    /** Ligações a clientes do CRM desde um instante (só o que decide o desfecho de um retorno: cliente, estado e hora). */
    async ligacoesDosClientes({ leadIds, desde }) {
      if (!leadIds.length) return [];
      const r = await q('ligacoesDosClientes', `select lead_id, status, criado_em from public.caju_ligacoes where lead_id = any($1::uuid[]) and criado_em >= $2 and status in ('atendida', 'nao-atendida', 'ocupado', 'cancelada')`, [leadIds, new Date(desde).toISOString()]);
      return r.rows.map((l) => ({ ...l, criado_em: iso(l.criado_em) }));
    },

    // ───────── SDR IA: conversa e conhecimento ─────────
    /** Cria uma conversa (pública). Nunca se apaga. */
    async criarConversaSdrIa({ titulo, criadaPorEmail, criadaPorNome = '' }) {
      const r = await q('criarConversaSdrIa', 'insert into public.caju_sdria_conversas (titulo, criada_por_email, criada_por_nome) values ($1, $2, $3) returning *', [titulo, criadaPorEmail, criadaPorNome]);
      return conversaSdrIa(r.rows[0]);
    },

    async obterConversaSdrIa(id) {
      return conversaSdrIa((await q('obterConversaSdrIa', 'select * from public.caju_sdria_conversas where id = $1', [id])).rows[0]);
    },

    /** As mais recentes primeiro (pela última mensagem). */
    async listarConversasSdrIa({ limite = 100 } = {}) {
      return (await q('listarConversasSdrIa', 'select * from public.caju_sdria_conversas order by atualizada_em desc, criada_em desc limit $1', [Math.min(limite, 500)])).rows.map(conversaSdrIa);
    },

    /** Guarda uma mensagem do chat (só inclusão: o usuário do app não tem update nem delete na tabela) e marca a conversa como mexida agora. */
    async registrarMensagemSdrIa({ conversaId, autorEmail, autorNome = '', papel, texto, em = null }) {
      const quando = em ? new Date(em).toISOString() : null;
      const r = await q('registrarMensagemSdrIa', 'insert into public.caju_sdria_mensagens (conversa_id, autor_email, autor_nome, papel, texto, criado_em) values ($1, $2, $3, $4, $5, coalesce($6::timestamptz, now())) returning *', [conversaId, autorEmail, autorNome, papel, texto, quando]);
      await q('tocarConversaSdrIa', 'update public.caju_sdria_conversas set atualizada_em = greatest(atualizada_em, $2::timestamptz) where id = $1', [conversaId, r.rows[0].criado_em]);
      return itemSdrIa(r.rows[0]);
    },

    /** As últimas `limite` mensagens DA CONVERSA, da mais antiga para a mais nova. */
    async listarMensagensSdrIa({ conversaId, limite = 200 } = {}) {
      const r = await q('listarMensagensSdrIa', 'select * from public.caju_sdria_mensagens where conversa_id = $1 order by criado_em desc, id desc limit $2', [conversaId, Math.min(limite, 1000)]);
      return r.rows.map(itemSdrIa).reverse();
    },

    /** Mensagens da EQUIPE desde um instante (de todos, ou só de uma pessoa). */
    async contarMensagensSdrIaDesde(desdeIso, autorEmail = null) {
      return (await q('contarMensagensSdrIaDesde', `select count(*)::int as n from public.caju_sdria_mensagens where papel = 'equipe' and criado_em >= $1 and ($2::text is null or autor_email = $2)`, [new Date(desdeIso).toISOString(), autorEmail])).rows[0].n;
    },

    async listarConhecimento({ apenasAtivos = false, limite = 400 } = {}) {
      const r = await q('listarConhecimento', 'select * from public.caju_sdria_conhecimento where (not $1 or ativo) order by atualizado_em desc limit $2', [apenasAtivos, Math.min(limite, 1000)]);
      return r.rows.map(itemSdrIa);
    },

    async obterConhecimento(id) {
      return itemSdrIa((await q('obterConhecimento', 'select * from public.caju_sdria_conhecimento where id = $1', [id])).rows[0]);
    },

    async contarConhecimento() {
      return (await q('contarConhecimento', 'select count(*)::int as n from public.caju_sdria_conhecimento')).rows[0].n;
    },

    async criarConhecimento({ tipo, titulo, texto, fonteUrl = null, origem = 'equipe', ativo = true, criadoPor }) {
      const r = await q('criarConhecimento', 'insert into public.caju_sdria_conhecimento (tipo, titulo, texto, fonte_url, origem, ativo, criado_por) values ($1, $2, $3, $4, $5, $6, $7) returning *', [tipo, titulo, texto, fonteUrl, origem, ativo, criadoPor]);
      return itemSdrIa(r.rows[0]);
    },

    async atualizarConhecimento(id, campos) {
      const chaves = ['tipo', 'titulo', 'texto', 'ativo'].filter((c) => c in campos); // lista fixa: nome de coluna nunca vem do cliente
      if (!chaves.length) return this.obterConhecimento(id);
      const sets = chaves.map((c, i) => `${c} = $${i + 2}`).join(', ');
      const r = await q('atualizarConhecimento', `update public.caju_sdria_conhecimento set ${sets}, atualizado_em = now() where id = $1 returning *`, [id, ...chaves.map((c) => campos[c])]);
      return itemSdrIa(r.rows[0]);
    },

    async removerConhecimento(id) {
      return (await q('removerConhecimento', 'delete from public.caju_sdria_conhecimento where id = $1', [id])).rowCount > 0;
    },

    // ───────── KPI: ações da equipe e leitura dos números ─────────
    /** Guarda uma ação (só inclusão: o usuário do app não tem update nem delete nesta tabela). */
    async registrarAcaoSdr({ membroEmail, membroNome = '', tipo, leadId = null, nicho = null, regiao = null, detalhes = {}, em = null }) {
      const r = await q(
        'registrarAcaoSdr',
        `insert into public.caju_sdr_acoes (membro_email, membro_nome, tipo, lead_id, nicho, regiao, detalhes, criado_em) values ($1, $2, $3, $4, $5, $6, $7::jsonb, coalesce($8::timestamptz, now())) returning *`,
        [membroEmail, membroNome, tipo, leadId, nicho, regiao, JSON.stringify(detalhes ?? {}), em ? new Date(em).toISOString() : null],
      );
      return acaoSdr(r.rows[0]);
    },

    /** Ações até `ate` (exclusivo), das mais antigas para as mais novas; no teto devolve as mais NOVAS e `cortado: true`. */
    async listarAcoesSdr({ ate = null, limite = 100_000 } = {}) {
      const r = await q('listarAcoesSdr', 'select * from public.caju_sdr_acoes where ($1::timestamptz is null or criado_em < $1) order by criado_em desc limit $2', [ate ? new Date(ate).toISOString() : null, limite + 1]);
      const cortado = r.rows.length > limite;
      return { linhas: r.rows.slice(0, limite).map(acaoSdr).reverse(), cortado };
    },

    /** Só o que identifica o contato (para saber se uma empresa da busca já está no CRM). */
    async listarContatosLeads() {
      return (await q('listarContatosLeads', 'select chave, whatsapp, telefone, instagram from public.caju_crm_leads limit $1', [LIMITE_LEADS * 4])).rows;
    },

    /** Só as colunas que os KPIs usam (nada de histórico, notas nem sócios). */
    async kpiLeads() {
      const r = await q('kpiLeads', 'select id, nome, nicho, categoria, regiao, seguidores, instagram, avaliacoes, nota, site, whatsapp, google_status, etapa, sdr_email, origem, criado_em, abordado_em from public.caju_crm_leads limit $1', [LIMITE_LEADS * 4]);
      return r.rows.map((l) => ({ ...l, nota: l.nota == null ? null : Number(l.nota), criado_em: iso(l.criado_em), abordado_em: tempo(l.abordado_em) }));
    },

    async kpiLigacoes({ ate = null, limite = 100_000 } = {}) {
      const r = await q('kpiLigacoes', 'select id, lead_id, membro_email, membro_nome, status, duracao_s, resultado, criado_em from public.caju_ligacoes where ($1::timestamptz is null or criado_em < $1) order by criado_em desc limit $2', [ate ? new Date(ate).toISOString() : null, limite]);
      return r.rows.map((l) => ({ ...l, duracao_s: Number(l.duracao_s), criado_em: iso(l.criado_em) })).reverse();
    },

    async kpiVendas({ ate = null } = {}) {
      const r = await q('kpiVendas', 'select lead_id, valor_centavos, criado_em from public.caju_crm_vendas where ($1::timestamptz is null or criado_em < $1) limit 50000', [ate ? new Date(ate).toISOString() : null]);
      return r.rows.map((v) => ({ lead_id: v.lead_id, valor_centavos: Number(v.valor_centavos), criado_em: iso(v.criado_em) }));
    },

    /** Vendas com quem registrou (nome) e o instante: só o que o Overview e o desempenho por pessoa usam. */
    async desempenhoVendas() {
      const r = await q('desempenhoVendas', 'select lead_id, valor_centavos, criado_por, criado_em from public.caju_crm_vendas limit 50000');
      return r.rows.map((v) => ({ lead_id: v.lead_id, valor_centavos: Number(v.valor_centavos), criado_por: v.criado_por, criado_em: iso(v.criado_em) }));
    },

    /** Reuniões (qualquer origem) criadas ou iniciadas a partir de `desde`: só id, situação e instantes. */
    async desempenhoAgendamentos({ desde }) {
      const r = await q('desempenhoAgendamentos', 'select id, status, origem, inicio, criado_em from public.caju_agendamentos where criado_em >= $1 or inicio >= $1 limit 50000', [new Date(desde).toISOString()]);
      return r.rows.map((a) => ({ id: a.id, status: a.status, origem: a.origem ?? 'site', inicio: iso(a.inicio), criado_em: iso(a.criado_em) }));
    },

    // ───────── modo SDR (prospecção automática com site pré-pronto) ─────────
    async obterSdrAuto() {
      return configSdrAuto((await q('obterSdrAuto', 'select * from public.caju_sdrauto_config where id = 1')).rows[0]);
    },

    /** Muda só os campos da lista fechada (cria a linha única se ainda não existe); devolve a configuração nova. */
    async salvarSdrAuto(campos) {
      const chaves = COLUNAS_CONFIG_SDRAUTO.filter((c) => c in campos);
      await q('salvarSdrAuto', 'insert into public.caju_sdrauto_config (id) values (1) on conflict (id) do nothing');
      if (chaves.length) {
        const sets = chaves.map((c, i) => `${c} = $${i + 1}${c === 'filtros' ? '::jsonb' : ''}`).join(', ');
        const valores = chaves.map((c) => (c === 'filtros' ? JSON.stringify(campos[c] ?? {}) : c === 'proximo_em' && campos[c] ? iso(campos[c]) : campos[c] ?? null));
        await q('salvarSdrAuto', `update public.caju_sdrauto_config set ${sets}, atualizado_em = now() where id = 1`, valores);
      }
      return this.obterSdrAuto();
    },

    /** Põe a empresa na fila. Devolve null se ela já está na fila (ou já foi enviada): índice único parcial. */
    async criarItemSdrAuto({ chave, nome, empresa, nicho = null, regiao = null }) {
      const r = await q('criarItemSdrAuto', 'insert into public.caju_sdrauto_fila (chave, nome, empresa, nicho, regiao) values ($1, $2, $3::jsonb, $4, $5) on conflict do nothing returning *', [chave, nome, JSON.stringify(empresa), nicho, regiao]);
      return itemSdrAuto(r.rows[0]);
    },

    async obterItemSdrAuto(id) {
      return itemSdrAuto((await q('obterItemSdrAuto', 'select * from public.caju_sdrauto_fila where id = $1', [id])).rows[0]);
    },

    async atualizarItemSdrAuto(id, campos) {
      const chaves = COLUNAS_FILA_SDRAUTO.filter((c) => c in campos);
      if (!chaves.length) return this.obterItemSdrAuto(id);
      const sets = chaves.map((c, i) => `${c} = $${i + 2}`).join(', ');
      const r = await q('atualizarItemSdrAuto', `update public.caju_sdrauto_fila set ${sets}, atualizado_em = now() where id = $1 returning *`, [id, ...chaves.map((c) => campos[c] ?? null)]);
      return itemSdrAuto(r.rows[0]);
    },

    /** Passa de um dos estados `de` para `para` UMA vez só (atômico no banco). */
    async reservarItemSdrAuto(id, de, para) {
      return itemSdrAuto((await q('reservarItemSdrAuto', 'update public.caju_sdrauto_fila set estado = $3, atualizado_em = now() where id = $1 and estado = any($2::text[]) returning *', [id, de, para])).rows[0]);
    },

    async listarFilaSdrAuto({ estados, limite = 100 }) {
      return (await q('listarFilaSdrAuto', 'select * from public.caju_sdrauto_fila where estado = any($1::text[]) order by criado_em asc limit $2', [estados, limite])).rows.map(itemSdrAuto);
    },

    async listarRecentesSdrAuto({ limite = 20 }) {
      return (await q('listarRecentesSdrAuto', 'select * from public.caju_sdrauto_fila order by atualizado_em desc limit $1', [limite])).rows.map(itemSdrAuto);
    },

    async contarFilaSdrAutoDesde(desdeIso, estado) {
      return Number((await q('contarFilaSdrAutoDesde', 'select count(*) as n from public.caju_sdrauto_fila where estado = $2 and atualizado_em >= $1', [iso(desdeIso), estado])).rows[0].n);
    },

    async chavesJaNaFilaSdrAuto(chaves) {
      if (!chaves.length) return [];
      return (await q('chavesJaNaFilaSdrAuto', 'select distinct chave from public.caju_sdrauto_fila where chave = any($1::text[])', [chaves])).rows.map((r) => r.chave);
    },

    async nomesRecentesSdrAuto({ limite = 60 }) {
      return (await q('nomesRecentesSdrAuto', 'select nome from public.caju_sdrauto_fila order by criado_em desc limit $1', [limite])).rows.map((r) => r.nome);
    },

    // ───────── links curtos (/l/<código>) ─────────
    /** Devolve false se o código já existe (quem chama sorteia outro). */
    async criarLinkCurto({ codigo, destino }) {
      return (await q('criarLinkCurto', 'insert into public.caju_links (codigo, destino) values ($1, $2) on conflict do nothing returning codigo', [codigo, destino])).rows.length === 1;
    },

    /** Destino do link (ou null). `contar` soma um clique. */
    async abrirLinkCurto(codigo, { contar = false } = {}) {
      const sql = contar ? 'update public.caju_links set cliques = cliques + 1, ultimo_clique = now() where codigo = $1 returning destino' : 'select destino from public.caju_links where codigo = $1';
      return (await q('abrirLinkCurto', sql, [codigo])).rows[0]?.destino ?? null;
    },

    async linksCurtos(codigos) {
      if (!codigos.length) return [];
      return (await q('linksCurtos', 'select * from public.caju_links where codigo = any($1::text[])', [codigos])).rows.map(linkCurto);
    },

    // ───────── prospecção automática (SDR por WhatsApp) ─────────
    /** Cria a prospecção. Devolve null se esta ligação já gerou uma ou se o número já tem uma ativa (índices únicos parciais). */
    async criarProspeccao({ chave, numero, leadId = null, ligacaoId = null, nome = '', responsavel, proximoEm = null, contexto = {} }) {
      const r = (
        await q(
          'criarProspeccao',
          `insert into public.caju_prospeccoes (chave, numero, lead_id, ligacao_id, nome, responsavel_email, proximo_em, contexto)
           values ($1, $2, (select id from public.caju_crm_leads where id = $3), (select id from public.caju_ligacoes where id = $4), $5, $6, $7, $8::jsonb)
           on conflict do nothing returning *`,
          [chave, numero, leadId, ligacaoId, nome, responsavel, proximoEm ? new Date(proximoEm).toISOString() : null, JSON.stringify(contexto)],
        )
      ).rows[0];
      return prospeccao(r);
    },

    async obterProspeccao(id) {
      return prospeccao((await q('obterProspeccao', 'select * from public.caju_prospeccoes where id = $1', [id])).rows[0]);
    },

    async atualizarProspeccao(id, campos) {
      const chaves = COLUNAS_PROSPECCAO.filter((c) => c in campos);
      if (!chaves.length) return this.obterProspeccao(id);
      const sets = chaves.map((c, i) => `${c} = $${i + 2}${c === 'contexto' ? '::jsonb' : ''}`).join(', ');
      const valores = chaves.map((c) => (c === 'contexto' ? JSON.stringify(campos[c]) : TEMPOS_PROSPECCAO.includes(c) && campos[c] ? new Date(campos[c]).toISOString() : campos[c]));
      const r = await q('atualizarProspeccao', `update public.caju_prospeccoes set ${sets}, atualizado_em = now() where id = $1 returning *`, [id, ...valores]);
      return prospeccao(r.rows[0]);
    },

    /** Passa de um dos estados `de` para `para` UMA vez só (atômico no banco): devolve null se outra rodada chegou primeiro. */
    async reservarProspeccao(id, de, para) {
      return prospeccao((await q('reservarProspeccao', 'update public.caju_prospeccoes set estado = $3, atualizado_em = now() where id = $1 and estado = any($2::text[]) returning *', [id, de, para])).rows[0]);
    },

    async prospeccaoAtiva(chave) {
      return prospeccao((await q('prospeccaoAtiva', `select * from public.caju_prospeccoes where chave = $1 and estado <> 'encerrado' limit 1`, [chave])).rows[0]);
    },

    /** As ativas e as que mudaram depois de `desdeIso` (o servidor monta o índice por número com isto). */
    async listarProspeccoesDesde(desdeIso) {
      return (await q('listarProspeccoesDesde', `select * from public.caju_prospeccoes where estado <> 'encerrado' or atualizado_em >= $1 order by criado_em limit 1000`, [new Date(desdeIso).toISOString()])).rows.map(prospeccao);
    },

    /** A mais recente deste número, em qualquer estado. */
    async ultimaProspeccao(chave) {
      return prospeccao((await q('ultimaProspeccao', 'select * from public.caju_prospeccoes where chave = $1 order by criado_em desc limit 1', [chave])).rows[0]);
    },

    /** O que o servidor precisa fazer agora: aberturas e lembretes na hora + envios que travaram (`enviando` há mais de `presaMin` minutos). */
    async listarProspeccoesDevidas({ agora: t, limite = 20, presaMin = 10 }) {
      const ate = new Date(t).toISOString();
      const presa = new Date(+new Date(t) - presaMin * 60_000).toISOString();
      const r = await q(
        'listarProspeccoesDevidas',
        `select * from public.caju_prospeccoes
          where (estado in ('abertura-pendente', 'aguardando', 'conversando', 'agendado') and proximo_em is not null and proximo_em <= $1)
             or (estado = 'enviando' and atualizado_em <= $2)
          order by coalesce(proximo_em, atualizado_em) limit $3`,
        [ate, presa, Math.min(limite, 100)],
      );
      return r.rows.map(prospeccao);
    },

    /** Este número pediu para parar (permanente) ou recusou depois de `recusouDesdeIso`? */
    async numeroBloqueado(chave, recusouDesdeIso) {
      const desde = new Date(recusouDesdeIso).toISOString();
      // o "pare" dito no follow-up também vale para toda prospecção: as duas tabelas são lidas
      const r = await q('numeroBloqueado', `select 1 from public.caju_prospeccoes where chave = $1 and (motivo_fim = 'pediu-parar' or (motivo_fim = 'recusou' and atualizado_em >= $2))
        union all select 1 from public.caju_followups where chave = $1 and (motivo_fim = 'pediu-parar' or (motivo_fim = 'recusou' and atualizado_em >= $2)) limit 1`, [chave, desde]);
      return r.rows.length > 0;
    },

    // ───────── resultado da reunião ─────────
    async obterResultado(agendamentoId) {
      return resultado((await q('obterResultado', `select ${SELECT_RESULTADO} from public.caju_reuniao_resultados r where r.agendamento_id = $1`, [agendamentoId])).rows[0]);
    },

    /** Cria o resultado da reunião ou atualiza o que já existe (no máximo um por reunião). Mudou o dia de fechar ou o resultado: o aviso do dia vale de novo. */
    async salvarResultado({ agendamentoId, leadId = null, resultado: res, servico = null, valorCentavos = null, forma = null, parcelas = null, motivo = null, fechamentoEm = null, vendaId = null, motivoCliente = null, followupAuto = false, registradoPor }) {
      const r = await q(
        'salvarResultado',
        `insert into public.caju_reuniao_resultados as r (agendamento_id, lead_id, resultado, servico, valor_centavos, forma, parcelas, motivo, fechamento_em, venda_id, motivo_cliente, followup_auto, registrado_por)
         select $1::uuid, (select id from public.caju_crm_leads where id = $2::uuid), $3::text, $4::text, $5::bigint, $6::text, $7::integer, $8::text, $9::date, (select id from public.caju_crm_vendas where id = $10::uuid), $11::text, $12::boolean, $13::text
         where exists (select 1 from public.caju_agendamentos where id = $1::uuid)
         on conflict (agendamento_id) do update set
           lead_id = excluded.lead_id, resultado = excluded.resultado, servico = excluded.servico, valor_centavos = excluded.valor_centavos, forma = excluded.forma, parcelas = excluded.parcelas,
           motivo = excluded.motivo, venda_id = excluded.venda_id, motivo_cliente = excluded.motivo_cliente, followup_auto = excluded.followup_auto, registrado_por = excluded.registrado_por, atualizado_em = now(),
           fechamento_avisado_em = case when excluded.fechamento_em is distinct from r.fechamento_em or excluded.resultado <> r.resultado then null else r.fechamento_avisado_em end,
           fechamento_em = excluded.fechamento_em
         returning id`,
        [agendamentoId, leadId, res, servico, valorCentavos, forma, parcelas, motivo, fechamentoEm, vendaId, motivoCliente, followupAuto, registradoPor],
      );
      return r.rows[0] ? this.obterResultado(agendamentoId) : null;
    },

    /** Só o que o servidor muda sozinho depois (o que o cliente disse no follow-up). */
    async atualizarResultado(agendamentoId, campos) {
      const chaves = ['motivo_cliente', 'motivo'].filter((c) => c in campos);
      if (!chaves.length) return this.obterResultado(agendamentoId);
      const sets = chaves.map((c, i) => `${c} = $${i + 2}`).join(', ');
      await q('atualizarResultado', `update public.caju_reuniao_resultados set ${sets}, atualizado_em = now() where agendamento_id = $1`, [agendamentoId, ...chaves.map((c) => campos[c])]);
      return this.obterResultado(agendamentoId);
    },

    async listarResultados(agendamentoIds) {
      if (!agendamentoIds.length) return [];
      return (await q('listarResultados', `select ${SELECT_RESULTADO} from public.caju_reuniao_resultados r where r.agendamento_id = any($1::uuid[])`, [agendamentoIds])).rows.map(resultado);
    },

    /** Vendas agendadas (com os dados da reunião), pelo dia de fechar. */
    async listarVendasAgendadas({ limite = 500 } = {}) {
      const linhas = (await q('listarVendasAgendadas', `select ${SELECT_RESULTADO}, to_jsonb(a) as agendamento from public.caju_reuniao_resultados r join public.caju_agendamentos a on a.id = r.agendamento_id where r.resultado = 'venda-agendada' order by r.fechamento_em asc limit $1`, [Math.min(limite, 1000)])).rows;
      return linhas.map(({ agendamento, ...r }) => ({ ...resultado(r), agendamento: normalizar(agendamento) }));
    },

    /** O aviso do dia de fechar sai UMA vez só (atômico): devolve null se outra rodada chegou primeiro. */
    async reservarAvisoFechamento(agendamentoId) {
      const r = await q('reservarAvisoFechamento', `update public.caju_reuniao_resultados set fechamento_avisado_em = now() where agendamento_id = $1 and resultado = 'venda-agendada' and fechamento_avisado_em is null returning id`, [agendamentoId]);
      return r.rows[0] ? this.obterResultado(agendamentoId) : null;
    },

    /** Reuniões confirmadas que já começaram (até `dias` atrás) e ainda não têm resultado. */
    async listarReunioesSemResultado({ agora, dias = 30, limite = 100 }) {
      const ate = new Date(agora).toISOString();
      const desde = new Date(+new Date(agora) - dias * 86_400_000).toISOString();
      return (await q('listarReunioesSemResultado', `select a.* from public.caju_agendamentos a where a.status = 'confirmado' and a.inicio <= $1 and a.inicio >= $2 and not exists (select 1 from public.caju_reuniao_resultados r where r.agendamento_id = a.id) order by a.inicio desc limit $3`, [ate, desde, limite])).rows.map(normalizar);
    },

    // ───────── follow-up automático ─────────
    /** Cria o follow-up. Devolve null se o número já tem um ativo (nunca duas conversas ao mesmo tempo). */
    async criarFollowup({ chave, numero, agendamentoId = null, leadId = null, nome = '', responsavel, proximoEm = null, contexto = {} }) {
      const r = (
        await q(
          'criarFollowup',
          `insert into public.caju_followups (chave, numero, agendamento_id, lead_id, nome, responsavel_email, proximo_em, contexto)
           values ($1, $2, (select id from public.caju_agendamentos where id = $3), (select id from public.caju_crm_leads where id = $4), $5, $6, $7, $8::jsonb)
           on conflict do nothing returning *`,
          [chave, numero, agendamentoId, leadId, nome, responsavel, proximoEm ? new Date(proximoEm).toISOString() : null, JSON.stringify(contexto)],
        )
      ).rows[0];
      return followup(r);
    },

    async obterFollowup(id) {
      return followup((await q('obterFollowup', 'select * from public.caju_followups where id = $1', [id])).rows[0]);
    },

    async atualizarFollowup(id, campos) {
      const chaves = COLUNAS_FOLLOWUP.filter((c) => c in campos);
      if (!chaves.length) return this.obterFollowup(id);
      const sets = chaves.map((c, i) => `${c} = $${i + 2}${c === 'contexto' ? '::jsonb' : ''}`).join(', ');
      const valores = chaves.map((c) => (c === 'contexto' ? JSON.stringify(campos[c]) : TEMPOS_FOLLOWUP.includes(c) && campos[c] ? new Date(campos[c]).toISOString() : campos[c]));
      return followup((await q('atualizarFollowup', `update public.caju_followups set ${sets}, atualizado_em = now() where id = $1 returning *`, [id, ...valores])).rows[0]);
    },

    /** Passa de um dos estados `de` para `para` UMA vez só (atômico no banco). */
    async reservarFollowup(id, de, para) {
      return followup((await q('reservarFollowup', 'update public.caju_followups set estado = $3, atualizado_em = now() where id = $1 and estado = any($2::text[]) returning *', [id, de, para])).rows[0]);
    },

    async followupAtivo(chave) {
      return followup((await q('followupAtivo', `select * from public.caju_followups where chave = $1 and estado <> 'encerrado' limit 1`, [chave])).rows[0]);
    },

    /** O mais recente deste número, em qualquer estado. */
    async ultimoFollowup(chave) {
      return followup((await q('ultimoFollowup', 'select * from public.caju_followups where chave = $1 order by criado_em desc limit 1', [chave])).rows[0]);
    },

    /** Os ativos e os que mudaram depois de `desdeIso` (o servidor monta o índice por número com isto). */
    async listarFollowupsDesde(desdeIso) {
      return (await q('listarFollowupsDesde', `select * from public.caju_followups where estado <> 'encerrado' or atualizado_em >= $1 order by criado_em limit 1000`, [new Date(desdeIso).toISOString()])).rows.map(followup);
    },

    /** O que o servidor precisa fazer agora: 1ª mensagem e lembretes na hora + envios que travaram (`enviando` há mais de `presaMin` minutos). */
    async listarFollowupsDevidos({ agora, limite = 20, presaMin = 10 }) {
      const t = new Date(agora);
      const presa = new Date(+t - presaMin * 60_000).toISOString();
      return (
        await q(
          'listarFollowupsDevidos',
          `select * from public.caju_followups where (estado in ('pendente', 'aguardando', 'conversando') and proximo_em is not null and proximo_em <= $1) or (estado = 'enviando' and atualizado_em <= $2) order by coalesce(proximo_em, atualizado_em) asc limit $3`,
          [t.toISOString(), presa, limite],
        )
      ).rows.map(followup);
    },

    /** O follow-up mais recente de cada reunião (para a lista da aba Reuniões mostrar o andamento). */
    async listarFollowupsPorAgendamento(agendamentoIds) {
      if (!agendamentoIds.length) return [];
      return (await q('listarFollowupsPorAgendamento', 'select distinct on (agendamento_id) * from public.caju_followups where agendamento_id = any($1::uuid[]) order by agendamento_id, criado_em desc', [agendamentoIds])).rows.map(followup);
    },

    async contarFollowupsDesde(desdeIso) {
      return (await q('contarFollowupsDesde', 'select count(*)::int as n from public.caju_followups where criado_em >= $1', [new Date(desdeIso).toISOString()])).rows[0].n;
    },

    async contarProspeccoesDesde(desdeIso) {
      return (await q('contarProspeccoesDesde', 'select count(*)::int as n from public.caju_prospeccoes where criado_em >= $1', [new Date(desdeIso).toISOString()])).rows[0].n;
    },

    async listarArquivos(leadId) {
      return (await q('listarArquivos', 'select id, lead_id, nome, tipo, tamanho, enviado_por, criado_em from public.caju_crm_arquivos where lead_id = $1 order by criado_em asc limit 100', [leadId])).rows.map((a) => ({ ...a, criado_em: iso(a.criado_em) }));
    },

    async obterArquivo(id) {
      const a = (await q('obterArquivo', 'select * from public.caju_crm_arquivos where id = $1', [id])).rows[0];
      return a ? { ...a, conteudo: Buffer.from(a.conteudo), criado_em: iso(a.criado_em) } : null;
    },

    async criarArquivo({ leadId, nome, tipo, conteudo, enviadoPor }) {
      try {
        const a = (
          await q(
            'criarArquivo',
            `insert into public.caju_crm_arquivos (lead_id, nome, tipo, tamanho, conteudo, enviado_por) values ($1, $2, $3, $4, $5, $6)
             returning id, lead_id, nome, tipo, tamanho, enviado_por, criado_em`,
            [leadId, nome, tipo, conteudo.length, conteudo, enviadoPor],
          )
        ).rows[0];
        return { ...a, criado_em: iso(a.criado_em) };
      } catch (erro) {
        if (erro.cause?.code === '23503') return null;
        throw erro;
      }
    },

    async removerArquivo(id) {
      return (await q('removerArquivo', 'delete from public.caju_crm_arquivos where id = $1', [id])).rowCount > 0;
    },

    // ───────── apresentações (PDFs que o anfitrião mostra na sala de reunião) ─────────
    async criarApresentacao({ titulo, nomeArquivo, pdf, sha256, paginas, criadoPor, criadoPorNome = '' }) {
      const r = await q(
        'criarApresentacao',
        `insert into public.caju_apresentacoes (titulo, nome_arquivo, pdf, pdf_sha256, tamanho, paginas, criado_por, criado_por_nome)
         values ($1, $2, $3, $4, $5, $6, $7, $8) returning ${SELECT_APRESENTACAO}`,
        [titulo, nomeArquivo, pdf, sha256, pdf.length, paginas, criadoPor, criadoPorNome],
      );
      return apresentacao(r.rows[0]);
    },

    async listarApresentacoes() {
      return (await q('listarApresentacoes', `select ${SELECT_APRESENTACAO} from public.caju_apresentacoes order by criado_em desc, id limit 100`)).rows.map(apresentacao);
    },

    async obterApresentacao(id, { completo = false } = {}) {
      const colunas = completo ? `${SELECT_APRESENTACAO}, pdf` : SELECT_APRESENTACAO;
      const r = (await q('obterApresentacao', `select ${colunas} from public.caju_apresentacoes where id = $1`, [id])).rows[0];
      return r && completo ? { ...apresentacao(r), pdf: bufferOuNulo(r.pdf) } : apresentacao(r);
    },

    async renomearApresentacao(id, titulo) {
      return apresentacao((await q('renomearApresentacao', `update public.caju_apresentacoes set titulo = $2, atualizado_em = now() where id = $1 returning ${SELECT_APRESENTACAO}`, [id, titulo])).rows[0]);
    },

    async removerApresentacao(id) {
      return (await q('removerApresentacao', 'delete from public.caju_apresentacoes where id = $1', [id])).rowCount > 0;
    },

    // ───────── contratos (PDF anexado ao cliente, enviado por e-mail e assinado pelo representante legal) ─────────
    async criarContrato({ leadId, nome, pdf, sha256, paginas, cajuNome, cajuCargo, cajuAssinatura, cajuAssinouEm, criadoPor, criadoPorNome = '' }) {
      try {
        const r = await q(
          'criarContrato',
          `insert into public.caju_contratos (lead_id, nome, pdf, pdf_sha256, tamanho, paginas, caju_nome, caju_cargo, caju_assinatura, caju_assinou_em, criado_por, criado_por_nome)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning ${SELECT_CONTRATO}`,
          [leadId, nome, pdf, sha256, pdf.length, paginas, cajuNome, cajuCargo, cajuAssinatura, new Date(cajuAssinouEm ?? Date.now()).toISOString(), criadoPor, criadoPorNome],
        );
        return contrato(r.rows[0]);
      } catch (erro) {
        if (erro.cause?.code === '23503') return null; // cliente que não existe
        throw erro;
      }
    },

    async listarContratos(leadId) {
      return (await q('listarContratos', `select ${SELECT_CONTRATO} from public.caju_contratos where lead_id = $1 order by criado_em desc limit 50`, [leadId])).rows.map(contrato);
    },

    async obterContrato(id, { completo = false } = {}) {
      const colunas = completo ? `${SELECT_CONTRATO}, pdf, caju_assinatura, pdf_assinado, token_hash` : SELECT_CONTRATO;
      const r = (await q('obterContrato', `select ${colunas} from public.caju_contratos where id = $1`, [id])).rows[0];
      return r && completo ? { ...contrato(r), pdf: bufferOuNulo(r.pdf), caju_assinatura: bufferOuNulo(r.caju_assinatura), pdf_assinado: bufferOuNulo(r.pdf_assinado), token_hash: r.token_hash } : contrato(r);
    },

    async obterContratoPorToken(tokenHash, { completo = false } = {}) {
      const colunas = completo ? `${SELECT_CONTRATO}, pdf, caju_assinatura, pdf_assinado, token_hash` : SELECT_CONTRATO;
      const r = (await q('obterContratoPorToken', `select ${colunas} from public.caju_contratos where token_hash = $1`, [tokenHash])).rows[0];
      return r && completo ? { ...contrato(r), pdf: bufferOuNulo(r.pdf), caju_assinatura: bufferOuNulo(r.caju_assinatura), pdf_assinado: bufferOuNulo(r.pdf_assinado), token_hash: r.token_hash } : contrato(r);
    },

    async enviarContrato(id, { tokenHash, para, em, expiraEm }) {
      return contrato(
        (
          await q(
            'enviarContrato',
            `update public.caju_contratos set status = 'enviado', token_hash = $2, enviado_para = $3, enviado_em = $4, expira_em = $5, envios = envios + 1, aberto_em = null, atualizado_em = now()
             where id = $1 and status in ('rascunho', 'enviado') returning ${SELECT_CONTRATO}`,
            [id, tokenHash, para, new Date(em).toISOString(), new Date(expiraEm).toISOString()],
          )
        ).rows[0],
      );
    },

    async desfazerEnvioContrato(id) {
      return contrato(
        (
          await q(
            'desfazerEnvioContrato',
            `update public.caju_contratos set status = 'rascunho', token_hash = null, enviado_para = null, enviado_em = null, expira_em = null, envios = 0, aberto_em = null, atualizado_em = now()
             where id = $1 and status = 'enviado' and envios = 1 returning ${SELECT_CONTRATO}`,
            [id],
          )
        ).rows[0],
      );
    },

    async registrarAberturaContrato(id, em) {
      return (await q('registrarAberturaContrato', `update public.caju_contratos set aberto_em = $2 where id = $1 and status = 'enviado' and aberto_em is null`, [id, new Date(em).toISOString()])).rowCount > 0;
    },

    /** A assinatura, num comando só: o contrato vira "assinado" e as provas são gravadas junto, ou nada acontece (a segunda tentativa recebe null). */
    async assinarContrato(id, { em, nome, cpf, cargo, ip, agente, pdfAssinado, sha256Assinado, baixarAte, provas }) {
      const instante = new Date(em).toISOString();
      const r = await q(
        'assinarContrato',
        `with c as (
           update public.caju_contratos
              set status = 'assinado', assinado_em = $2::timestamptz, signatario_nome = $3, signatario_cpf = $4, signatario_cargo = $5, assinado_ip = $6, assinado_agente = $7,
                  pdf_assinado = $8, pdf_assinado_sha256 = $9, expira_em = $10::timestamptz, atualizado_em = $2::timestamptz
            where id = $1 and status = 'enviado' and expira_em > $2::timestamptz
            returning ${SELECT_CONTRATO}
         ), p as (
           insert into public.caju_contrato_provas (contrato_id, rg_frente, rg_verso, selfie, assinatura) select id, $11, $12, $13, $14 from c
         )
         select * from c`,
        [id, instante, nome, cpf, cargo, ip ?? null, agente ?? null, pdfAssinado, sha256Assinado, new Date(baixarAte).toISOString(), provas.rgFrente, provas.rgVerso, provas.selfie, provas.assinatura],
      );
      return contrato(r.rows[0]);
    },

    async cancelarContrato(id) {
      return contrato((await q('cancelarContrato', `update public.caju_contratos set status = 'cancelado', token_hash = null, atualizado_em = now() where id = $1 and status in ('rascunho', 'enviado') returning ${SELECT_CONTRATO}`, [id])).rows[0]);
    },

    async removerContrato(id) {
      return (await q('removerContrato', `delete from public.caju_contratos where id = $1 and status in ('rascunho', 'cancelado')`, [id])).rowCount > 0;
    },

    async obterProvasContrato(id) {
      return (await q('obterProvasContrato', 'select rg_frente, rg_verso, selfie, assinatura, criado_em from public.caju_contrato_provas where contrato_id = $1', [id])).rows[0] ?? null;
    },

    async registrarEventoContrato({ contratoId, tipo, por = null, ip = null, detalhes = {}, em }) {
      try {
        const r = await q('registrarEventoContrato', 'insert into public.caju_contrato_eventos (contrato_id, tipo, por, ip, detalhes, em) values ($1, $2, $3, $4, $5::jsonb, $6) returning contrato_id, tipo, por, ip, detalhes, em', [contratoId, tipo, por, ip, JSON.stringify(detalhes ?? {}), new Date(em ?? Date.now()).toISOString()]);
        return { ...r.rows[0], em: iso(r.rows[0].em) };
      } catch (erro) {
        if (erro.cause?.code === '23503') return null;
        throw erro;
      }
    },

    async listarEventosContrato(contratoId) {
      return (await q('listarEventosContrato', 'select contrato_id, tipo, por, ip, detalhes, em from public.caju_contrato_eventos where contrato_id = $1 order by em asc, id asc limit 200', [contratoId])).rows.map((e) => ({ ...e, em: iso(e.em) }));
    },

    async somarCopiaContrato(id, maximo) {
      return contrato((await q('somarCopiaContrato', `update public.caju_contratos set copias = copias + 1 where id = $1 and status = 'assinado' and copias < $2 returning ${SELECT_CONTRATO}`, [id, maximo])).rows[0]);
    },

    async temContratoAssinado(leadId) {
      return (await q('temContratoAssinado', `select 1 from public.caju_contratos where lead_id = $1 and status = 'assinado' limit 1`, [leadId])).rowCount > 0;
    },

    async obterConfigContrato() {
      const r = (await q('obterConfigContrato', 'select nome, cargo, assinatura, atualizado_por, atualizado_em from public.caju_contrato_config where id = 1', [])).rows[0];
      return r ? { ...r, assinatura: Buffer.from(r.assinatura), atualizado_em: iso(r.atualizado_em) } : null;
    },

    async salvarConfigContrato({ nome, cargo, assinatura, por }) {
      const r = (
        await q(
          'salvarConfigContrato',
          `insert into public.caju_contrato_config (id, nome, cargo, assinatura, atualizado_por) values (1, $1, $2, $3, $4)
           on conflict (id) do update set nome = excluded.nome, cargo = excluded.cargo, assinatura = excluded.assinatura, atualizado_por = excluded.atualizado_por, atualizado_em = now()
           returning nome, cargo, assinatura, atualizado_por, atualizado_em`,
          [nome, cargo, assinatura, por],
        )
      ).rows[0];
      return { ...r, assinatura: Buffer.from(r.assinatura), atualizado_em: iso(r.atualizado_em) };
    },

    // ───────── conversas do WhatsApp (aba Suporte; o texto chega aqui JÁ cifrado, ver lib/cofre.js) ─────────
    /** Grava a mensagem e cria/atualiza a conversa dela, tudo num comando só (atômico). Repetida = ignorada. */
    async zapGravarMensagem({ chat, msg }) {
      await q(
        'zapGravarMensagem',
        `with c as (
           insert into public.caju_zap_conversas (id, jid, numero, nome, dono_numero, nao_lidas, ultimo_em)
           values ($1::text, $2::text, $3::text, $4::text, $5::text, $6::int, $7::timestamptz)
           on conflict (id) do update set
             nome = coalesce(excluded.nome, public.caju_zap_conversas.nome),
             dono_numero = coalesce(excluded.dono_numero, public.caju_zap_conversas.dono_numero),
             nao_lidas = excluded.nao_lidas,
             ultimo_em = greatest(public.caju_zap_conversas.ultimo_em, excluded.ultimo_em)
           returning id
         )
         insert into public.caju_zap_mensagens (chat_id, msg_id, de_mim, texto_cifrado, midia, em)
         select id, $8::text, $9::boolean, $10::text, $11::boolean, $12::timestamptz from c
         on conflict (chat_id, msg_id) do nothing`,
        [chat.id, chat.jid, chat.numero, chat.nome, chat.donoNumero, chat.naoLidas, iso(chat.ultimoEm), msg.id, msg.deMim, msg.textoCifrado, msg.midia, iso(msg.em)],
      );
    },

    /** Áudio da mensagem (bytes JÁ cifrados). Uma vez só; sem a mensagem (apagada nesse meio tempo) a chave estrangeira recusa e vira `false`. */
    async zapGravarAudio({ chatId, msgId, mime, segundos, dados }) {
      try {
        return ((await q('zapGravarAudio', 'insert into public.caju_zap_audios (chat_id, msg_id, mime, segundos, dados) values ($1, $2, $3, $4, $5) on conflict (chat_id, msg_id) do nothing', [chatId, msgId, mime, segundos, dados])).rowCount ?? 0) > 0;
      } catch (e) {
        if (e?.cause?.code === '23503') return false; // a mensagem já não existe
        throw e;
      }
    },

    async zapObterAudio(chatId, msgId) {
      const r = (await q('zapObterAudio', 'select mime, segundos, dados from public.caju_zap_audios where chat_id = $1 and msg_id = $2', [chatId, msgId])).rows[0];
      return r ? { mime: r.mime, segundos: Number(r.segundos), dados: Buffer.from(r.dados) } : null;
    },

    async zapBytesDeAudios() {
      return Number((await q('zapBytesDeAudios', 'select coalesce(sum(octet_length(dados)), 0)::bigint as n from public.caju_zap_audios', [])).rows[0].n);
    },

    /** Só o que muda sem mensagem nova: nome do contato e contagem de não lidas. */
    async zapAtualizarConversa(id, { nome = null, naoLidas = null } = {}) {
      await q('zapAtualizarConversa', 'update public.caju_zap_conversas set nome = coalesce($2::text, nome), nao_lidas = coalesce($3::int, nao_lidas) where id = $1', [id, nome, naoLidas]);
    },

    async zapApagarMensagens(chatId, msgIds) {
      if (!msgIds.length) return 0;
      return (await q('zapApagarMensagens', 'delete from public.caju_zap_mensagens where chat_id = $1 and msg_id = any($2::text[])', [chatId, msgIds])).rowCount ?? 0;
    },

    async zapApagarConversas(ids) {
      if (!ids.length) return 0;
      return (await q('zapApagarConversas', 'delete from public.caju_zap_conversas where id = any($1::text[])', [ids])).rowCount ?? 0; // as mensagens saem junto (on delete cascade)
    },

    /** Conversas ativas desde `desdeMs`, mais recentes primeiro, cada uma com as últimas `porConversa` mensagens em ordem cronológica. */
    async zapCarregar({ desdeMs, maxConversas, porConversa }) {
      const desde = iso(desdeMs);
      const cs = (await q('zapCarregar', 'select id, jid, numero, nome, dono_numero, nao_lidas, ultimo_em from public.caju_zap_conversas where ultimo_em >= $1 order by ultimo_em desc limit $2', [desde, maxConversas])).rows;
      if (!cs.length) return [];
      const ms = (
        await q(
          'zapCarregarMensagens',
          `select t.chat_id, t.msg_id, t.de_mim, t.texto_cifrado, t.midia, t.em, a.mime as audio_mime, a.segundos as audio_segundos from (
             select m.*, row_number() over (partition by chat_id order by em desc) as rn
             from public.caju_zap_mensagens m where chat_id = any($1::text[]) and em >= $2
           ) t left join public.caju_zap_audios a on a.chat_id = t.chat_id and a.msg_id = t.msg_id
           where t.rn <= $3 order by t.chat_id, t.em asc`,
          [cs.map((c) => c.id), desde, porConversa],
        )
      ).rows;
      const porChat = new Map(cs.map((c) => [c.id, []]));
      for (const m of ms) porChat.get(m.chat_id)?.push({ id: m.msg_id, deMim: m.de_mim, textoCifrado: m.texto_cifrado, midia: m.midia, em: new Date(m.em).getTime(), ...(m.audio_mime ? { audio: { mime: m.audio_mime, segundos: Number(m.audio_segundos) } } : {}) });
      return cs.map((c) => ({ id: c.id, jid: c.jid, numero: c.numero, nome: c.nome, donoNumero: c.dono_numero, naoLidas: Number(c.nao_lidas), ultimoEm: new Date(c.ultimo_em).getTime(), mensagens: porChat.get(c.id) }));
    },

    /** Retenção: apaga o que é anterior a `antesMs`. */
    async zapExpirar(antesMs) {
      const conversas = (await q('zapExpirarConversas', 'delete from public.caju_zap_conversas where ultimo_em < $1', [iso(antesMs)])).rowCount ?? 0;
      const mensagens = (await q('zapExpirarMensagens', 'delete from public.caju_zap_mensagens where em < $1', [iso(antesMs)])).rowCount ?? 0;
      return { conversas, mensagens };
    },

    /** "Desconectar": some tudo. */
    async zapApagarTudo() {
      return (await q('zapApagarTudo', 'delete from public.caju_zap_conversas', [])).rowCount ?? 0;
    },

    /** Trocou o número conectado: as conversas do número antigo não podem aparecer no novo. */
    async zapApagarDeOutroNumero(numero) {
      return (await q('zapApagarDeOutroNumero', 'delete from public.caju_zap_conversas where dono_numero is not null and dono_numero <> $1', [numero])).rowCount ?? 0;
    },

    async contarAbordagens(desde) {
      return (await q('contarAbordagens', 'select count(*)::int as n from public.caju_crm_leads where abordado_em >= $1', [desde])).rows[0].n;
    },

    async limparExpirados(agora) {
      await q('limparSessoes', 'delete from public.caju_admin_sessoes where expira_em < $1', [agora]);
      await q('limparSalas', `delete from public.caju_salas where expira_em < $1::timestamptz - interval '1 day'`, [agora]);
      await q('limparCodigos', `delete from public.caju_admin_codigos where expira_em < $1::timestamptz - interval '1 day'`, [agora]);
    },
  };
}
