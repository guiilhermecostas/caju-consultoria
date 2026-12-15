// CRM: leads por etapa (arrastar entre colunas), etiquetas da equipe, comentários, anexos, checklists, vendas e retornos agendados.
// Quem pode o quê é decidido aqui (o servidor), nunca pelo navegador:
//  · qualquer pessoa com acesso ao CRM cria/edita/move leads, comenta, anexa, usa checklists, etiquetas e registra vendas;
//  · apagar lead, apagar venda e renomear/apagar etiqueta ficam com quem tem acesso total (são ações que atingem o time todo);
//  · comentário e arquivo só quem escreveu/enviou apaga (ou o acesso total);
//  · retornos (ligar de novo ao cliente no dia e horário combinados): qualquer pessoa com acesso ao CRM marca, reagenda, conclui ou cancela.
import { podeAcessar, podeGerirEquipe } from '../../shared/acesso.js';
import { ETAPA_INICIAL, LIMITES_ETIQUETAS, chaveLead, rotuloEtapa, semEmailReal } from '../../shared/crm.js';
import { AVISO_RETORNO, FASES_DE_HOJE, FASES_RETORNO, FASES_URGENTES, LIMITES_RETORNO, rotuloQuando, situacaoRetorno, tentativaDoRetorno } from '../../shared/retornos.js';
import { LIMITES_VENDA, formatarReais, resumirVendas } from '../../shared/vendas.js';
import { situacaoContrato } from '../../shared/contrato.js';
import { LIMITE_ARQUIVOS_POR_LEAD, LIMITE_TOTAL_POR_LEAD, inspecionarArquivo } from '../lib/anexos.js';
import { ErroHttp } from '../lib/erros.js';
import { esquemaEncaixe, validar } from '../lib/validacao.js';
import { hojeSP, localParaUtc, somarDias } from '../lib/tempo.js';
import { chaveZap } from '../../shared/zap.js';
import { criarIndiceDeContatos } from '../lib/contatos-crm.js';
import { acoesVazio } from './acoes.js';

const LIMITE_RETORNOS_PENDENTES = LIMITES_RETORNO.pendentes;
export const LIMITES_CRM = Object.freeze({ leads: 5000, comentariosPorLead: 500, checklistsPorLead: 10, tarefasPorChecklist: 50, historico: 100 });
const PASSO_ORDEM = 1024;

const naoEncontrado = (o) => new ErroHttp(404, 'NAO_ENCONTRADO', `${o} não encontrado.`);
const exigirGestor = (ator, acao) => {
  if (!podeGerirEquipe(ator)) throw new ErroHttp(403, 'SEM_PERMISSAO', `Só quem tem acesso total pode ${acao}.`);
};

/** Lead como a API entrega (camelCase). `completo` inclui notas, histórico e sócios; a lista do quadro vai enxuta. */
function paraApi(l, { completo = false, etiquetas = [], contagem = {}, vendas = null, retorno = null } = {}) {
  const base = {
    id: l.id,
    nome: l.nome,
    categoria: l.categoria,
    endereco: l.endereco,
    whatsapp: l.whatsapp,
    telefone: l.telefone,
    email: l.email ?? null,
    instagram: l.instagram,
    seguidores: l.seguidores,
    site: l.site,
    cnpj: l.cnpj,
    razaoSocial: l.razao_social,
    googleStatus: l.google_status,
    origem: l.origem,
    etapa: l.etapa,
    ordem: l.ordem,
    sdr: l.sdr_email,
    closer: l.closer_email,
    abordadoEm: l.abordado_em,
    criadoEm: l.criado_em,
    atualizadoEm: l.atualizado_em,
    etiquetas,
    comentarios: contagem.comentarios ?? 0,
    arquivos: contagem.arquivos ?? 0,
    tarefas: contagem.tarefas ? { total: contagem.tarefas, feitas: contagem.tarefasFeitas ?? 0 } : null,
    venda: vendas,
    proximoRetorno: retorno,
    temNotas: l.notas.length > 0,
  };
  return completo ? { ...base, notas: l.notas, socios: l.socios, historico: l.historico } : base;
}

export const comentarioApi = (c) => ({ id: c.id, autorEmail: c.autor_email, autorNome: c.autor_nome, texto: c.texto, criadoEm: c.criado_em });
export const arquivoApi = (a) => ({ id: a.id, nome: a.nome, tipo: a.tipo, tamanho: a.tamanho, enviadoPor: a.enviado_por, criadoEm: a.criado_em });
export const etiquetaApi = (e) => ({ id: e.id, nome: e.nome, cor: e.cor });
export const parcelaApi = (p) => ({ id: p.id, numero: p.numero, valorCentavos: p.valor_centavos, vencimento: p.vencimento, pagoEm: p.pago_em });
export const vendaApi = (v) => ({ id: v.id, descricao: v.descricao, valorCentavos: v.valor_centavos, forma: v.forma, vendidoEm: v.vendido_em, criadoPor: v.criado_por, criadoEm: v.criado_em, parcelas: v.parcelas.map(parcelaApi) });
/** Ids de etiqueta de um cliente → objetos { id, nome, cor }, na ordem da lista geral (a tela desenha os chips direto daqui). */
const comoEtiquetas = (todas, ids = []) => {
  const set = new Set(ids);
  return todas.filter((e) => set.has(e.id)).map(etiquetaApi);
};
const nomeDaPessoa = (nomes, email) => nomes.get(email) ?? String(email ?? '').split('@')[0];
/** Retorno como a API entrega. `situacao` é calculada pelo servidor (atrasado / hoje / próximo / feito) com o relógio dele. */
export const retornoApi = (r, { agora, nomes, lead = null, tentativa = null }) => ({
  id: r.id,
  leadId: r.lead_id,
  quando: r.quando,
  nota: r.nota,
  responsavel: { email: r.responsavel_email, nome: nomeDaPessoa(nomes, r.responsavel_email) },
  criadoPor: nomeDaPessoa(nomes, r.criado_por),
  feitoEm: r.feito_em,
  feitoPor: r.feito_por ? nomeDaPessoa(nomes, r.feito_por) : null,
  situacao: situacaoRetorno(r.quando, agora, r.feito_em, tentativa),
  tentativa,
  ...(lead ? { cliente: { id: lead.id, nome: lead.nome, whatsapp: lead.whatsapp, telefone: lead.telefone, etapa: lead.etapa } } : {}),
});
export const checklistApi = (c) => ({ id: c.id, titulo: c.titulo, itens: c.itens.map((t) => ({ id: t.id, texto: t.texto, feito: t.feito, feitoPor: t.feito_por, feitoEm: t.feito_em })) });

