// Metas rastreáveis da equipe: o gestor designa (título, alvo, nicho, região, prazo) e a pessoa vê a meta em todas as áreas do painel.
// O andamento é CALCULADO pelo servidor a partir do CRM (abordagens, clientes novos, vendas) ou marcado pela própria pessoa (manual).
// Regras: só quem tem acesso total cria, edita, cancela e apaga; cada pessoa vê as SUAS metas (e só o gestor vê as dos outros).
import { podeGerirEquipe } from '../../shared/acesso.js';
import { LIMITES_META, percentualDaMeta, rotuloTipoMeta, statusDaMeta, unidadeDaMeta } from '../../shared/metas.js';
import { ErroHttp } from '../lib/erros.js';
import { hojeSP, somarDias } from '../lib/tempo.js';
import { emailNovaMeta } from '../mailer/modelos.js';

const naoEncontrada = () => new ErroHttp(404, 'NAO_ENCONTRADO', 'Meta não encontrada.');
const diaSP = (iso) => (iso ? hojeSP(new Date(iso)) : null);

export function criarServicoMetas({ repo, equipe, mailer, config, relogio = () => new Date(), log = console }) {
  const hoje = () => hojeSP(relogio());

  function exigirGestor(ator) {
    if (!podeGerirEquipe(ator)) throw new ErroHttp(403, 'SEM_PERMISSAO', 'Só quem tem acesso total pode fazer isto.');
  }

  /** Quanto cada meta já andou. Só abre o CRM se houver meta automática. */
  async function progressos(metas) {
    const mapa = new Map();
    const automaticas = metas.filter((m) => m.tipo !== 'manual');
    for (const m of metas) if (m.tipo === 'manual') mapa.set(m.id, m.progresso_manual);
    if (!automaticas.length) return mapa;
    const [leads, vendas] = await Promise.all([repo.listarLeads(), automaticas.some((m) => m.tipo === 'vendas') ? repo.listarVendasComParcelas() : []]);
    const closerDoLead = new Map(leads.map((l) => [l.id, l.closer_email]));
    for (const m of automaticas) {
      const dentro = (dia) => !!dia && dia >= m.inicio && dia <= m.prazo;
      let n = 0;
      if (m.tipo === 'abordagens') n = leads.filter((l) => l.sdr_email === m.responsavel_email && dentro(diaSP(l.abordado_em))).length;
      else if (m.tipo === 'leads_novos') n = leads.filter((l) => l.sdr_email === m.responsavel_email && dentro(diaSP(l.criado_em))).length;
      else if (m.tipo === 'vendas') n = vendas.filter((v) => (closerDoLead.get(v.lead_id) === m.responsavel_email || v.criado_por === m.responsavel_email) && dentro(v.vendido_em ?? diaSP(v.criado_em))).length;
      mapa.set(m.id, n);
    }
    return mapa;
  }

  const paraApi = (m, progresso) => {
    const status = statusDaMeta({ progresso, alvo: m.alvo, inicio: m.inicio, prazo: m.prazo, canceladaEm: m.cancelada_em, hoje: hoje() });
    return {
      id: m.id,
      titulo: m.titulo,
      descricao: m.descricao,
      responsavel: { email: m.responsavel_email, nome: m.responsavel_nome },
      tipo: m.tipo,
      tipoRotulo: rotuloTipoMeta(m.tipo),
      unidade: unidadeDaMeta(m.tipo),
      automatica: m.tipo !== 'manual',
      alvo: m.alvo,
      nicho: m.nicho,
      regiao: m.regiao,
      inicio: m.inicio,
      prazo: m.prazo,
      progresso,
      percentual: percentualDaMeta(progresso, m.alvo),
      status,
      criadoPor: m.criado_por,
      criadoEm: m.criado_em,
      canceladaEm: m.cancelada_em,
    };
  };

  async function comProgresso(metas) {
    const p = await progressos(metas);
    return metas.map((m) => paraApi(m, p.get(m.id) ?? 0));
  }

  /** As metas de quem está logado (todas as que ainda importam: andamento, concluídas e encerradas recentes, sem as canceladas). */
  async function minhas(ator) {
    const todas = (await repo.listarMetas({ responsavel: ator.email })).filter((m) => !m.cancelada_em && m.prazo >= somarDias(hoje(), -14));
    return { metas: await comProgresso(todas) };
  }

  /** Visão do gestor: todas as metas + quem pode receber meta. */
  async function todas(ator, { responsavel = null } = {}) {
    exigirGestor(ator);
    const metas = await repo.listarMetas({ responsavel });
    return { metas: await comProgresso(metas), pessoas: await equipe.pessoas() };
  }

  async function obter(ator, id) {
    const m = await repo.obterMeta(id);
    if (!m || (m.responsavel_email !== ator.email && !podeGerirEquipe(ator))) throw naoEncontrada(); // não revela que existe
    return { meta: (await comProgresso([m]))[0] };
  }

  async function pessoa(email) {
    const p = (await equipe.pessoas()).find((x) => x.email === email);
    if (!p) throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { responsavelEmail: 'Escolha uma pessoa da equipe.' });
    return p;
  }

  async function checarLimites(responsavelEmail, ignorarId = null) {
    const todasMetas = await repo.listarMetas({});
    if (todasMetas.length >= LIMITES_META.total && !ignorarId) throw new ErroHttp(422, 'LIMITE_METAS', `O painel chegou ao limite de ${LIMITES_META.total} metas. Apague as antigas.`);
    const ativas = todasMetas.filter((m) => m.id !== ignorarId && m.responsavel_email === responsavelEmail && !m.cancelada_em && m.prazo >= hoje());
    if (ativas.length >= LIMITES_META.ativasPorPessoa) throw new ErroHttp(422, 'LIMITE_METAS', `Esta pessoa já tem ${LIMITES_META.ativasPorPessoa} metas em andamento.`);
  }

  function checarDatas(inicio, prazo) {
    if (prazo < inicio) throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { prazo: 'O prazo não pode ser antes do início.' });
    if (somarDias(inicio, LIMITES_META.diasMax) < prazo) throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { prazo: `A meta pode durar até ${LIMITES_META.diasMax} dias.` });
  }

  async function avisarPessoa(m, ator) {
    try {
      await mailer.enviar({
        para: m.responsavel_email,
        ...emailNovaMeta({ nome: m.responsavel_nome, designadoPor: ator.nome, meta: m, tipoRotulo: rotuloTipoMeta(m.tipo), unidade: unidadeDaMeta(m.tipo), url: `${config.siteUrl}/admin#metas` }),
        chaveIdempotencia: `meta-${m.id}-${m.responsavel_email}`,
      });
      return true;
    } catch (erro) {
      log.error('[metas] falha ao avisar a pessoa por e-mail:', erro.message);
      return false;
    }
  }

  async function criar(ator, d) {
    exigirGestor(ator);
    const resp = await pessoa(d.responsavelEmail);
    const inicio = d.inicio ?? hoje();
    checarDatas(inicio, d.prazo);
    if (d.prazo < hoje()) throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { prazo: 'O prazo já passou.' });
    await checarLimites(resp.email);
    const m = await repo.criarMeta({ titulo: d.titulo, descricao: d.descricao ?? '', responsavel_email: resp.email, responsavel_nome: resp.nome, tipo: d.tipo, alvo: d.alvo, nicho: d.nicho ?? null, regiao: d.regiao ?? null, inicio, prazo: d.prazo, criado_por: ator.email });
    const emailEnviado = await avisarPessoa(m, ator);
    return { meta: (await comProgresso([m]))[0], emailEnviado };
  }

  async function editar(ator, id, d) {
    exigirGestor(ator);
    const atual = await repo.obterMeta(id);
    if (!atual) throw naoEncontrada();
    const campos = {};
    for (const k of ['titulo', 'descricao', 'tipo', 'alvo', 'nicho', 'regiao', 'inicio', 'prazo']) if (k in d) campos[k] = d[k] ?? (k === 'descricao' ? '' : null);
    let mudouPessoa = false;
    if (d.responsavelEmail && d.responsavelEmail !== atual.responsavel_email) {
      const resp = await pessoa(d.responsavelEmail);
      await checarLimites(resp.email, id);
      Object.assign(campos, { responsavel_email: resp.email, responsavel_nome: resp.nome });
      mudouPessoa = true;
    }
    if ('cancelada' in d) campos.cancelada_em = d.cancelada ? relogio().toISOString() : null;
    checarDatas(campos.inicio ?? atual.inicio, campos.prazo ?? atual.prazo);
    const m = await repo.atualizarMeta(id, campos);
    if (!m) throw naoEncontrada();
    const emailEnviado = mudouPessoa ? await avisarPessoa(m, ator) : null; // só avisa por e-mail quando a meta muda de dono
    return { meta: (await comProgresso([m]))[0], emailEnviado };
  }

  async function remover(ator, id) {
    exigirGestor(ator);
    if (!(await repo.removerMeta(id))) throw naoEncontrada();
    return { ok: true };
  }

  /** Meta manual: a própria pessoa (ou o gestor) marca o andamento. As automáticas contam sozinhas. */
  async function registrarProgresso(ator, id, { valor, incremento }) {
    const m = await repo.obterMeta(id);
    if (!m || (m.responsavel_email !== ator.email && !podeGerirEquipe(ator))) throw naoEncontrada();
    if (m.tipo !== 'manual') throw new ErroHttp(422, 'META_AUTOMATICA', 'Esta meta conta sozinha, a partir do CRM.');
    if (m.cancelada_em) throw new ErroHttp(409, 'META_ENCERRADA', 'Esta meta foi cancelada.');
    const novo = Math.min(LIMITES_META.alvoMax, Math.max(0, valor ?? m.progresso_manual + incremento));
    const salva = await repo.atualizarMeta(id, { progresso_manual: novo });
    return { meta: (await comProgresso([salva]))[0] };
  }

  return { minhas, todas, obter, criar, editar, remover, registrarProgresso };
}
