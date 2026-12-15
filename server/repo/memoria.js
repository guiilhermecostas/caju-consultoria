// Repositório em memória: usado nos testes e no desenvolvimento sem Supabase. Imita as regras do banco
// (horário único entre confirmados, tentativas por código, limite por hora). Nunca usar em produção.
import { randomUUID } from 'node:crypto';
import { IDS_ETAPAS } from '../../shared/crm.js';
import { IDS_FORMAS } from '../../shared/vendas.js';
import { ConflitoHorario } from '../lib/erros.js';
import { MAX_TENTATIVAS_LEMBRETE } from '../../shared/lembretes.js';

const CAMPOS_MEMBRO = ['nome', 'papel', 'funcao', 'permissoes', 'ativo'];
// Colunas que o servidor pode gravar num lead (lista fechada: o Postgres usa a mesma, nunca nomes vindos do cliente).
export const CAMPOS_META_EDITAVEIS = ['titulo', 'descricao', 'responsavel_email', 'responsavel_nome', 'tipo', 'alvo', 'nicho', 'regiao', 'inicio', 'prazo', 'progresso_manual', 'cancelada_em'];
export const CAMPOS_RETORNO_EDITAVEIS = ['quando', 'nota', 'responsavel_email', 'feito_em', 'feito_por', 'avisado_em', 'cliente_avisado_em'];
export const CAMPOS_LIGACAO_EDITAVEIS = ['status', 'duracao_s', 'resultado', 'nota', 'encerrada_em'];
export const CAMPOS_LEAD_EDITAVEIS = ['nome', 'categoria', 'endereco', 'whatsapp', 'telefone', 'email', 'instagram', 'seguidores', 'site', 'cnpj', 'razao_social', 'socios', 'google_status', 'nicho', 'regiao', 'avaliacoes', 'nota', 'etapa', 'ordem', 'sdr_email', 'closer_email', 'notas', 'abordado_em', 'historico'];
const CAMPOS_LEAD_NOVO = ['chave', 'origem', ...CAMPOS_LEAD_EDITAVEIS];
const LEAD_VAZIO = { categoria: null, endereco: null, whatsapp: null, telefone: null, email: null, instagram: null, seguidores: null, site: null, cnpj: null, razao_social: null, socios: [], google_status: null, nicho: null, regiao: null, avaliacoes: null, nota: null, origem: 'sdr', etapa: 'primeiro-contato', ordem: 0, sdr_email: null, closer_email: null, notas: '', abordado_em: null, historico: [] };
// Colunas que o servidor pode gravar numa prospecção (lista fechada, igual à do Postgres).
const CAMPOS_PROSPECCAO = ['lead_id', 'nome', 'responsavel_email', 'estado', 'motivo_fim', 'contexto', 'toques', 'msgs_bot', 'tentativas_envio', 'remarcacoes', 'proximo_em', 'ultima_nossa_msg', 'ultima_nossa_em', 'ultima_cliente_em', 'lida_em', 'retorno_id'];
const TEMPOS_PROSPECCAO = ['proximo_em', 'ultima_nossa_em', 'ultima_cliente_em', 'lida_em'];
const CAMPOS_FOLLOWUP = ['lead_id', 'nome', 'responsavel_email', 'estado', 'motivo_fim', 'contexto', 'toques', 'msgs_bot', 'tentativas_envio', 'proximo_em', 'ultima_nossa_msg', 'ultima_nossa_em', 'ultima_cliente_em'];
const TEMPOS_FOLLOWUP = ['proximo_em', 'ultima_nossa_em', 'ultima_cliente_em'];
const CAMPOS_RESULTADO = ['lead_id', 'resultado', 'servico', 'valor_centavos', 'forma', 'parcelas', 'motivo', 'fechamento_em', 'venda_id', 'motivo_cliente', 'followup_auto', 'registrado_por'];
// Modo SDR (fila de empresas, configuração e links curtos). Listas fechadas, iguais às do Postgres.
const CAMPOS_FILA_SDRAUTO = ['estado', 'motivo', 'tentativas', 'site_slug', 'site_url', 'link_codigo', 'prospeccao_id'];
const CAMPOS_CONFIG_SDRAUTO = ['ligado', 'segmento', 'regiao', 'filtros', 'responsavel_email', 'proximo_em'];
const pegar = (obj, chaves) => Object.fromEntries(chaves.filter((k) => k in obj).map((k) => [k, obj[k]]));
const snake = (obj) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), v]));