export function criarServicoCrm({ repo, equipe, agenda = null, acoes = acoesVazio, relogio = () => new Date(), log = console }) {
  const agoraIso = () => relogio().toISOString();

  // Etiquetas por número de WhatsApp (a aba Suporte consulta a cada 3 s): guarda por poucos segundos e some a cada alteração do CRM.
  let cacheZap = null;
  const apagaCacheZap = (fn) => async (...args) => {
    try {
      return await fn(...args);
    } finally {
      cacheZap = null;
    }
  };

  /** Mapa chaveZap → etiquetas ({id,nome,cor}) do cliente do CRM que tem aquele WhatsApp. Só quem tem etiqueta entra. */
  async function etiquetasPorWhatsapp() {
    const agora = relogio().getTime();
    if (cacheZap && agora - cacheZap.em < 5000) return cacheZap.mapa;
    const [leads, todas, porLead] = await Promise.all([repo.listarLeads(), repo.listarEtiquetas(), repo.etiquetasPorLead()]);
    const mapa = new Map();
    for (const l of leads) {
      const chave = chaveZap(l.whatsapp);
      const lista = comoEtiquetas(todas, porLead[l.id]);
      if (chave && lista.length && !mapa.has(chave)) mapa.set(chave, lista); // mesmo número em dois clientes: vale o primeiro
    }
    cacheZap = { em: agora, mapa };
    return mapa;
  }

  /** Cliente do CRM que tem este telefone (WhatsApp ou fixo), comparando só os números. Usado pelas ligações do Suporte. */
  async function leadPorTelefone(telefone) {
    const chave = chaveZap(telefone);
    if (!chave) return null;
    const achado = (await repo.listarLeads()).find((l) => chaveZap(l.whatsapp) === chave || chaveZap(l.telefone) === chave);
    return achado ? { id: achado.id, nome: achado.nome } : null;
  }

  /** Nome e telefones do cliente (WhatsApp primeiro, depois o fixo), para ligar. Cliente que não existe: null. */
  async function contatoDoLead(id) {
    const l = await repo.obterLead(id);
    return l ? { id: l.id, nome: l.nome, telefones: [l.whatsapp, l.telefone].filter(Boolean) } : null;
  }

  /** Anotação no histórico do cliente feita por outro serviço (ligações). Cliente que sumiu: não faz nada. */
  async function anotarPara(leadId, nomeDaPessoa, texto) {
    const lead = leadId ? await repo.obterLead(leadId) : null;
    if (lead) await anotar(lead, { nome: nomeDaPessoa }, texto);
  }

  // ───────── base ─────────
  async function leadOuErro(id) {
    const l = await repo.obterLead(id);
    if (!l) throw naoEncontrado('Cliente');
    return l;
  }

  /** Registra no histórico do cliente (limite de 100; o mais antigo sai). */
  async function anotar(lead, ator, texto) {
    const historico = [...lead.historico, { em: agoraIso(), por: ator.nome, texto }].slice(-LIMITES_CRM.historico);
    lead.historico = historico;
    await repo.atualizarLead(lead.id, { historico });
  }

  async function checarPessoas(campos) {
    const emails = new Set((await equipe.pessoas()).map((p) => p.email));
    const erros = {};
    for (const [campo, email] of Object.entries(campos)) if (email && !emails.has(email)) erros[campo] = 'Esta pessoa não está na equipe.';
    if (Object.keys(erros).length) throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', erros);
  }

  async function fimDaColuna(etapa, ignorarId = null) {
    const col = (await repo.listarLeads()).filter((x) => x.etapa === etapa && x.id !== ignorarId);
    return col.length ? col[col.length - 1].ordem + PASSO_ORDEM : PASSO_ORDEM;
  }

  function resumoDeVendas(lista) {
    const porLead = {};
    for (const v of lista) {
      const x = (porLead[v.lead_id] ??= { vendidoCentavos: 0, recebidoCentavos: 0 });
      x.vendidoCentavos += v.valor_centavos;
      x.recebidoCentavos += v.parcelas.filter((p) => p.pago_em).reduce((s, p) => s + p.valor_centavos, 0);
    }
    return porLead;
  }

  /**
   * Para cada retorno JÁ VENCIDO e pendente: o que as ligações dizem ('atendida' | 'sem-resposta' | null). Uma leitura só (as ligações
   * dos clientes envolvidos desde 30 min antes do retorno mais antigo). Quem decide "perdido" ou "cliente sumiu" é o servidor.
   */
  async function tentativasDosRetornos(lista) {
    const agoraMs = relogio().getTime();
    const vencidos = lista.filter((r) => !r.feito_em && new Date(r.quando).getTime() <= agoraMs);
    const mapa = new Map();
    if (!vencidos.length) return mapa;
    const desde = new Date(Math.min(...vencidos.map((r) => new Date(r.quando).getTime())) - FASES_RETORNO.janelaTentativaMin * 60_000);
    const ligs = await repo.ligacoesDosClientes({ leadIds: [...new Set(vencidos.map((r) => r.lead_id))], desde });
    for (const r of vencidos) mapa.set(r.id, tentativaDoRetorno(r.quando, ligs.filter((l) => l.lead_id === r.lead_id)));
    return mapa;
  }

  // ───────── quadro ─────────
  /** Tudo que o quadro precisa numa chamada só. */
  async function painel(ator) {
    const [leads, etiquetas, porLead, contagens, vendas, pessoas, pendentes] = await Promise.all([repo.listarLeads(), repo.listarEtiquetas(), repo.etiquetasPorLead(), repo.contagensPorLead(), repo.listarVendasComParcelas(), equipe.pessoas(), repo.listarRetornos({ feito: false, limite: LIMITE_RETORNOS_PENDENTES })]);
    const vendasPorLead = resumoDeVendas(vendas);
    const agora = agoraIso();
    // O retorno mais próximo de cada cliente aparece no cartão; o resumo conta o que é da pessoa logada (e o que é de todos).
    const proximoPorLead = new Map();
    const resumoRetornos = { meusAtrasados: 0, meusHoje: 0, atrasados: 0, hoje: 0 };
    const tentativas = await tentativasDosRetornos(pendentes);
    for (const r of pendentes) {
      const tentativa = tentativas.get(r.id) ?? null;
      const situacao = situacaoRetorno(r.quando, agora, null, tentativa);
      if (!proximoPorLead.has(r.lead_id)) proximoPorLead.set(r.lead_id, { id: r.id, quando: r.quando, situacao, tentativa, responsavel: r.responsavel_email });
      const urgente = FASES_URGENTES.includes(situacao);
      if (urgente || FASES_DE_HOJE.includes(situacao)) {
        resumoRetornos[urgente ? 'atrasados' : 'hoje'] += 1;
        if (r.responsavel_email === ator.email) resumoRetornos[urgente ? 'meusAtrasados' : 'meusHoje'] += 1;
      }
    }
    return {
      agora,
      leads: leads.map((l) => paraApi(l, { etiquetas: comoEtiquetas(etiquetas, porLead[l.id]), contagem: contagens[l.id], vendas: vendasPorLead[l.id] ?? null, retorno: proximoPorLead.get(l.id) ?? null })),
      etiquetas: etiquetas.map(etiquetaApi),
      pessoas,
      retornos: resumoRetornos,
    };
  }

  async function detalhe(id) {
    const l = await leadOuErro(id);
    const [porLead, todas, comentarios, arquivos, checklists, vendas, pendentes, feitos, pessoas, contratos] = await Promise.all([repo.etiquetasPorLead(), repo.listarEtiquetas(), repo.listarComentarios(id), repo.listarArquivos(id), repo.listarChecklists(id), repo.listarVendas(id), repo.listarRetornos({ feito: false, leadId: id }), repo.listarRetornos({ feito: true, leadId: id, limite: 10 }), equipe.pessoas(), repo.listarContratos(id)]);
    const nomes = new Map(pessoas.map((p) => [p.email, p.nome]));
    const agora = agoraIso();
    const tentativas = await tentativasDosRetornos(pendentes);
    return {
      agora,
      retornos: [...pendentes, ...feitos].map((r) => retornoApi(r, { agora, nomes, tentativa: tentativas.get(r.id) ?? null })),
      lead: paraApi(l, { completo: true, etiquetas: comoEtiquetas(todas, porLead[id]) }),
      comentarios: comentarios.map(comentarioApi),
      arquivos: arquivos.map(arquivoApi),
      checklists: checklists.map(checklistApi),
      vendas: vendas.map(vendaApi),
      contratos: contratos.map((c) => ({ id: c.id, nome: c.nome, status: situacaoContrato(c, agora) })), // só para o selo da aba; a aba Contrato busca o resto
    };
  }

  async function criarLead(ator, d) {
    await checarPessoas({ sdr: d.sdr, closer: d.closer });
    const chave = chaveLead({ whatsapp: d.whatsapp, instagram: d.instagram, nome: d.nome, endereco: d.endereco });
    const existente = await repo.obterLeadPorChave(chave);
    if (existente) {
      await completarDadosDaBusca(existente, d);
      return { lead: paraApi(existente), jaExistia: true };
    }
    if ((await repo.contarLeads()) >= LIMITES_CRM.leads) throw new ErroHttp(422, 'LIMITE_CRM', `O CRM chegou ao limite de ${LIMITES_CRM.leads} clientes.`);
    const etapa = d.etapa ?? ETAPA_INICIAL;
    const criado = await repo.criarLead({
      chave,
      origem: d.origem,
      etapa,
      ordem: await fimDaColuna(etapa),
      nome: d.nome,
      categoria: d.categoria ?? null,
      endereco: d.endereco ?? null,
      whatsapp: d.whatsapp ?? null,
      telefone: d.telefone ?? null,
      email: d.email ?? null,
      instagram: d.instagram ?? null,
      seguidores: d.seguidores ?? null,
      site: d.site ?? null,
      cnpj: d.cnpj ?? null,
      razao_social: d.razaoSocial ?? null,
      socios: d.socios ?? [],
      google_status: d.googleStatus ?? null,
      nicho: d.nicho ?? null,
      regiao: d.regiao ?? null,
      avaliacoes: d.avaliacoes ?? null,
      nota: arredondarNota(d.nota),
      notas: d.notas ?? '',
      sdr_email: d.sdr === undefined ? (d.origem === 'sdr' && podeAcessar(ator, 'sdr') ? ator.email : null) : d.sdr, // contato vindo da aba SDR: quem buscou é o SDR dele (a menos que escolha outro)
      closer_email: d.closer ?? null,
      historico: [{ em: agoraIso(), por: ator.nome, texto: d.origem === 'manual' ? 'Adicionou o cliente manualmente' : 'Salvou o cliente vindo da busca do SDR' }],
    });
    if (!criado) return { lead: paraApi(await repo.obterLeadPorChave(chave)), jaExistia: true }; // outra aba criou no mesmo instante
    await acoes.registrar(ator, 'lead-salvo', { leadId: criado.id, nicho: d.nicho ?? d.categoria, regiao: d.regiao, detalhes: { origem: d.origem } });
    return { lead: paraApi(criado), jaExistia: false };
  }

  const arredondarNota = (n) => (typeof n === 'number' ? Math.round(n * 10) / 10 : null);

  /** Cliente que já estava no CRM (salvo antes dos KPIs) ganha nicho, região e dados do Google da nova busca, só onde ainda estava vazio. */
  async function completarDadosDaBusca(existente, d) {
    const novos = {};
    if (existente.nicho == null && d.nicho) novos.nicho = d.nicho;
    if (existente.regiao == null && d.regiao) novos.regiao = d.regiao;
    if (existente.avaliacoes == null && Number.isInteger(d.avaliacoes)) novos.avaliacoes = d.avaliacoes;
    if (existente.nota == null && typeof d.nota === 'number') novos.nota = arredondarNota(d.nota);
    if (existente.email == null && d.email) novos.email = d.email;
    if (!Object.keys(novos).length) return;
    try {
      Object.assign(existente, (await repo.atualizarLead(existente.id, novos)) ?? {});
    } catch (erro) {
      log.error('[crm] dados da busca não completados:', erro.message); // detalhe a mais: nunca atrapalha salvar/abordar
    }
  }

  const CAMPOS_EDITAVEIS = { nome: 'nome', categoria: 'categoria', endereco: 'endereco', whatsapp: 'whatsapp', telefone: 'telefone', email: 'email', instagram: 'instagram', site: 'site', notas: 'notas', sdr: 'sdr_email', closer: 'closer_email' };

  async function editarLead(ator, id, campos) {
    const lead = await leadOuErro(id);
    await checarPessoas({ sdr: campos.sdr, closer: campos.closer });
    const mudancas = {};
    for (const [api, coluna] of Object.entries(CAMPOS_EDITAVEIS)) if (api in campos) mudancas[coluna] = campos[api] ?? (api === 'notas' ? '' : null);
    if (mudancas.nome === null) throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { nome: 'Informe o nome da empresa.' });
    const nomes = new Map((await equipe.pessoas()).map((p) => [p.email, p.nome]));
    const notas = [];
    if ('sdr_email' in mudancas && mudancas.sdr_email !== lead.sdr_email) notas.push(mudancas.sdr_email ? `Definiu o SDR: ${nomes.get(mudancas.sdr_email)}` : 'Tirou o SDR');
    if ('closer_email' in mudancas && mudancas.closer_email !== lead.closer_email) notas.push(mudancas.closer_email ? `Definiu o Closer: ${nomes.get(mudancas.closer_email)}` : 'Tirou o Closer');
    const historico = notas.length ? [...lead.historico, ...notas.map((texto) => ({ em: agoraIso(), por: ator.nome, texto }))].slice(-LIMITES_CRM.historico) : undefined;
    const novo = await repo.atualizarLead(id, { ...mudancas, ...(historico ? { historico } : {}) });
    return { lead: paraApi(novo, { completo: true, etiquetas: comoEtiquetas(await repo.listarEtiquetas(), (await repo.etiquetasPorLead())[id]) }) };
  }

  /** Arrasta o cartão: troca de coluna e/ou de posição (antes de `antesDe`; sem isso vai para o fim da coluna). */
  async function moverLead(ator, id, { etapa, antesDe = null }) {
    const lead = await leadOuErro(id);
    if (antesDe === id) antesDe = null;
    const todos = await repo.listarLeads();
    const coluna = todos.filter((x) => x.etapa === etapa && x.id !== id);
    let posicao = coluna.length;
    if (antesDe) {
      const i = coluna.findIndex((x) => x.id === antesDe);
      if (i === -1) throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Posição inválida.', { antesDe: 'O cartão de referência não está nessa coluna.' });
      posicao = i;
    }
    const anterior = coluna[posicao - 1]?.ordem;
    const seguinte = coluna[posicao]?.ordem;
    let ordem;
    if (anterior === undefined && seguinte === undefined) ordem = PASSO_ORDEM;
    else if (anterior === undefined) ordem = seguinte - PASSO_ORDEM;
    else if (seguinte === undefined) ordem = anterior + PASSO_ORDEM;
    else ordem = (anterior + seguinte) / 2;
    const apertado = anterior !== undefined && seguinte !== undefined && Math.abs(seguinte - anterior) < 1e-6;
    if (apertado) {
      // depois de muitas inserções no mesmo ponto os números ficam colados: renumera a coluna inteira
      const nova = [...coluna];
      nova.splice(posicao, 0, lead);
      await Promise.all(nova.map((x, i) => repo.atualizarLead(x.id, { ordem: (i + 1) * PASSO_ORDEM })));
    } else {
      await repo.atualizarLead(id, { ordem });
    }
    if (lead.etapa !== etapa) {
      await anotar(lead, ator, `Moveu de "${rotuloEtapa(lead.etapa)}" para "${rotuloEtapa(etapa)}"`);
      await repo.atualizarLead(id, { etapa });
      await acoes.registrar(ator, 'etapa-alterada', { leadId: id, nicho: lead.nicho ?? lead.categoria, regiao: lead.regiao, detalhes: { de: lead.etapa, para: etapa } });
    }
    return { lead: paraApi(await repo.obterLead(id)) };
  }

  // ───────── reunião agendada a partir do cartão ─────────
  /** Etapas que passam sozinhas para "Reunião agendada" quando se marca uma reunião (Vendido fica onde está). */
  const ETAPAS_QUE_AVANCAM = new Set(['primeiro-contato', 'lead-quente', 'recuperacao']);

  /**
   * Marca uma reunião (encaixe na agenda) para o cliente do CRM. O que a pessoa não preencher vem do cadastro do cliente
   * (nome, empresa = nome do negócio, WhatsApp ou fixo); tudo passa pelas MESMAS regras do encaixe (dia, horário, sem sobrepor outra reunião).
   * Depois anota no histórico e, se o cliente ainda estava no começo do funil, leva para "Reunião agendada".
   */
  async function agendarReuniao(ator, id, dados) {
    if (!agenda) throw new ErroHttp(503, 'INDISPONIVEL', 'A agenda não está disponível.');
    const lead = await leadOuErro(id);
    // E-mail da reunião: o que a pessoa digitou; sem isso, o do cadastro do cliente. O endereço "sem e-mail" do WhatsApp (reunião combinada
    // pelo robô) só vale quando o cadastro não tem um e-mail de verdade.
    const digitado = String(dados.email ?? '').trim();
    const email = digitado && !semEmailReal(digitado) ? digitado : lead.email || digitado;
    if (!email) throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { email: 'Informe o e-mail do cliente.' });
    const completo = validar(esquemaEncaixe, {
      nome: dados.nome || lead.nome,
      empresa: dados.empresa || lead.nome,
      email,
      whatsapp: dados.whatsapp || lead.whatsapp || lead.telefone || '',
      data: dados.data,
      hora: dados.hora,
      ...(dados.observacao ? { observacao: dados.observacao } : {}),
    });
    const r = await agenda.encaixar(completo);
    if (!lead.email && !semEmailReal(completo.email)) {
      try {
        await repo.atualizarLead(id, { email: completo.email }); // o cadastro aprende o e-mail digitado: da próxima vez já vem preenchido
      } catch (erro) {
        log.error('[crm] reunião marcada, mas não guardou o e-mail no cadastro:', erro.message);
      }
    }
    await acoes.registrar(ator, 'reuniao-marcada', { leadId: id, nicho: lead.nicho ?? lead.categoria, regiao: lead.regiao, detalhes: { agendamento: r.agendamento.id } });
    // A reunião já existe: falha ao anotar/mover nunca desfaz (e não vira erro para quem já marcou).
    let etapa = lead.etapa;
    try {
      await anotar(lead, ator, `Marcou reunião para ${r.quando}`);
      if (ETAPAS_QUE_AVANCAM.has(lead.etapa)) {
        etapa = 'reuniao-agendada';
        await moverLead(ator, id, { etapa });
      }
    } catch (erro) {
      log.error('[crm] reunião marcada, mas não anotou/moveu o cliente:', erro.message);
      etapa = lead.etapa;
    }
    return { ok: true, emailEnviado: r.emailEnviado, link: r.link, quando: r.quando, inicio: r.agendamento.inicio, etapa };
  }

  /** Quem já está no CRM, para a busca do SDR esconder essas empresas (uma leitura enxuta por busca). */
  async function indiceDeContatos() {
    return criarIndiceDeContatos(await repo.listarContatosLeads());
  }

  async function removerLead(ator, id) {
    exigirGestor(ator, 'apagar clientes do CRM');
    await leadOuErro(id);
    if (await repo.temContratoAssinado(id)) throw new ErroHttp(409, 'CONTRATO_ASSINADO', 'Este cliente tem um contrato assinado e não pode ser apagado, para o contrato (e as provas da assinatura) não se perderem.');
    await repo.removerLead(id);
    return { ok: true };
  }

  // ───────── etiquetas ─────────
  async function etiquetas() {
    return (await repo.listarEtiquetas()).map(etiquetaApi);
  }

  async function criarEtiqueta(ator, { nome, cor }) {
    if ((await repo.listarEtiquetas()).length >= LIMITES_ETIQUETAS.total) throw new ErroHttp(422, 'LIMITE_ETIQUETAS', `Limite de ${LIMITES_ETIQUETAS.total} etiquetas.`);
    const e = await repo.criarEtiqueta({ nome, cor });
    if (!e) throw new ErroHttp(409, 'ETIQUETA_REPETIDA', 'Já existe uma etiqueta com esse nome.', { nome: 'Já existe uma etiqueta com esse nome.' });
    return { etiqueta: etiquetaApi(e) };
  }

  async function editarEtiqueta(ator, id, campos) {
    exigirGestor(ator, 'renomear ou recolorir etiquetas');
    const e = await repo.atualizarEtiqueta(id, campos);
    if (!e) throw naoEncontrado('Etiqueta');
    if (e === 'repetida') throw new ErroHttp(409, 'ETIQUETA_REPETIDA', 'Já existe uma etiqueta com esse nome.', { nome: 'Já existe uma etiqueta com esse nome.' });
    return { etiqueta: etiquetaApi(e) };
  }

  async function removerEtiqueta(ator, id) {
    exigirGestor(ator, 'apagar etiquetas');
    if (!(await repo.removerEtiqueta(id))) throw naoEncontrado('Etiqueta');
    return { ok: true };
  }

  async function definirEtiquetas(ator, leadId, ids) {
    await leadOuErro(leadId);
    const gravados = await repo.definirEtiquetasDoLead(leadId, ids);
    if (!gravados) throw naoEncontrado('Cliente');
    return { etiquetas: comoEtiquetas(await repo.listarEtiquetas(), gravados) };
  }

  // ───────── comentários ─────────
  async function comentar(ator, leadId, texto) {
    await leadOuErro(leadId);
    if ((await repo.listarComentarios(leadId)).length >= LIMITES_CRM.comentariosPorLead) throw new ErroHttp(422, 'LIMITE_COMENTARIOS', 'Este cliente chegou ao limite de comentários.');
    const c = await repo.criarComentario({ leadId, autorEmail: ator.email, autorNome: ator.nome, texto });
    if (!c) throw naoEncontrado('Cliente');
    return { comentario: comentarioApi(c) };
  }

  async function removerComentario(ator, id) {
    const c = await repo.obterComentario(id);
    if (!c) throw naoEncontrado('Comentário');
    if (c.autor_email !== ator.email && !podeGerirEquipe(ator)) throw new ErroHttp(403, 'SEM_PERMISSAO', 'Só quem escreveu (ou quem tem acesso total) apaga o comentário.');
    await repo.removerComentario(id);
    return { ok: true };
  }

  // ───────── anexos ─────────
  async function anexar(ator, leadId, { nome, conteudo }) {
    const lead = await leadOuErro(leadId);
    const existentes = await repo.listarArquivos(leadId);
    if (existentes.length >= LIMITE_ARQUIVOS_POR_LEAD) throw new ErroHttp(422, 'LIMITE_ARQUIVOS', `Cada cliente aceita até ${LIMITE_ARQUIVOS_POR_LEAD} arquivos. Apague algum para anexar outro.`);
    const arquivo = inspecionarArquivo(nome, conteudo);
    if (existentes.reduce((s, a) => s + a.tamanho, 0) + arquivo.conteudo.length > LIMITE_TOTAL_POR_LEAD) throw new ErroHttp(422, 'LIMITE_ARQUIVOS', 'Os arquivos deste cliente passaram do limite de 40 MB no total.');
    const a = await repo.criarArquivo({ leadId, nome: arquivo.nome, tipo: arquivo.tipo, conteudo: arquivo.conteudo, enviadoPor: ator.email });
    if (!a) throw naoEncontrado('Cliente');
    await anotar(lead, ator, `Anexou o arquivo ${arquivo.nome}`);
    return { arquivo: arquivoApi(a) };
  }

  async function baixar(id) {
    const a = await repo.obterArquivo(id);
    if (!a) throw naoEncontrado('Arquivo');
    return { nome: a.nome, tipo: a.tipo, conteudo: a.conteudo };
  }

  async function removerArquivo(ator, id) {
    const a = await repo.obterArquivo(id);
    if (!a) throw naoEncontrado('Arquivo');
    if (a.enviado_por !== ator.email && !podeGerirEquipe(ator)) throw new ErroHttp(403, 'SEM_PERMISSAO', 'Só quem enviou (ou quem tem acesso total) apaga o arquivo.');
    await repo.removerArquivo(id);
    return { ok: true };
  }

  // ───────── checklists ─────────
  async function criarChecklist(ator, leadId, titulo) {
    await leadOuErro(leadId);
    if ((await repo.contarChecklists(leadId)) >= LIMITES_CRM.checklistsPorLead) throw new ErroHttp(422, 'LIMITE_CHECKLISTS', `Cada cliente aceita até ${LIMITES_CRM.checklistsPorLead} checklists.`);
    const c = await repo.criarChecklist({ leadId, titulo });
    if (!c) throw naoEncontrado('Cliente');
    return { checklist: checklistApi(c) };
  }

  async function renomearChecklist(ator, id, titulo) {
    const c = await repo.atualizarChecklist(id, { titulo });
    if (!c) throw naoEncontrado('Checklist');
    return { checklist: checklistApi(c) };
  }

  async function removerChecklist(ator, id) {
    if (!(await repo.removerChecklist(id))) throw naoEncontrado('Checklist');
    return { ok: true };
  }

  async function criarTarefa(ator, checklistId, texto) {
    if ((await repo.contarTarefas(checklistId)) >= LIMITES_CRM.tarefasPorChecklist) throw new ErroHttp(422, 'LIMITE_TAREFAS', `Cada checklist aceita até ${LIMITES_CRM.tarefasPorChecklist} tarefas.`);
    const t = await repo.criarTarefa({ checklistId, texto });
    if (!t) throw naoEncontrado('Checklist');
    return { checklist: checklistApi(await repo.obterChecklist(checklistId)) };
  }

  async function editarTarefa(ator, id, campos) {
    const atual = await repo.obterTarefa(id);
    if (!atual) throw naoEncontrado('Tarefa');
    const mudar = {};
    if (campos.texto !== undefined) mudar.texto = campos.texto;
    if (campos.feito !== undefined && campos.feito !== atual.feito) {
      mudar.feito = campos.feito;
      mudar.feito_por = campos.feito ? ator.nome : null;
      mudar.feito_em = campos.feito ? relogio() : null;
    }
    await repo.atualizarTarefa(id, mudar);
    if (mudar.feito) {
      const lead = await repo.obterLead(atual.lead_id);
      if (lead) await anotar(lead, ator, `Concluiu a tarefa "${atual.texto}"`);
    }
    return { checklist: checklistApi(await repo.obterChecklist(atual.checklist_id)) };
  }

  async function removerTarefa(ator, id) {
    const atual = await repo.obterTarefa(id);
    if (!atual) throw naoEncontrado('Tarefa');
    await repo.removerTarefa(id);
    return { checklist: checklistApi(await repo.obterChecklist(atual.checklist_id)) };
  }

  // ───────── vendas ─────────
  async function registrarVenda(ator, leadId, d) {
    const lead = await leadOuErro(leadId);
    const soma = d.parcelas.reduce((s, p) => s + p.valorCentavos, 0);
    if (soma !== d.valorCentavos) {
      const msg = `A soma das parcelas (${formatarReais(soma)}) precisa ser igual ao valor da venda (${formatarReais(d.valorCentavos)}).`;
      throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { parcelas: msg });
    }
    const hoje = hojeSP(relogio());
    const vendidoEm = d.vendidoEm ?? hoje;
    if (vendidoEm > hoje) throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { vendidoEm: 'A data da venda não pode ser no futuro.' });
    if ((await repo.contarVendas(leadId)) >= LIMITES_VENDA.maxVendasPorLead) throw new ErroHttp(422, 'LIMITE_VENDAS', `Cada cliente aceita até ${LIMITES_VENDA.maxVendasPorLead} vendas.`);
    const v = await repo.criarVenda({ leadId, descricao: d.descricao ?? null, valorCentavos: d.valorCentavos, forma: d.forma, vendidoEm, criadoPor: ator.nome, parcelas: d.parcelas });
    if (!v) throw naoEncontrado('Cliente');
    await anotar(lead, ator, `Registrou venda de ${formatarReais(d.valorCentavos)}${d.parcelas.length > 1 ? ` em ${d.parcelas.length}x` : ''}`);
    let movido = false;
    if (lead.etapa !== 'vendido') {
      await repo.atualizarLead(leadId, { etapa: 'vendido', ordem: await fimDaColuna('vendido', leadId) }); // vendeu = coluna "Vendido"
      await anotar(lead, ator, `Moveu de "${rotuloEtapa(lead.etapa)}" para "Vendido"`);
      movido = true;
    }
    await acoes.registrar(ator, 'venda-registrada', { leadId, nicho: lead.nicho ?? lead.categoria, regiao: lead.regiao, detalhes: { parcelas: d.parcelas.length } });
    return { venda: vendaApi(v), movidoParaVendido: movido };
  }

  async function removerVenda(ator, id) {
    exigirGestor(ator, 'apagar vendas');
    const v = await repo.obterVenda(id);
    if (!v) throw naoEncontrado('Venda');
    await repo.removerVenda(id);
    const lead = await repo.obterLead(v.lead_id);
    if (lead) await anotar(lead, ator, `Apagou a venda de ${formatarReais(v.valor_centavos)}`);
    return { ok: true };
  }

  async function marcarParcela(ator, id, { pago, data }) {
    const p = await repo.obterParcela(id);
    if (!p) throw naoEncontrado('Parcela');
    const hoje = hojeSP(relogio());
    const pagoEm = pago ? (data ?? hoje) : null;
    if (pagoEm && pagoEm > hoje) throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { data: 'A data do pagamento não pode ser no futuro.' });
    await repo.atualizarParcela(id, { pagoEm });
    const lead = await repo.obterLead(p.lead_id);
    if (lead) await anotar(lead, ator, pago ? `Marcou como paga a parcela ${p.numero} (${formatarReais(p.valor_centavos)})` : `Desfez o pagamento da parcela ${p.numero}`);
    return { venda: vendaApi(await repo.obterVenda(p.venda_id)) };
  }

  // ───────── retornos ─────────
  async function retornoOuErro(id) {
    const r = await repo.obterRetorno(id);
    if (!r) throw naoEncontrado('Retorno');
    return r;
  }

  /** Dia + horário no relógio de São Paulo → instante UTC. Precisa estar no futuro e dentro de um ano. */
  function instanteDoRetorno(data, hora) {
    const hoje = hojeSP(relogio());
    const quando = localParaUtc(data, hora);
    const erro = (msg) => new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { [data === hoje ? 'hora' : 'data']: msg });
    if (quando.getTime() <= relogio().getTime()) throw erro('Escolha um dia e horário que ainda não passou.');
    if (data > somarDias(hoje, LIMITES_RETORNO.diasAFrente)) throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { data: 'Escolha uma data nos próximos 12 meses.' });
    return quando.toISOString();
  }

  const nomesDaEquipe = async () => new Map((await equipe.pessoas()).map((p) => [p.email, p.nome]));

  async function marcarRetorno(ator, leadId, d) {
    const lead = await leadOuErro(leadId);
    await checarPessoas({ responsavel: d.responsavel });
    const quando = instanteDoRetorno(d.data, d.hora);
    if ((await repo.contarRetornosPendentes(leadId)) >= LIMITES_RETORNO.pendentesPorLead) throw new ErroHttp(422, 'LIMITE_RETORNOS', `Este cliente já tem ${LIMITES_RETORNO.pendentesPorLead} retornos pendentes. Conclua ou cancele algum.`);
    if ((await repo.contarRetornosPendentes()) >= LIMITES_RETORNO.pendentes) throw new ErroHttp(422, 'LIMITE_RETORNOS', `O CRM chegou ao limite de ${LIMITES_RETORNO.pendentes} retornos pendentes.`);
    const responsavel = d.responsavel ?? ator.email;
    const r = await repo.criarRetorno({ leadId, quando, nota: d.nota ?? '', responsavel, criadoPor: ator.email });
    if (!r) throw naoEncontrado('Cliente');
    const nomes = await nomesDaEquipe();
    const agora = agoraIso();
    await anotar(lead, ator, `Marcou retorno para ${rotuloQuando(quando, agora)}${responsavel !== ator.email ? ` (com ${nomeDaPessoa(nomes, responsavel)})` : ''}`);
    await acoes.registrar({ email: responsavel, nome: nomeDaPessoa(nomes, responsavel) }, 'retorno-marcado', { leadId, nicho: lead.nicho ?? lead.categoria, regiao: lead.regiao, detalhes: { automatico: ator.automatico === true } }); // o retorno é de quem vai ligar
    return { retorno: retornoApi(r, { agora, nomes }) };
  }

  async function editarRetorno(ator, id, d) {
    const atual = await retornoOuErro(id);
    if (atual.feito_em) throw new ErroHttp(409, 'RETORNO_CONCLUIDO', 'Este retorno já foi concluído. Reabra-o para mudar o horário.');
    await checarPessoas({ responsavel: d.responsavel });
    const mudar = {};
    if (d.data !== undefined) mudar.quando = instanteDoRetorno(d.data, d.hora);
    if (d.nota !== undefined) mudar.nota = d.nota;
    if (d.responsavel !== undefined) mudar.responsavel_email = d.responsavel;
    if ((mudar.quando && mudar.quando !== atual.quando) || (mudar.responsavel_email && mudar.responsavel_email !== atual.responsavel_email)) mudar.avisado_em = null; // novo horário ou nova pessoa: o aviso automático vale de novo
    if (mudar.quando && mudar.quando !== atual.quando) mudar.cliente_avisado_em = null; // e o aviso ao cliente também (o horário combinado mudou)
    const r = await repo.atualizarRetorno(id, mudar);
    if (!r) throw naoEncontrado('Retorno');
    const nomes = await nomesDaEquipe();
    const agora = agoraIso();
    const lead = await repo.obterLead(r.lead_id);
    if (lead && mudar.quando && mudar.quando !== atual.quando) await anotar(lead, ator, `Reagendou o retorno para ${rotuloQuando(mudar.quando, agora)}`);
    return { retorno: retornoApi(r, { agora, nomes }) };
  }

  /** Conclui o retorno ("já liguei") ou o reabre. Repetir a mesma ação não muda nada. */
  async function concluirRetorno(ator, id, { feito }) {
    const atual = await retornoOuErro(id);
    const nomes = await nomesDaEquipe();
    const agora = agoraIso();
    if (!!atual.feito_em === feito) return { retorno: retornoApi(atual, { agora, nomes }) };
    const r = await repo.atualizarRetorno(id, feito ? { feito_em: agora, feito_por: ator.email } : { feito_em: null, feito_por: null });
    if (!r) throw naoEncontrado('Retorno');
    const lead = await repo.obterLead(r.lead_id);
    if (lead) await anotar(lead, ator, feito ? `Concluiu o retorno de ${rotuloQuando(r.quando, agora)}` : `Reabriu o retorno de ${rotuloQuando(r.quando, agora)}`);
    return { retorno: retornoApi(r, { agora, nomes }) };
  }

  async function removerRetorno(ator, id) {
    const atual = await retornoOuErro(id);
    await repo.removerRetorno(id);
    const lead = await repo.obterLead(atual.lead_id);
    if (lead) await anotar(lead, ator, `Cancelou o retorno de ${rotuloQuando(atual.quando, agoraIso())}`);
    return { ok: true };
  }

  /** Lista para a aba "Retornos": pendentes (do mais próximo ao mais distante) ou os últimos concluídos. */
  async function retornos(ator, { situacao = 'pendentes' } = {}) {
    const feito = situacao === 'feitos';
    const [lista, leads, nomes] = await Promise.all([repo.listarRetornos({ feito, limite: feito ? LIMITES_RETORNO.feitosMostrados : LIMITES_RETORNO.pendentes }), repo.listarLeads(), nomesDaEquipe()]);
    const porId = new Map(leads.map((l) => [l.id, l]));
    const agora = agoraIso();
    const tentativas = await tentativasDosRetornos(lista);
    return { agora, retornos: lista.filter((r) => porId.has(r.lead_id)).map((r) => retornoApi(r, { agora, nomes, lead: porId.get(r.lead_id), tentativa: tentativas.get(r.id) ?? null })) };
  }

  /**
   * Retornos DESTA pessoa que já pedem ligação (faltam até 5 min ou já passou do horário). O painel consulta a cada minuto para
   * mostrar o aviso na tela, em qualquer aba. Só os dela: o que é de outra pessoa não aparece.
   */
  async function retornosDevidos(ator) {
    const agora = agoraIso();
    const ate = new Date(relogio().getTime() + AVISO_RETORNO.antesMin * 60_000);
    const [lista, nomes] = await Promise.all([repo.listarRetornos({ feito: false, responsavel: ator.email, ate, limite: 20 }), nomesDaEquipe()]);
    const leads = new Map((await Promise.all([...new Set(lista.map((r) => r.lead_id))].map((id) => repo.obterLead(id)))).filter(Boolean).map((l) => [l.id, l]));
    const tentativas = await tentativasDosRetornos(lista);
    return { agora, retornos: lista.filter((r) => leads.has(r.lead_id)).map((r) => retornoApi(r, { agora, nomes, lead: leads.get(r.lead_id), tentativa: tentativas.get(r.id) ?? null })) };
  }

  /** Números acumulados para a visão geral (hoje e, depois, os relatórios com os sócios). */
  async function resumo() {
    const [leads, vendas] = await Promise.all([repo.listarLeads(), repo.listarVendasComParcelas()]);
    const porEtapa = {};
    for (const l of leads) porEtapa[l.etapa] = (porEtapa[l.etapa] ?? 0) + 1;
    return { leads: { total: leads.length, porEtapa }, vendas: resumirVendas(vendas, hojeSP(relogio())) };
  }

  return {
    painel, detalhe, moverLead, agendarReuniao, indiceDeContatos,
    criarLead: apagaCacheZap(criarLead), editarLead: apagaCacheZap(editarLead), removerLead: apagaCacheZap(removerLead),
    etiquetas, criarEtiqueta, editarEtiqueta: apagaCacheZap(editarEtiqueta), removerEtiqueta: apagaCacheZap(removerEtiqueta), definirEtiquetas: apagaCacheZap(definirEtiquetas),
    etiquetasPorWhatsapp, leadPorTelefone, contatoDoLead, anotarPara,
    comentar, removerComentario, anexar, baixar, removerArquivo,
    criarChecklist, renomearChecklist, removerChecklist, criarTarefa, editarTarefa, removerTarefa,
    registrarVenda, removerVenda, marcarParcela, resumo,
    retornos, retornosDevidos, marcarRetorno, editarRetorno, concluirRetorno, removerRetorno,
  };
}