export function criarRepoMemoria({ relogio = () => new Date() } = {}) {
  const agendamentos = [];
  const codigos = [];
  const sessoes = new Map();
  const salas = new Map();
  const membros = new Map(); // id → linha
  const leads = new Map(); // id → linha
  const comentarios = new Map(); // id → linha
  const retornos = new Map(); // id → linha
  const ligacoes = new Map(); // id → linha (ligações pelo painel)
  const acoesSdr = []; // ações da equipe (KPI), só inclusão, na ordem de chegada
  const mensagensSdrIa = []; // conversa da equipe com a SDR IA, só inclusão
  const conversasSdrIa = new Map(); // id → conversa (pública para toda a equipe)
  const conhecimentoSdrIa = new Map(); // id → item de conhecimento
  const prospeccoes = new Map(); // id → linha (prospecção automática por WhatsApp depois de ligação perdida)
  const resultados = new Map(); // agendamento_id → linha (resultado da reunião: vendeu / não vendeu / venda agendada)
  const followups = new Map(); // id → linha (follow-up automático da SDR IA depois de "não vendeu")
  const sdrAutoFila = new Map(); // id → linha (empresas candidatas do modo SDR)
  const sdrAutoConfig = { id: 1, ligado: false, segmento: '', regiao: '', filtros: {}, responsavel_email: null, proximo_em: null, atualizado_em: null }; // linha única do modo SDR
  const linksCurtos = new Map(); // código → { codigo, destino, cliques, ultimo_clique, criado_em }
  const zapConversas = new Map(); // id → conversa do WhatsApp, com `mensagens: Map` (texto cifrado)
  const arquivos = new Map(); // id → linha (com `conteudo`)
  const contratos = new Map(); // id → linha (com os PDFs e o hash do token)
  const apresentacoes = new Map(); // id → linha (com o PDF) das apresentações da reunião
  const provasContrato = new Map(); // contrato_id → { rg_frente, rg_verso, selfie, assinatura } (textos já cifrados)
  const eventosContrato = []; // trilha do contrato, só inclusão
  let configContrato = null; // quem assina pela Caju (linha única)
  const etiquetas = new Map(); // id → linha
  const vinculos = new Map(); // leadId → Set de etiquetaId
  const checklists = new Map(); // id → linha
  const tarefas = new Map(); // id → linha
  const vendas = new Map(); // id → linha (com `parcelas`)
  let atividade = []; // eventos de uso do painel (já na ordem de chegada)
  const lembretes = new Map(); // `${agendamentoId}|${tipo}|${canal}` → linha
  const metas = new Map(); // id → linha (metas da equipe)
  const agora = () => relogio().getTime();
  const agoraIso = () => new Date(agora()).toISOString();
  const apagarChecklist = (id) => {
    for (const [k, t] of tarefas) if (t.checklist_id === id) tarefas.delete(k); // mesmo efeito do "on delete cascade"
    return checklists.delete(id);
  };
  const apagarContrato = (id) => {
    provasContrato.delete(id);
    for (let i = eventosContrato.length - 1; i >= 0; i -= 1) if (eventosContrato[i].contrato_id === id) eventosContrato.splice(i, 1);
    return contratos.delete(id);
  };
  /** O contrato sem os PDFs nem o hash do link (é o que as listas e a API usam). */
  const contratoLeve = ({ pdf, pdf_assinado, caju_assinatura, token_hash, ...resto }) => ({ ...resto });
  const lerContrato = (c, completo) => (!c ? null : completo ? { ...c, pdf: Buffer.from(c.pdf), caju_assinatura: Buffer.from(c.caju_assinatura), pdf_assinado: c.pdf_assinado ? Buffer.from(c.pdf_assinado) : null } : contratoLeve(c));
  /** A apresentação sem o PDF (é o que as listas e a API usam). */
  const apresentacaoLeve = ({ pdf, ...resto }) => ({ ...resto });
  const comItens = (c) => ({ ...c, itens: [...tarefas.values()].filter((t) => t.checklist_id === c.id).sort((a, b) => a.criado_em.localeCompare(b.criado_em)).map((t) => ({ ...t })) });

  return {
    nome: 'memoria',

    async listarOcupados(de, ate) {
      return agendamentos
        .filter((a) => a.status === 'confirmado' && +new Date(a.inicio) >= +de && +new Date(a.inicio) < +ate)
        .map((a) => a.inicio);
    },

    async contarFuturosPorEmail(email, aPartirDe) {
      return agendamentos.filter((a) => a.email === email && a.status === 'confirmado' && +new Date(a.inicio) >= +aPartirDe).length;
    },

    async criarAgendamento(registro) {
      if (agendamentos.some((a) => a.status === 'confirmado' && a.inicio === registro.inicio)) throw new ConflitoHorario();
      const linha = { id: randomUUID(), status: 'confirmado', email_enviado: false, criado_em: new Date(agora()).toISOString(), cancelado_em: null, whatsapp: null, interesse: null, origem: 'site', instagram: null, equipe: null, faturamento: null, dor: null, ...registro };
      agendamentos.push(linha);
      return structuredClone(linha);
    },

    async obterPorSala(sala) {
      const a = agendamentos.find((x) => x.sala === sala);
      return a ? structuredClone(a) : null;
    },

    async criarSala({ sala, expiraEm }) {
      if (salas.has(sala)) throw new Error('sala_repetida'); // o Postgres recusa pela chave primária
      salas.set(sala, { sala, criada_em: new Date(agora()).toISOString(), expira_em: new Date(expiraEm).toISOString() });
    },

    async obterSalaAvulsa(sala) {
      const s = salas.get(sala);
      return s ? { ...s } : null;
    },

    async marcarEmail(id, enviado) {
      const a = agendamentos.find((x) => x.id === id);
      if (a) a.email_enviado = enviado;
    },

    async listarAgendamentos({ filtro, agora: ref, limite = 200 }) {
      const t = ref ? +ref : agora();
      const ok = {
        proximos: (a) => a.status === 'confirmado' && +new Date(a.inicio) >= t,
        passados: (a) => a.status === 'confirmado' && +new Date(a.inicio) < t,
        cancelados: (a) => a.status === 'cancelado',
      }[filtro];
      const lista = agendamentos.filter(ok).sort((a, b) => +new Date(a.inicio) - +new Date(b.inicio));
      return structuredClone(filtro === 'proximos' ? lista.slice(0, limite) : lista.reverse().slice(0, limite));
    },

    async cancelarAgendamento(id) {
      const a = agendamentos.find((x) => x.id === id && x.status === 'confirmado');
      if (!a) return null;
      a.status = 'cancelado';
      a.cancelado_em = new Date(agora()).toISOString();
      return structuredClone(a);
    },

    async obterAgendamento(id) {
      const a = agendamentos.find((x) => x.id === id);
      return a ? structuredClone(a) : null;
    },

    /** Muda o horário de uma reunião confirmada e zera os lembretes dela (valem de novo para o horário novo). null = não existe/cancelada. */
    async remarcarAgendamento(id, { inicio, fim }) {
      const a = agendamentos.find((x) => x.id === id && x.status === 'confirmado');
      if (!a) return null;
      if (agendamentos.some((x) => x.id !== id && x.status === 'confirmado' && x.inicio === inicio)) throw new ConflitoHorario();
      a.inicio = inicio;
      a.fim = fim;
      for (const k of [...lembretes.keys()]) if (k.startsWith(`${id}|`)) lembretes.delete(k);
      return structuredClone(a);
    },

    async renomearAgendamento(id, nome) {
      const a = agendamentos.find((x) => x.id === id && x.status === 'confirmado');
      if (!a) return null;
      a.nome = nome;
      return structuredClone(a);
    },

    async novoCodigo({ email, hash, expiraEm, maxPorHora }) {
      const naHora = codigos.filter((c) => c.email === email && agora() - c.criado <= 3_600_000).length;
      if (naHora >= maxPorHora) return false;
      codigos.filter((c) => c.email === email && !c.usado).forEach((c) => (c.usado = true));
      codigos.push({ email, hash, expiraEm: +expiraEm, criado: agora(), tentativas: 0, usado: false });
      return true;
    },

    async tentarCodigo({ email, hash }) {
      const c = codigos
        .filter((x) => x.email === email && !x.usado && x.expiraEm > agora() && x.tentativas < 5)
        .sort((a, b) => b.criado - a.criado)[0];
      if (!c) return false;
      if (c.hash === hash) {
        c.usado = true;
        return true;
      }
      c.tentativas += 1;
      return false;
    },

    async criarSessao({ tokenHash, email, expiraEm }) {
      sessoes.set(tokenHash, { email, expiraEm: +expiraEm });
    },

    async obterSessao(tokenHash, ref) {
      const s = sessoes.get(tokenHash);
      return s && s.expiraEm > (ref ? +ref : agora()) ? { email: s.email } : null;
    },

    async removerSessao(tokenHash) {
      sessoes.delete(tokenHash);
    },

    // ───────── equipe (membros convidados) ─────────
    async listarMembros() {
      return structuredClone([...membros.values()].sort((a, b) => a.criado_em.localeCompare(b.criado_em)));
    },

    async obterMembro(id) {
      const m = membros.get(id);
      return m ? structuredClone(m) : null;
    },

    async obterMembroPorEmail(email) {
      const m = [...membros.values()].find((x) => x.email === email);
      return m ? structuredClone(m) : null;
    },

    async contarMembros() {
      return membros.size;
    },

    /** Devolve null se o e-mail já está na equipe (no Postgres: índice único). */
    async criarMembro({ email, nome, papel, funcao, permissoes, convidadoPor = null }) {
      if ([...membros.values()].some((x) => x.email === email)) return null;
      const linha = { id: randomUUID(), email, nome, papel, funcao, permissoes: [...permissoes], ativo: true, convidado_por: convidadoPor, criado_em: new Date(agora()).toISOString(), ultimo_acesso: null };
      membros.set(linha.id, linha);
      return structuredClone(linha);
    },

    async atualizarMembro(id, campos) {
      const m = membros.get(id);
      if (!m) return null;
      for (const k of CAMPOS_MEMBRO) if (k in campos) m[k] = Array.isArray(campos[k]) ? [...campos[k]] : campos[k];
      return structuredClone(m);
    },

    async removerMembro(id) {
      const m = membros.get(id);
      membros.delete(id);
      return m ? structuredClone(m) : null;
    },

    async removerSessoesDoEmail(email) {
      for (const [h, s] of sessoes) if (s.email === email) sessoes.delete(h);
    },

    async registrarAcesso(email, quando) {
      const m = [...membros.values()].find((x) => x.email === email);
      if (m) m.ultimo_acesso = new Date(quando).toISOString();
    },

    // ───────── metas da equipe ─────────
    async criarMeta(m) {
      const agora = relogio().toISOString();
      const linha = { id: randomUUID(), descricao: '', nicho: null, regiao: null, progresso_manual: 0, cancelada_em: null, ...m, criado_em: agora, atualizado_em: agora };
      metas.set(linha.id, linha);
      return structuredClone(linha);
    },

    async listarMetas({ responsavel = null, limite = 500 } = {}) {
      return structuredClone([...metas.values()].filter((m) => !responsavel || m.responsavel_email === responsavel).sort((a, b) => a.prazo.localeCompare(b.prazo) || a.criado_em.localeCompare(b.criado_em)).slice(0, limite));
    },

    async obterMeta(id) {
      const m = metas.get(id);
      return m ? structuredClone(m) : null;
    },

    async atualizarMeta(id, campos) {
      const m = metas.get(id);
      if (!m) return null;
      Object.assign(m, structuredClone(pegar(campos, CAMPOS_META_EDITAVEIS)), { atualizado_em: relogio().toISOString() });
      return structuredClone(m);
    },

    async removerMeta(id) {
      return metas.delete(id);
    },

    // ───────── lembretes de reunião ─────────
    /** true = esta chamada ficou com o envio (ninguém mais envia este aviso); false = já enviado/em andamento/sem tentativas. */
    async reservarLembrete({ agendamentoId, tipo, canal, agora: quando }) {
      if (!agendamentos.some((a) => a.id === agendamentoId)) return false;
      const chave = `${agendamentoId}|${tipo}|${canal}`;
      const atual = lembretes.get(chave);
      const em = new Date(quando).toISOString();
      if (!atual) {
        lembretes.set(chave, { agendamento_id: agendamentoId, tipo, canal, estado: 'enviando', tentativas: 1, atualizado_em: em });
        return true;
      }
      if (atual.estado !== 'falhou' || atual.tentativas >= MAX_TENTATIVAS_LEMBRETE) return false;
      Object.assign(atual, { estado: 'enviando', tentativas: atual.tentativas + 1, atualizado_em: em });
      return true;
    },

    async concluirLembrete({ agendamentoId, tipo, canal, estado, agora: quando }) {
      const l = lembretes.get(`${agendamentoId}|${tipo}|${canal}`);
      if (l) Object.assign(l, { estado, atualizado_em: new Date(quando).toISOString() });
    },

    async listarLembretes(ids) {
      const quais = new Set(ids);
      return structuredClone([...lembretes.values()].filter((l) => quais.has(l.agendamento_id)));
    },

    // ───────── atividade da equipe no painel ─────────
    async registrarAtividade(lista) {
      for (const e of lista) atividade.push({ id: randomUUID(), email: e.email, nome: e.nome, tipo: e.tipo, secao: e.secao ?? null, alvo: e.alvo ?? null, em: new Date(e.em).toISOString() });
    },

    /** Eventos com `de <= em < ate` (ISO), do mais antigo ao mais novo; `email` filtra uma pessoa. */
    async listarAtividade({ de, ate, email = null, limite = 50_000 }) {
      const d = new Date(de).toISOString();
      const a = new Date(ate).toISOString();
      return structuredClone(atividade.filter((e) => e.em >= d && e.em < a && (!email || e.email === email)).sort((x, y) => x.em.localeCompare(y.em)).slice(0, limite));
    },

    async contarAtividade(email, desde) {
      const d = new Date(desde).toISOString();
      return atividade.filter((e) => e.email === email && e.em >= d).length;
    },

    /** Apaga o que for anterior a `antes`; devolve quantos saíram. */
    async apagarAtividadeAntes(antes) {
      const limite = new Date(antes).toISOString();
      const n = atividade.length;
      atividade = atividade.filter((e) => e.em >= limite);
      return n - atividade.length;
    },

    // ───────── CRM ─────────
    async listarLeads() {
      return structuredClone([...leads.values()].sort((a, b) => a.ordem - b.ordem || a.criado_em.localeCompare(b.criado_em)));
    },

    async obterLead(id) {
      const l = leads.get(id);
      return l ? structuredClone(l) : null;
    },

    async obterLeadPorChave(chave) {
      const l = [...leads.values()].find((x) => x.chave === chave);
      return l ? structuredClone(l) : null;
    },

    async contarLeads() {
      return leads.size;
    },

    /** Devolve null se a chave já existe (mesmo contato). */
    async criarLead(dados) {
      if ([...leads.values()].some((x) => x.chave === dados.chave)) return null;
      if (dados.etapa && !IDS_ETAPAS.includes(dados.etapa)) throw new Error('caju_leads_etapa');
      const t = new Date(agora()).toISOString();
      const linha = { ...LEAD_VAZIO, ...pegar(dados, CAMPOS_LEAD_NOVO), id: randomUUID(), criado_em: t, atualizado_em: t };
      leads.set(linha.id, linha);
      return structuredClone(linha);
    },

    async atualizarLead(id, campos) {
      const l = leads.get(id);
      if (!l) return null;
      if (campos.etapa && !IDS_ETAPAS.includes(campos.etapa)) throw new Error('caju_leads_etapa');
      Object.assign(l, structuredClone(pegar(campos, CAMPOS_LEAD_EDITAVEIS)), { atualizado_em: new Date(agora()).toISOString() });
      return structuredClone(l);
    },

    async removerLead(id) {
      for (const [k, c] of comentarios) if (c.lead_id === id) comentarios.delete(k); // mesmo efeito do "on delete cascade"
      for (const [k, r] of retornos) if (r.lead_id === id) retornos.delete(k);
      for (const l of ligacoes.values()) if (l.lead_id === id) l.lead_id = null; // a ligação fica no registro, sem o cliente
      for (const [k, a] of arquivos) if (a.lead_id === id) arquivos.delete(k);
      for (const [k, c] of contratos) if (c.lead_id === id) apagarContrato(k);
      vinculos.delete(id);
      for (const [k, v] of vendas) if (v.lead_id === id) vendas.delete(k);
      for (const [k, c] of checklists) if (c.lead_id === id) apagarChecklist(k);
      return leads.delete(id);
    },

    async listarEtiquetas() {
      return structuredClone([...etiquetas.values()].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')));
    },

    /** Devolve null se já existe etiqueta com este nome (sem diferenciar maiúsculas). */
    async criarEtiqueta({ nome, cor }) {
      if ([...etiquetas.values()].some((e) => e.nome.toLowerCase() === nome.toLowerCase())) return null;
      const linha = { id: randomUUID(), nome, cor, criado_em: new Date(agora()).toISOString() };
      etiquetas.set(linha.id, linha);
      return structuredClone(linha);
    },

    /** null = não existe; 'repetida' = outra etiqueta já tem esse nome. */
    async atualizarEtiqueta(id, campos) {
      const e = etiquetas.get(id);
      if (!e) return null;
      if (campos.nome && [...etiquetas.values()].some((x) => x.id !== id && x.nome.toLowerCase() === campos.nome.toLowerCase())) return 'repetida';
      if (campos.nome) e.nome = campos.nome;
      if (campos.cor) e.cor = campos.cor;
      return structuredClone(e);
    },

    async removerEtiqueta(id) {
      for (const set of vinculos.values()) set.delete(id);
      return etiquetas.delete(id);
    },

    /** Troca o conjunto de etiquetas do lead (ids que não existem são ignorados). Devolve os ids gravados. */
    async definirEtiquetasDoLead(leadId, ids) {
      if (!leads.has(leadId)) return null;
      const validos = [...new Set(ids)].filter((i) => etiquetas.has(i));
      vinculos.set(leadId, new Set(validos));
      return validos;
    },

    async etiquetasPorLead() {
      return Object.fromEntries([...vinculos].filter(([, set]) => set.size).map(([k, set]) => [k, [...set]]));
    },

    async listarVendasComParcelas() {
      return structuredClone([...vendas.values()].sort((a, b) => a.criado_em.localeCompare(b.criado_em)));
    },

    async listarVendas(leadId) {
      return structuredClone([...vendas.values()].filter((v) => v.lead_id === leadId).sort((a, b) => a.criado_em.localeCompare(b.criado_em)));
    },

    async obterVenda(id) {
      const v = vendas.get(id);
      return v ? structuredClone(v) : null;
    },

    async contarVendas(leadId) {
      return [...vendas.values()].filter((v) => v.lead_id === leadId).length;
    },

    /** Venda + parcelas de uma vez (no Postgres, num único comando: ou grava tudo ou nada). */
    async criarVenda({ leadId, descricao = null, valorCentavos, forma, vendidoEm, criadoPor, parcelas }) {
      if (!IDS_FORMAS.includes(forma)) throw new Error('caju_venda_forma'); // o banco tem um check igual
      if (!leads.has(leadId)) return null;
      const id = randomUUID();
      const linha = {
        id,
        lead_id: leadId,
        descricao,
        valor_centavos: valorCentavos,
        forma,
        vendido_em: vendidoEm,
        criado_por: criadoPor,
        criado_em: agoraIso(),
        parcelas: parcelas.map((p, i) => ({ id: randomUUID(), venda_id: id, numero: i + 1, valor_centavos: p.valorCentavos, vencimento: p.vencimento, pago_em: p.pagoEm ?? null })),
      };
      vendas.set(id, linha);
      return structuredClone(linha);
    },

    async removerVenda(id) {
      return vendas.delete(id);
    },

    /** A parcela com `lead_id` e `venda_id`, para o serviço conferir a quem pertence. */
    async obterParcela(id) {
      for (const v of vendas.values()) {
        const p = v.parcelas.find((x) => x.id === id);
        if (p) return { ...p, lead_id: v.lead_id };
      }
      return null;
    },

    async atualizarParcela(id, { pagoEm }) {
      for (const v of vendas.values()) {
        const p = v.parcelas.find((x) => x.id === id);
        if (p) {
          p.pago_em = pagoEm;
          return { ...p, lead_id: v.lead_id };
        }
      }
      return null;
    },

    async listarChecklists(leadId) {
      return [...checklists.values()].filter((c) => c.lead_id === leadId).sort((a, b) => a.criado_em.localeCompare(b.criado_em)).map(comItens);
    },

    async obterChecklist(id) {
      const c = checklists.get(id);
      return c ? comItens(c) : null;
    },

    async contarChecklists(leadId) {
      return [...checklists.values()].filter((c) => c.lead_id === leadId).length;
    },

    async criarChecklist({ leadId, titulo }) {
      if (!leads.has(leadId)) return null;
      const linha = { id: randomUUID(), lead_id: leadId, titulo, criado_em: agoraIso() };
      checklists.set(linha.id, linha);
      return comItens(linha);
    },

    async atualizarChecklist(id, { titulo }) {
      const c = checklists.get(id);
      if (!c) return null;
      c.titulo = titulo;
      return comItens(c);
    },

    async removerChecklist(id) {
      return apagarChecklist(id);
    },

    async contarTarefas(checklistId) {
      return [...tarefas.values()].filter((t) => t.checklist_id === checklistId).length;
    },

    async criarTarefa({ checklistId, texto }) {
      if (!checklists.has(checklistId)) return null;
      const linha = { id: randomUUID(), checklist_id: checklistId, texto, feito: false, feito_por: null, feito_em: null, criado_em: agoraIso() };
      tarefas.set(linha.id, linha);
      return { ...linha };
    },

    /** Devolve a tarefa já com `lead_id` (para o serviço registrar no histórico do lead). */
    async obterTarefa(id) {
      const t = tarefas.get(id);
      return t ? { ...t, lead_id: checklists.get(t.checklist_id)?.lead_id ?? null } : null;
    },

    async atualizarTarefa(id, campos) {
      const t = tarefas.get(id);
      if (!t) return null;
      for (const k of ['texto', 'feito', 'feito_por', 'feito_em']) if (k in campos) t[k] = campos[k] instanceof Date ? campos[k].toISOString() : campos[k];
      return { ...t };
    },

    async removerTarefa(id) {
      return tarefas.delete(id);
    },

    async contagensPorLead() {
      const saida = {};
      for (const t of tarefas.values()) {
        const lead = checklists.get(t.checklist_id)?.lead_id;
        if (!lead) continue;
        const x = (saida[lead] ??= { comentarios: 0, arquivos: 0 });
        x.tarefas = (x.tarefas ?? 0) + 1;
        if (t.feito) x.tarefasFeitas = (x.tarefasFeitas ?? 0) + 1;
      }
      for (const c of comentarios.values()) (saida[c.lead_id] ??= { comentarios: 0, arquivos: 0 }).comentarios += 1;
      for (const a of arquivos.values()) (saida[a.lead_id] ??= { comentarios: 0, arquivos: 0 }).arquivos += 1;
      return saida;
    },

    async listarComentarios(leadId) {
      return structuredClone([...comentarios.values()].filter((c) => c.lead_id === leadId).sort((a, b) => a.criado_em.localeCompare(b.criado_em)));
    },

    async obterComentario(id) {
      const c = comentarios.get(id);
      return c ? structuredClone(c) : null;
    },

    async criarComentario({ leadId, autorEmail, autorNome, texto }) {
      if (!leads.has(leadId)) return null;
      const linha = { id: randomUUID(), lead_id: leadId, autor_email: autorEmail, autor_nome: autorNome, texto, criado_em: new Date(agora()).toISOString() };
      comentarios.set(linha.id, linha);
      return structuredClone(linha);
    },

    async removerComentario(id) {
      return comentarios.delete(id);
    },

    // ───────── retornos (ligar de novo ao cliente) ─────────
    async criarRetorno({ leadId, quando, nota, responsavel, criadoPor }) {
      if (!leads.has(leadId)) return null;
      const agoraIso = new Date(agora()).toISOString();
      const linha = { id: randomUUID(), lead_id: leadId, quando: new Date(quando).toISOString(), nota, responsavel_email: responsavel, criado_por: criadoPor, feito_em: null, feito_por: null, avisado_em: null, cliente_avisado_em: null, criado_em: agoraIso, atualizado_em: agoraIso };
      retornos.set(linha.id, linha);
      return structuredClone(linha);
    },

    async obterRetorno(id) {
      const r = retornos.get(id);
      return r ? structuredClone(r) : null;
    },

    /** `feito: false` → pendentes (mais próximos primeiro); `true` → concluídos (mais recentes primeiro). */
    async listarRetornos({ feito = false, leadId = null, limite = 500, responsavel = null, ate = null, desde = null, semAviso = false, semAvisoCliente = false } = {}) {
      const lista = [...retornos.values()].filter((r) => !!r.feito_em === feito && (!leadId || r.lead_id === leadId) && (!responsavel || r.responsavel_email === responsavel) && (!ate || r.quando <= new Date(ate).toISOString()) && (!desde || r.quando >= new Date(desde).toISOString()) && (!semAviso || !r.avisado_em) && (!semAvisoCliente || !r.cliente_avisado_em));
      lista.sort(feito ? (a, b) => b.feito_em.localeCompare(a.feito_em) : (a, b) => a.quando.localeCompare(b.quando));
      return structuredClone(lista.slice(0, limite));
    },

    async contarRetornosPendentes(leadId = null) {
      return [...retornos.values()].filter((r) => !r.feito_em && (!leadId || r.lead_id === leadId)).length;
    },

    async atualizarRetorno(id, campos) {
      const r = retornos.get(id);
      if (!r) return null;
      const novos = structuredClone(pegar(campos, CAMPOS_RETORNO_EDITAVEIS));
      if (novos.quando) novos.quando = new Date(novos.quando).toISOString();
      if (novos.feito_em) novos.feito_em = new Date(novos.feito_em).toISOString();
      if (novos.cliente_avisado_em) novos.cliente_avisado_em = new Date(novos.cliente_avisado_em).toISOString();
      Object.assign(r, novos, { atualizado_em: new Date(agora()).toISOString() });
      return structuredClone(r);
    },

    /** Marca "cliente avisado" UMA vez só (atômico): devolve o retorno se esta chamada reservou; null se já avisado, concluído ou apagado. */
    async reservarAvisoClienteRetorno(id, em) {
      const r = retornos.get(id);
      if (!r || r.cliente_avisado_em || r.feito_em) return null;
      r.cliente_avisado_em = new Date(em).toISOString();
      return structuredClone(r);
    },

    /** Marca "avisado" UMA vez só (atômico): devolve o retorno se esta chamada reservou o aviso; null se já foi avisado, concluído ou sumiu. */
    async reservarAvisoRetorno(id, em) {
      const r = retornos.get(id);
      if (!r || r.avisado_em || r.feito_em) return null;
      r.avisado_em = new Date(em).toISOString();
      return structuredClone(r);
    },

    async removerRetorno(id) {
      return retornos.delete(id);
    },

    // ───────── ligações pelo painel (Twilio) ─────────
    async criarLigacao({ leadId = null, numero, nome = '', membroEmail, membroNome = '' }) {
      const linha = { id: randomUUID(), lead_id: leadId && leads.has(leadId) ? leadId : null, numero, nome, membro_email: membroEmail, membro_nome: membroNome, status: 'preparada', call_sid: null, duracao_s: 0, resultado: null, nota: '', criado_em: new Date(agora()).toISOString(), iniciada_em: null, encerrada_em: null };
      ligacoes.set(linha.id, linha);
      return structuredClone(linha);
    },

    async obterLigacao(id) {
      const l = ligacoes.get(id);
      return l ? structuredClone(l) : null;
    },

    /** Passa de "preparada" para "chamando" UMA vez só (atômico): devolve null se já foi usada ou não está mais preparada. */
    async iniciarLigacao(id, { callSid, em }) {
      const l = ligacoes.get(id);
      if (!l || l.status !== 'preparada') return null;
      Object.assign(l, { status: 'chamando', call_sid: callSid, iniciada_em: new Date(em).toISOString() });
      return structuredClone(l);
    },

    async atualizarLigacao(id, campos) {
      const l = ligacoes.get(id);
      if (!l) return null;
      const novos = structuredClone(pegar(campos, CAMPOS_LIGACAO_EDITAVEIS));
      if (novos.encerrada_em) novos.encerrada_em = new Date(novos.encerrada_em).toISOString();
      Object.assign(l, novos);
      return structuredClone(l);
    },

    /** Mais recentes primeiro; `numero` filtra pelo telefone (E.164). */
    async listarLigacoes({ numero = null, limite = 20 } = {}) {
      const lista = [...ligacoes.values()].filter((l) => !numero || l.numero === numero).sort((a, b) => b.criado_em.localeCompare(a.criado_em));
      return structuredClone(lista.slice(0, Math.min(limite, 200)));
    },

    async contarLigacoesDesde(desdeIso) {
      const desde = new Date(desdeIso).toISOString();
      return [...ligacoes.values()].filter((l) => l.criado_em >= desde).length;
    },

    /** Ligações a clientes do CRM desde um instante (só o que decide o desfecho de um retorno: cliente, estado e hora). */
    async ligacoesDosClientes({ leadIds, desde }) {
      const ids = new Set(leadIds);
      const inicio = new Date(desde).toISOString();
      return [...ligacoes.values()].filter((l) => ids.has(l.lead_id) && l.criado_em >= inicio && ['atendida', 'nao-atendida', 'ocupado', 'cancelada'].includes(l.status)).map((l) => ({ lead_id: l.lead_id, status: l.status, criado_em: l.criado_em }));
    },

    // ───────── SDR IA: conversa e conhecimento ─────────
    /** Cria uma conversa (pública). Nunca se apaga. */
    async criarConversaSdrIa({ titulo, criadaPorEmail, criadaPorNome = '' }) {
      const t = new Date(agora()).toISOString();
      const linha = { id: randomUUID(), titulo, criada_por_email: criadaPorEmail, criada_por_nome: criadaPorNome, criada_em: t, atualizada_em: t };
      conversasSdrIa.set(linha.id, linha);
      return structuredClone(linha);
    },

    async obterConversaSdrIa(id) {
      const c = conversasSdrIa.get(id);
      return c ? structuredClone(c) : null;
    },

    /** As mais recentes primeiro (pela última mensagem). */
    async listarConversasSdrIa({ limite = 100 } = {}) {
      // empate de horário: a criada por último vem primeiro
      const ordem = [...conversasSdrIa.values()].map((c, i) => ({ c, i }));
      ordem.sort((a, b) => b.c.atualizada_em.localeCompare(a.c.atualizada_em) || b.i - a.i);
      return structuredClone(ordem.slice(0, limite).map((x) => x.c));
    },

    /** Guarda uma mensagem do chat (só inclusão: o histórico não se reescreve) e marca a conversa como mexida agora. */
    async registrarMensagemSdrIa({ conversaId, autorEmail, autorNome = '', papel, texto, em = null }) {
      if (!conversasSdrIa.has(conversaId)) throw new Error('conversa inexistente');
      const quando = new Date(em ?? agora()).toISOString();
      const linha = { id: randomUUID(), conversa_id: conversaId, autor_email: autorEmail, autor_nome: autorNome, papel, texto, criado_em: quando };
      mensagensSdrIa.push(linha);
      const c = conversasSdrIa.get(conversaId);
      if (quando > c.atualizada_em) c.atualizada_em = quando;
      return structuredClone(linha);
    },

    /** As últimas `limite` mensagens DA CONVERSA, da mais antiga para a mais nova. */
    async listarMensagensSdrIa({ conversaId, limite = 200 } = {}) {
      const lista = mensagensSdrIa.filter((x) => x.conversa_id === conversaId);
      return structuredClone(lista.slice(Math.max(0, lista.length - limite)));
    },

    /** Mensagens da EQUIPE desde um instante (de todos, ou só de uma pessoa). */
    async contarMensagensSdrIaDesde(desdeIso, autorEmail = null) {
      const desde = new Date(desdeIso).toISOString();
      return mensagensSdrIa.filter((x) => x.papel === 'equipe' && x.criado_em >= desde && (!autorEmail || x.autor_email === autorEmail)).length;
    },

    async listarConhecimento({ apenasAtivos = false, limite = 400 } = {}) {
      const lista = [...conhecimentoSdrIa.values()].filter((c) => !apenasAtivos || c.ativo).sort((a, b) => b.atualizado_em.localeCompare(a.atualizado_em));
      return structuredClone(lista.slice(0, limite));
    },

    async obterConhecimento(id) {
      const c = conhecimentoSdrIa.get(id);
      return c ? structuredClone(c) : null;
    },

    async contarConhecimento() {
      return conhecimentoSdrIa.size;
    },

    async criarConhecimento({ tipo, titulo, texto, fonteUrl = null, origem = 'equipe', ativo = true, criadoPor }) {
      const t = new Date(agora()).toISOString();
      const linha = { id: randomUUID(), tipo, titulo, texto, fonte_url: fonteUrl, origem, ativo, criado_por: criadoPor, criado_em: t, atualizado_em: t };
      conhecimentoSdrIa.set(linha.id, linha);
      return structuredClone(linha);
    },

    async atualizarConhecimento(id, campos) {
      const c = conhecimentoSdrIa.get(id);
      if (!c) return null;
      Object.assign(c, structuredClone(pegar(campos, ['tipo', 'titulo', 'texto', 'ativo'])), { atualizado_em: new Date(agora()).toISOString() });
      return structuredClone(c);
    },

    async removerConhecimento(id) {
      return conhecimentoSdrIa.delete(id);
    },

    // ───────── KPI: ações da equipe e leitura dos números ─────────
    /** Guarda uma ação (só inclusão). O servidor já validou o tipo e cortou os textos. */
    async registrarAcaoSdr({ membroEmail, membroNome = '', tipo, leadId = null, nicho = null, regiao = null, detalhes = {}, em = null }) {
      const linha = { id: randomUUID(), membro_email: membroEmail, membro_nome: membroNome, tipo, lead_id: leadId && leads.has(leadId) ? leadId : null, nicho, regiao, detalhes: structuredClone(detalhes), criado_em: new Date(em ?? agora()).toISOString() };
      acoesSdr.push(linha);
      return structuredClone(linha);
    },

    /** Ações até `ate` (exclusivo), das mais antigas para as mais novas; no teto devolve as mais NOVAS e `cortado: true`. */
    async listarAcoesSdr({ ate = null, limite = 100_000 } = {}) {
      const fim = ate ? new Date(ate).toISOString() : null;
      const todas = acoesSdr.filter((a) => !fim || a.criado_em < fim).sort((a, b) => a.criado_em.localeCompare(b.criado_em));
      const cortado = todas.length > limite;
      return { linhas: structuredClone(cortado ? todas.slice(todas.length - limite) : todas), cortado };
    },

    /** Só o que identifica o contato (para saber se uma empresa da busca já está no CRM). */
    async listarContatosLeads() {
      return [...leads.values()].map((l) => ({ chave: l.chave, whatsapp: l.whatsapp, telefone: l.telefone, instagram: l.instagram }));
    },

    /** Só as colunas que os KPIs usam (nada de histórico, notas nem sócios). */
    async kpiLeads() {
      const campos = ['id', 'nome', 'nicho', 'categoria', 'regiao', 'seguidores', 'instagram', 'avaliacoes', 'nota', 'site', 'whatsapp', 'google_status', 'etapa', 'sdr_email', 'origem', 'criado_em', 'abordado_em'];
      return [...leads.values()].map((l) => structuredClone(pegar(l, campos)));
    },

    async kpiLigacoes({ ate = null, limite = 100_000 } = {}) {
      const fim = ate ? new Date(ate).toISOString() : null;
      const campos = ['id', 'lead_id', 'membro_email', 'membro_nome', 'status', 'duracao_s', 'resultado', 'criado_em'];
      const lista = [...ligacoes.values()].filter((l) => !fim || l.criado_em < fim).sort((a, b) => a.criado_em.localeCompare(b.criado_em));
      return structuredClone(lista.slice(Math.max(0, lista.length - limite)).map((l) => pegar(l, campos)));
    },

    async kpiVendas({ ate = null } = {}) {
      const fim = ate ? new Date(ate).toISOString() : null;
      return [...vendas.values()].filter((v) => !fim || v.criado_em < fim).map((v) => ({ lead_id: v.lead_id, valor_centavos: Number(v.valor_centavos), criado_em: v.criado_em }));
    },

    /** Vendas com quem registrou (nome) e o instante: só o que o Overview e o desempenho por pessoa usam. */
    async desempenhoVendas() {
      return [...vendas.values()].map((v) => ({ lead_id: v.lead_id, valor_centavos: Number(v.valor_centavos), criado_por: v.criado_por, criado_em: v.criado_em }));
    },

    /** Reuniões (qualquer origem) criadas ou iniciadas a partir de `desde`: só id, situação e instantes. */
    async desempenhoAgendamentos({ desde }) {
      const d = new Date(desde).toISOString();
      return agendamentos.filter((a) => a.criado_em >= d || new Date(a.inicio).toISOString() >= d).map((a) => ({ id: a.id, status: a.status, origem: a.origem ?? 'site', inicio: new Date(a.inicio).toISOString(), criado_em: new Date(a.criado_em).toISOString() }));
    },


    // ───────── modo SDR (prospecção automática com site pré-pronto) ─────────
    async obterSdrAuto() {
      return structuredClone(sdrAutoConfig);
    },

    /** Muda só os campos da lista fechada; devolve a configuração nova. */
    async salvarSdrAuto(campos) {
      const novos = structuredClone(pegar(campos, CAMPOS_CONFIG_SDRAUTO));
      if (novos.proximo_em) novos.proximo_em = new Date(novos.proximo_em).toISOString();
      Object.assign(sdrAutoConfig, novos, { atualizado_em: agoraIso() });
      return structuredClone(sdrAutoConfig);
    },

    /** Põe a empresa na fila. Devolve null se ela já está na fila (ou já foi enviada): nunca duas vezes. */
    async criarItemSdrAuto({ chave, nome, empresa, nicho = null, regiao = null }) {
      if ([...sdrAutoFila.values()].some((i) => i.chave === chave && i.estado !== 'descartada')) return null;
      const t = agoraIso();
      const linha = { id: randomUUID(), chave, nome, empresa: structuredClone(empresa), nicho, regiao, estado: 'espera', motivo: null, tentativas: 0, site_slug: null, site_url: null, link_codigo: null, prospeccao_id: null, criado_em: t, atualizado_em: t };
      sdrAutoFila.set(linha.id, linha);
      return structuredClone(linha);
    },

    async obterItemSdrAuto(id) {
      const i = sdrAutoFila.get(id);
      return i ? structuredClone(i) : null;
    },

    async atualizarItemSdrAuto(id, campos) {
      const i = sdrAutoFila.get(id);
      if (!i) return null;
      Object.assign(i, structuredClone(pegar(campos, CAMPOS_FILA_SDRAUTO)), { atualizado_em: agoraIso() });
      return structuredClone(i);
    },

    /** Passa de um dos estados `de` para `para` UMA vez só (atômico). */
    async reservarItemSdrAuto(id, de, para) {
      const i = sdrAutoFila.get(id);
      if (!i || !de.includes(i.estado)) return null;
      Object.assign(i, { estado: para, atualizado_em: agoraIso() });
      return structuredClone(i);
    },

    /** Itens nos estados pedidos, do mais antigo ao mais novo. */
    async listarFilaSdrAuto({ estados, limite = 100 }) {
      return structuredClone([...sdrAutoFila.values()].filter((i) => estados.includes(i.estado)).sort((a, b) => a.criado_em.localeCompare(b.criado_em)).slice(0, limite));
    },

    /** Os mais recentes de qualquer estado (para o painel). */
    async listarRecentesSdrAuto({ limite = 20 }) {
      return structuredClone([...sdrAutoFila.values()].sort((a, b) => b.atualizado_em.localeCompare(a.atualizado_em)).slice(0, limite));
    },

    /** Quantos itens passaram para `estado` desde `desdeIso` (usa a última mudança). */
    async contarFilaSdrAutoDesde(desdeIso, estado) {
      const desde = new Date(desdeIso).toISOString();
      return [...sdrAutoFila.values()].filter((i) => i.estado === estado && i.atualizado_em >= desde).length;
    },

    /** Dentre estas chaves (WhatsApp), quais já têm registro na fila em qualquer estado (inclusive descartada)? */
    async chavesJaNaFilaSdrAuto(chaves) {
      const lista = new Set(chaves);
      return [...new Set([...sdrAutoFila.values()].filter((i) => lista.has(i.chave)).map((i) => i.chave))];
    },

    async nomesRecentesSdrAuto({ limite = 60 }) {
      return [...sdrAutoFila.values()].sort((a, b) => b.criado_em.localeCompare(a.criado_em)).slice(0, limite).map((i) => i.nome);
    },

    // ───────── links curtos (/l/<código>) ─────────
    /** Devolve false se o código já existe (quem chama sorteia outro). */
    async criarLinkCurto({ codigo, destino }) {
      if (linksCurtos.has(codigo)) return false;
      linksCurtos.set(codigo, { codigo, destino, cliques: 0, ultimo_clique: null, criado_em: agoraIso() });
      return true;
    },

    /** Destino do link (ou null). `contar` soma um clique. */
    async abrirLinkCurto(codigo, { contar = false } = {}) {
      const l = linksCurtos.get(codigo);
      if (!l) return null;
      if (contar) Object.assign(l, { cliques: l.cliques + 1, ultimo_clique: agoraIso() });
      return l.destino;
    },

    async linksCurtos(codigos) {
      return structuredClone(codigos.map((c) => linksCurtos.get(c)).filter(Boolean));
    },

    // ───────── prospecção automática (SDR por WhatsApp) ─────────
    /** Cria a prospecção. Devolve null se esta ligação já gerou uma ou se o número já tem uma ativa (nunca duas conversas ao mesmo tempo). */
    async criarProspeccao({ chave, numero, leadId = null, ligacaoId = null, nome = '', responsavel, proximoEm = null, contexto = {} }) {
      const todas = [...prospeccoes.values()];
      if (todas.some((p) => p.chave === chave && p.estado !== 'encerrado')) return null;
      if (ligacaoId && todas.some((p) => p.ligacao_id === ligacaoId)) return null;
      const t = agoraIso();
      const linha = { id: randomUUID(), chave, numero, lead_id: leadId && leads.has(leadId) ? leadId : null, ligacao_id: ligacaoId && ligacoes.has(ligacaoId) ? ligacaoId : null, nome, responsavel_email: responsavel, estado: 'abertura-pendente', motivo_fim: null, contexto: structuredClone(contexto), toques: 0, msgs_bot: 0, tentativas_envio: 0, remarcacoes: 0, proximo_em: proximoEm ? new Date(proximoEm).toISOString() : null, ultima_nossa_msg: null, ultima_nossa_em: null, ultima_cliente_em: null, lida_em: null, retorno_id: null, criado_em: t, atualizado_em: t };
      prospeccoes.set(linha.id, linha);
      return structuredClone(linha);
    },

    async obterProspeccao(id) {
      const p = prospeccoes.get(id);
      return p ? structuredClone(p) : null;
    },

    async atualizarProspeccao(id, campos) {
      const p = prospeccoes.get(id);
      if (!p) return null;
      const novos = structuredClone(pegar(campos, CAMPOS_PROSPECCAO));
      for (const c of TEMPOS_PROSPECCAO) if (novos[c]) novos[c] = new Date(novos[c]).toISOString();
      Object.assign(p, novos, { atualizado_em: agoraIso() });
      return structuredClone(p);
    },

    /** Passa de um dos estados `de` para `para` UMA vez só (atômico): devolve null se outra rodada chegou primeiro. */
    async reservarProspeccao(id, de, para) {
      const p = prospeccoes.get(id);
      if (!p || !de.includes(p.estado)) return null;
      Object.assign(p, { estado: para, atualizado_em: agoraIso() });
      return structuredClone(p);
    },

    async prospeccaoAtiva(chave) {
      const p = [...prospeccoes.values()].find((x) => x.chave === chave && x.estado !== 'encerrado');
      return p ? structuredClone(p) : null;
    },

    /** As ativas e as que mudaram depois de `desdeIso` (o servidor monta o índice por número com isto). */
    async listarProspeccoesDesde(desdeIso) {
      const desde = new Date(desdeIso).toISOString();
      return structuredClone([...prospeccoes.values()].filter((p) => p.estado !== 'encerrado' || p.atualizado_em >= desde));
    },

    /** A mais recente deste número, em qualquer estado. */
    async ultimaProspeccao(chave) {
      const p = [...prospeccoes.values()].filter((x) => x.chave === chave).reverse().sort((a, b) => b.criado_em.localeCompare(a.criado_em))[0]; // empate de milissegundo: vale a criada por último
      return p ? structuredClone(p) : null;
    },

    /** O que o servidor precisa fazer agora: aberturas e lembretes na hora + envios que travaram (`enviando` há mais de `presaMin` minutos). */
    async listarProspeccoesDevidas({ agora: t, limite = 20, presaMin = 10 }) {
      const ate = new Date(t).toISOString();
      const presa = new Date(+new Date(t) - presaMin * 60_000).toISOString();
      const lista = [...prospeccoes.values()].filter((p) => (['abertura-pendente', 'aguardando', 'conversando', 'agendado'].includes(p.estado) && p.proximo_em && p.proximo_em <= ate) || (p.estado === 'enviando' && p.atualizado_em <= presa));
      return structuredClone(lista.sort((a, b) => (a.proximo_em ?? a.atualizado_em).localeCompare(b.proximo_em ?? b.atualizado_em)).slice(0, limite));
    },

    /** Este número pediu para parar (permanente) ou recusou há menos de `recusouDesdeIso`? */
    async numeroBloqueado(chave, recusouDesdeIso) {
      const desde = new Date(recusouDesdeIso).toISOString();
      const pediu = (p) => p.chave === chave && (p.motivo_fim === 'pediu-parar' || (p.motivo_fim === 'recusou' && p.atualizado_em >= desde));
      return [...prospeccoes.values()].some(pediu) || [...followups.values()].some(pediu); // o "pare" dito no follow-up vale para toda prospecção
    },

    // ───────── resultado da reunião ─────────
    async obterResultado(agendamentoId) {
      const r = resultados.get(agendamentoId);
      return r ? structuredClone(r) : null;
    },

    /** Cria o resultado da reunião ou atualiza o que já existe (no máximo um por reunião). Mudou o dia de fechar ou o resultado: o aviso do dia vale de novo. */
    async salvarResultado({ agendamentoId, ...dados }) {
      if (!agendamentos.some((a) => a.id === agendamentoId)) return null;
      const t = agoraIso();
      const atual = resultados.get(agendamentoId);
      const novos = structuredClone(pegar({ lead_id: null, servico: null, valor_centavos: null, forma: null, parcelas: null, motivo: null, fechamento_em: null, venda_id: null, motivo_cliente: null, followup_auto: false, ...snake(dados) }, CAMPOS_RESULTADO));
      if (novos.lead_id && !leads.has(novos.lead_id)) novos.lead_id = null;
      if (!atual) {
        const linha = { id: randomUUID(), agendamento_id: agendamentoId, fechamento_avisado_em: null, registrado_em: t, atualizado_em: t, ...novos };
        resultados.set(agendamentoId, linha);
        return structuredClone(linha);
      }
      const mudouDia = novos.fechamento_em !== atual.fechamento_em || novos.resultado !== atual.resultado;
      Object.assign(atual, novos, { atualizado_em: t, ...(mudouDia ? { fechamento_avisado_em: null } : {}) });
      return structuredClone(atual);
    },

    /** Só o que o servidor muda sozinho depois (o que o cliente disse no follow-up). */
    async atualizarResultado(agendamentoId, campos) {
      const r = resultados.get(agendamentoId);
      if (!r) return null;
      Object.assign(r, structuredClone(pegar(campos, ['motivo_cliente', 'motivo'])), { atualizado_em: agoraIso() });
      return structuredClone(r);
    },

    async listarResultados(agendamentoIds) {
      return structuredClone(agendamentoIds.map((id) => resultados.get(id)).filter(Boolean));
    },

    /** Vendas agendadas (com os dados da reunião), pelo dia de fechar. */
    async listarVendasAgendadas({ limite = 500 } = {}) {
      return structuredClone(
        [...resultados.values()]
          .filter((r) => r.resultado === 'venda-agendada')
          .sort((a, b) => a.fechamento_em.localeCompare(b.fechamento_em))
          .slice(0, limite)
          .map((r) => ({ ...r, agendamento: agendamentos.find((a) => a.id === r.agendamento_id) ?? null })),
      );
    },

    /** O aviso do dia de fechar sai UMA vez só: devolve null se outra rodada chegou primeiro. */
    async reservarAvisoFechamento(agendamentoId) {
      const r = resultados.get(agendamentoId);
      if (!r || r.resultado !== 'venda-agendada' || r.fechamento_avisado_em) return null;
      r.fechamento_avisado_em = agoraIso();
      return structuredClone(r);
    },

    /** Reuniões confirmadas que já começaram (até `dias` atrás) e ainda não têm resultado. */
    async listarReunioesSemResultado({ agora: ref, dias = 30, limite = 100 }) {
      const t = +ref;
      return structuredClone(
        agendamentos
          .filter((a) => a.status === 'confirmado' && +new Date(a.inicio) <= t && +new Date(a.inicio) >= t - dias * 86_400_000 && !resultados.has(a.id))
          .sort((a, b) => +new Date(b.inicio) - +new Date(a.inicio))
          .slice(0, limite),
      );
    },

    // ───────── follow-up automático ─────────
    /** Cria o follow-up. Devolve null se o número já tem um ativo (nunca duas conversas ao mesmo tempo). */
    async criarFollowup({ chave, numero, agendamentoId = null, leadId = null, nome = '', responsavel, proximoEm = null, contexto = {} }) {
      if ([...followups.values()].some((f) => f.chave === chave && f.estado !== 'encerrado')) return null;
      const t = agoraIso();
      const linha = { id: randomUUID(), chave, numero, agendamento_id: agendamentoId && agendamentos.some((a) => a.id === agendamentoId) ? agendamentoId : null, lead_id: leadId && leads.has(leadId) ? leadId : null, nome, responsavel_email: responsavel, estado: 'pendente', motivo_fim: null, contexto: structuredClone(contexto), toques: 0, msgs_bot: 0, tentativas_envio: 0, proximo_em: proximoEm ? new Date(proximoEm).toISOString() : null, ultima_nossa_msg: null, ultima_nossa_em: null, ultima_cliente_em: null, criado_em: t, atualizado_em: t };
      followups.set(linha.id, linha);
      return structuredClone(linha);
    },

    async obterFollowup(id) {
      const f = followups.get(id);
      return f ? structuredClone(f) : null;
    },

    async atualizarFollowup(id, campos) {
      const f = followups.get(id);
      if (!f) return null;
      const novos = structuredClone(pegar(campos, CAMPOS_FOLLOWUP));
      for (const c of TEMPOS_FOLLOWUP) if (novos[c]) novos[c] = new Date(novos[c]).toISOString();
      Object.assign(f, novos, { atualizado_em: agoraIso() });
      return structuredClone(f);
    },

    /** Passa de um dos estados `de` para `para` UMA vez só (atômico). */
    async reservarFollowup(id, de, para) {
      const f = followups.get(id);
      if (!f || !de.includes(f.estado)) return null;
      Object.assign(f, { estado: para, atualizado_em: agoraIso() });
      return structuredClone(f);
    },

    async followupAtivo(chave) {
      const f = [...followups.values()].find((x) => x.chave === chave && x.estado !== 'encerrado');
      return f ? structuredClone(f) : null;
    },

    /** O mais recente deste número, em qualquer estado. */
    async ultimoFollowup(chave) {
      const lista = [...followups.values()].filter((x) => x.chave === chave).map((f, i) => ({ f, i }));
      lista.sort((a, b) => b.f.criado_em.localeCompare(a.f.criado_em) || b.i - a.i);
      return lista[0] ? structuredClone(lista[0].f) : null;
    },

    /** Os ativos e os que mudaram depois de `desdeIso` (o servidor monta o índice por número com isto). */
    async listarFollowupsDesde(desdeIso) {
      const desde = new Date(desdeIso).toISOString();
      return structuredClone([...followups.values()].filter((f) => f.estado !== 'encerrado' || f.atualizado_em >= desde));
    },

    /** O que o servidor precisa fazer agora: 1ª mensagem e lembretes na hora + envios que travaram (`enviando` há mais de `presaMin` minutos). */
    async listarFollowupsDevidos({ agora: t, limite = 20, presaMin = 10 }) {
      const ate = new Date(t).toISOString();
      const presa = new Date(+new Date(t) - presaMin * 60_000).toISOString();
      const lista = [...followups.values()].filter((f) => (['pendente', 'aguardando', 'conversando'].includes(f.estado) && f.proximo_em && f.proximo_em <= ate) || (f.estado === 'enviando' && f.atualizado_em <= presa));
      return structuredClone(lista.sort((a, b) => (a.proximo_em ?? a.atualizado_em).localeCompare(b.proximo_em ?? b.atualizado_em)).slice(0, limite));
    },

    /** O follow-up mais recente de cada reunião (para a lista da aba Reuniões mostrar o andamento). */
    async listarFollowupsPorAgendamento(agendamentoIds) {
      const porReuniao = new Map();
      for (const f of followups.values()) {
        if (!agendamentoIds.includes(f.agendamento_id)) continue;
        const atual = porReuniao.get(f.agendamento_id);
        if (!atual || f.criado_em >= atual.criado_em) porReuniao.set(f.agendamento_id, f);
      }
      return structuredClone([...porReuniao.values()]);
    },

    async contarFollowupsDesde(desdeIso) {
      const desde = new Date(desdeIso).toISOString();
      return [...followups.values()].filter((f) => f.criado_em >= desde).length;
    },

    async contarProspeccoesDesde(desdeIso) {
      const desde = new Date(desdeIso).toISOString();
      return [...prospeccoes.values()].filter((p) => p.criado_em >= desde).length;
    },

    /** Só os dados do arquivo; o conteúdo vem por obterArquivo. */
    async listarArquivos(leadId) {
      return [...arquivos.values()]
        .filter((a) => a.lead_id === leadId)
        .sort((a, b) => a.criado_em.localeCompare(b.criado_em))
        .map(({ conteudo, ...meta }) => ({ ...meta }));
    },

    async obterArquivo(id) {
      const a = arquivos.get(id);
      return a ? { ...a, conteudo: Buffer.from(a.conteudo) } : null;
    },

    async criarArquivo({ leadId, nome, tipo, conteudo, enviadoPor }) {
      if (!leads.has(leadId)) return null;
      const linha = { id: randomUUID(), lead_id: leadId, nome, tipo, tamanho: conteudo.length, conteudo: Buffer.from(conteudo), enviado_por: enviadoPor, criado_em: new Date(agora()).toISOString() };
      arquivos.set(linha.id, linha);
      const { conteudo: _c, ...meta } = linha;
      return { ...meta };
    },

    async removerArquivo(id) {
      return arquivos.delete(id);
    },

    // ───────── apresentações (PDFs que o anfitrião mostra na sala de reunião) ─────────
    async criarApresentacao({ titulo, nomeArquivo, pdf, sha256, paginas, criadoPor, criadoPorNome = '' }) {
      const t = new Date(agora()).toISOString();
      const linha = { id: randomUUID(), titulo, nome_arquivo: nomeArquivo, pdf: Buffer.from(pdf), pdf_sha256: sha256, tamanho: pdf.length, paginas, criado_por: criadoPor, criado_por_nome: criadoPorNome, criado_em: t, atualizado_em: t };
      apresentacoes.set(linha.id, linha);
      return apresentacaoLeve(linha);
    },

    async listarApresentacoes() {
      return [...apresentacoes.values()].reverse().sort((a, b) => b.criado_em.localeCompare(a.criado_em)).slice(0, 100).map(apresentacaoLeve); // empate no relógio: a mais recente inserida vem primeiro
    },

    async obterApresentacao(id, { completo = false } = {}) {
      const a = apresentacoes.get(id);
      if (!a) return null;
      return completo ? { ...a, pdf: Buffer.from(a.pdf) } : apresentacaoLeve(a);
    },

    async renomearApresentacao(id, titulo) {
      const a = apresentacoes.get(id);
      if (!a) return null;
      Object.assign(a, { titulo, atualizado_em: new Date(agora()).toISOString() });
      return apresentacaoLeve(a);
    },

    async removerApresentacao(id) {
      return apresentacoes.delete(id);
    },

    // ───────── contratos (PDF anexado ao cliente, enviado por e-mail e assinado pelo representante legal) ─────────
    async criarContrato({ leadId, nome, pdf, sha256, paginas, cajuNome, cajuCargo, cajuAssinatura, cajuAssinouEm, criadoPor, criadoPorNome = '' }) {
      if (!leads.has(leadId)) return null;
      const agoraIsoStr = new Date(agora()).toISOString();
      const linha = {
        id: randomUUID(), lead_id: leadId, nome, pdf: Buffer.from(pdf), pdf_sha256: sha256, tamanho: pdf.length, paginas, status: 'rascunho',
        caju_nome: cajuNome, caju_cargo: cajuCargo, caju_assinatura: Buffer.from(cajuAssinatura), caju_assinou_em: new Date(cajuAssinouEm ?? agora()).toISOString(),
        token_hash: null, enviado_para: null, enviado_em: null, expira_em: null, envios: 0, aberto_em: null,
        signatario_nome: null, signatario_cpf: null, signatario_cargo: null, assinado_em: null, assinado_ip: null, assinado_agente: null, pdf_assinado: null, pdf_assinado_sha256: null, copias: 0,
        criado_por: criadoPor, criado_por_nome: criadoPorNome, criado_em: agoraIsoStr, atualizado_em: agoraIsoStr,
      };
      contratos.set(linha.id, linha);
      return contratoLeve(linha);
    },

    async listarContratos(leadId) {
      return [...contratos.values()].filter((c) => c.lead_id === leadId).sort((a, b) => b.criado_em.localeCompare(a.criado_em)).map(contratoLeve);
    },

    /** `completo`: junta os PDFs, a assinatura da Caju e o hash do link (só o serviço pede). */
    async obterContrato(id, { completo = false } = {}) {
      return lerContrato(contratos.get(id), completo);
    },

    async obterContratoPorToken(tokenHash, { completo = false } = {}) {
      return lerContrato([...contratos.values()].find((x) => x.token_hash && x.token_hash === tokenHash), completo);
    },

    /** Marca como enviado com um link novo (o anterior deixa de valer). Só rascunho ou enviado; assinado/cancelado → null. */
    async enviarContrato(id, { tokenHash, para, em, expiraEm }) {
      const c = contratos.get(id);
      if (!c || !['rascunho', 'enviado'].includes(c.status)) return null;
      Object.assign(c, { status: 'enviado', token_hash: tokenHash, enviado_para: para, enviado_em: new Date(em).toISOString(), expira_em: new Date(expiraEm).toISOString(), envios: c.envios + 1, aberto_em: null, atualizado_em: agoraIso() });
      return contratoLeve(c);
    },

    /** O e-mail do primeiro envio não saiu: volta a rascunho (só quando era o primeiro envio). */
    async desfazerEnvioContrato(id) {
      const c = contratos.get(id);
      if (!c || c.status !== 'enviado' || c.envios !== 1) return null;
      Object.assign(c, { status: 'rascunho', token_hash: null, enviado_para: null, enviado_em: null, expira_em: null, envios: 0, aberto_em: null, atualizado_em: agoraIso() });
      return contratoLeve(c);
    },

    /** Guarda a primeira abertura do link. Devolve true só na primeira vez. */
    async registrarAberturaContrato(id, em) {
      const c = contratos.get(id);
      if (!c || c.status !== 'enviado' || c.aberto_em) return false;
      c.aberto_em = new Date(em).toISOString();
      return true;
    },

    /** A assinatura. Atômica: só vale se o contrato está enviado e o prazo não passou; a segunda tentativa recebe null. */
    async assinarContrato(id, { em, nome, cpf, cargo, ip, agente, pdfAssinado, sha256Assinado, baixarAte, provas }) {
      const c = contratos.get(id);
      const t = new Date(em).getTime();
      if (!c || c.status !== 'enviado' || !c.expira_em || new Date(c.expira_em).getTime() <= t) return null;
      Object.assign(c, {
        status: 'assinado', assinado_em: new Date(t).toISOString(), signatario_nome: nome, signatario_cpf: cpf, signatario_cargo: cargo, assinado_ip: ip ?? null, assinado_agente: agente ?? null,
        pdf_assinado: Buffer.from(pdfAssinado), pdf_assinado_sha256: sha256Assinado, expira_em: new Date(baixarAte).toISOString(), atualizado_em: new Date(t).toISOString(),
      });
      provasContrato.set(id, { rg_frente: provas.rgFrente, rg_verso: provas.rgVerso, selfie: provas.selfie, assinatura: provas.assinatura, criado_em: new Date(t).toISOString() });
      return contratoLeve(c);
    },

    async cancelarContrato(id) {
      const c = contratos.get(id);
      if (!c || !['rascunho', 'enviado'].includes(c.status)) return null;
      Object.assign(c, { status: 'cancelado', token_hash: null, atualizado_em: agoraIso() });
      return contratoLeve(c);
    },

    /** Só rascunho ou cancelado se apaga. Contrato enviado precisa ser cancelado antes; assinado nunca. */
    async removerContrato(id) {
      const c = contratos.get(id);
      if (!c || !['rascunho', 'cancelado'].includes(c.status)) return false;
      return apagarContrato(id);
    },

    async obterProvasContrato(id) {
      const p = provasContrato.get(id);
      return p ? { ...p } : null;
    },

    async registrarEventoContrato({ contratoId, tipo, por = null, ip = null, detalhes = {}, em }) {
      if (!contratos.has(contratoId)) return null;
      const e = { contrato_id: contratoId, tipo, por, ip, detalhes: structuredClone(detalhes), em: new Date(em ?? agora()).toISOString() };
      eventosContrato.push(e);
      return { ...e };
    },

    async listarEventosContrato(contratoId) {
      return eventosContrato.filter((e) => e.contrato_id === contratoId).map((e) => structuredClone(e));
    },

    /** Conta mais uma cópia enviada por e-mail, respeitando o teto. */
    async somarCopiaContrato(id, maximo) {
      const c = contratos.get(id);
      if (!c || c.status !== 'assinado' || c.copias >= maximo) return null;
      c.copias += 1;
      return contratoLeve(c);
    },

    async temContratoAssinado(leadId) {
      return [...contratos.values()].some((c) => c.lead_id === leadId && c.status === 'assinado');
    },

    async obterConfigContrato() {
      return configContrato ? { ...configContrato, assinatura: Buffer.from(configContrato.assinatura) } : null;
    },

    async salvarConfigContrato({ nome, cargo, assinatura, por }) {
      configContrato = { nome, cargo, assinatura: Buffer.from(assinatura), atualizado_por: por, atualizado_em: agoraIso() };
      return { ...configContrato, assinatura: Buffer.from(assinatura) };
    },

    // ───────── conversas do WhatsApp (aba Suporte; o texto chega aqui JÁ cifrado) ─────────
    async zapGravarMensagem({ chat, msg }) {
      const c = zapConversas.get(chat.id) ?? { id: chat.id, jid: chat.jid, numero: chat.numero, nome: null, donoNumero: null, naoLidas: 0, ultimoEm: 0, mensagens: new Map() };
      c.nome = chat.nome ?? c.nome;
      c.donoNumero = chat.donoNumero ?? c.donoNumero;
      c.naoLidas = chat.naoLidas;
      c.ultimoEm = Math.max(c.ultimoEm, chat.ultimoEm);
      if (!c.mensagens.has(msg.id)) c.mensagens.set(msg.id, { id: msg.id, deMim: msg.deMim, textoCifrado: msg.textoCifrado, midia: msg.midia, em: msg.em });
      zapConversas.set(c.id, c);
    },

    /** Áudio da mensagem (bytes JÁ cifrados). Só entra se a mensagem existe (como a chave estrangeira do banco) e uma vez só. */
    async zapGravarAudio({ chatId, msgId, mime, segundos, dados }) {
      const m = zapConversas.get(chatId)?.mensagens.get(msgId);
      if (!m || m.audio) return false;
      m.audio = { mime, segundos, dados: Buffer.from(dados) };
      return true;
    },

    async zapObterAudio(chatId, msgId) {
      const a = zapConversas.get(chatId)?.mensagens.get(msgId)?.audio;
      return a ? { mime: a.mime, segundos: a.segundos, dados: Buffer.from(a.dados) } : null;
    },

    async zapBytesDeAudios() {
      let n = 0;
      for (const c of zapConversas.values()) for (const m of c.mensagens.values()) n += m.audio?.dados.length ?? 0;
      return n;
    },

    async zapAtualizarConversa(id, { nome = null, naoLidas = null } = {}) {
      const c = zapConversas.get(id);
      if (!c) return;
      if (nome !== null) c.nome = nome;
      if (naoLidas !== null) c.naoLidas = naoLidas;
    },

    async zapApagarMensagens(chatId, msgIds) {
      const c = zapConversas.get(chatId);
      return c ? msgIds.filter((id) => c.mensagens.delete(id)).length : 0;
    },

    async zapApagarConversas(ids) {
      return ids.filter((id) => zapConversas.delete(id)).length;
    },

    async zapCarregar({ desdeMs, maxConversas, porConversa }) {
      return [...zapConversas.values()]
        .filter((c) => c.ultimoEm >= desdeMs)
        .sort((a, b) => b.ultimoEm - a.ultimoEm)
        .slice(0, maxConversas)
        .map((c) => ({ id: c.id, jid: c.jid, numero: c.numero, nome: c.nome, donoNumero: c.donoNumero, naoLidas: c.naoLidas, ultimoEm: c.ultimoEm, mensagens: [...c.mensagens.values()].filter((m) => m.em >= desdeMs).sort((a, b) => a.em - b.em).slice(-porConversa).map(({ audio, ...m }) => ({ ...m, ...(audio ? { audio: { mime: audio.mime, segundos: audio.segundos } } : {}) })) }));
    },

    async zapExpirar(antesMs) {
      let conversas = 0;
      let mensagens = 0;
      for (const [id, c] of zapConversas) {
        if (c.ultimoEm < antesMs) {
          zapConversas.delete(id);
          conversas += 1;
          continue;
        }
        for (const [mid, m] of c.mensagens) if (m.em < antesMs) mensagens += c.mensagens.delete(mid) ? 1 : 0;
      }
      return { conversas, mensagens };
    },

    async zapApagarTudo() {
      const n = zapConversas.size;
      zapConversas.clear();
      return n;
    },

    async zapApagarDeOutroNumero(numero) {
      let n = 0;
      for (const [id, c] of zapConversas) if (c.donoNumero && c.donoNumero !== numero) n += zapConversas.delete(id) ? 1 : 0;
      return n;
    },

    async contarAbordagens(desde) {
      return [...leads.values()].filter((l) => l.abordado_em && +new Date(l.abordado_em) >= +desde).length;
    },

    async limparExpirados(ref) {
      const t = ref ? +ref : agora();
      for (const [h, s] of sessoes) if (s.expiraEm <= t) sessoes.delete(h);
      for (const [k, s] of salas) if (+new Date(s.expira_em) < t - 86_400_000) salas.delete(k);
    },
  };
}
