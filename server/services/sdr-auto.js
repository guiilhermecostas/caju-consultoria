// Modo SDR da SDR IA. Ligado, o servidor trabalha sozinho (e desligado, não faz NADA):
//   1. busca empresas na região/nicho escolhidos (a mesma busca inteligente da aba "Novos clientes") e guarda numa fila;
//   2. a cada 10 minutos pega UMA empresa da fila que tenha Instagram, WhatsApp e esteja ABERTA neste instante;
//   3. cria um site pré-pronto a partir do Instagram dela (gerador de sites do parceiro), publica e encurta o link (link próprio /l/<código>);
//   4. salva a empresa no CRM e abre a conversa por WhatsApp (primeira mensagem fixa, dizendo que é assistente virtual, com o link curto);
//   5. daí em diante é a conversa da prospecção (server/services/prospeccao.js): responde, lembra, e o objetivo final é MARCAR A VIDEOCHAMADA.
//
// Decisões de segurança e custo:
//  · só dono e acesso total ligam, desligam e escolhem a busca (a tela é aberta a todos só para ver);
//  · começa DESLIGADO; só liga se o gerador de sites, a chave do Claude e a prospecção estiverem configurados;
//  · Instagram, WhatsApp e "aberta agora" são obrigatórios e decididos AQUI (o navegador não os desliga);
//  · teto de empresas por dia (SDRAUTO_POR_DIA) e de buscas por dia (SDRAUTO_BUSCAS_POR_DIA); só envia entre 08:00 e 20:00 (SP) e com o WhatsApp conectado;
//  · quem já é cliente do CRM, pediu para parar, tem reunião, está em follow-up ou foi procurado há pouco NUNCA é chamado;
//  · uma preparação por vez; reiniciar o servidor no meio não duplica nada (estado no banco, reserva atômica de cada empresa);
//  · falha do gerador de sites, da busca ou do WhatsApp nunca derruba o servidor: vira aviso na tela e nova tentativa.
import { podeGerirEquipe } from '../../shared/acesso.js';
import { formatarTelefone } from '../../shared/ligacao.js';
import { PROSPECCAO } from '../../shared/opcoes.js';
import { INTERVALO_MIN, LIMITES_SDRAUTO, MOTIVOS_DESCARTE, REGRAS_FIXAS, ROTULO_SITUACAO } from '../../shared/sdr-auto.js';
import { chaveZap } from '../../shared/zap.js';
import { ErroHttp } from '../lib/erros.js';
import { ErroSites, erroSitesParaHttp, nomeDoLink } from '../lib/parceiro-sites.js';
import { baixarHtml as baixarHtmlSeguro } from '../lib/rede-segura.js';
import { abertaAgora, bioParaSite, empresaParaFila, filtrosCompletos, fontesDaConfig, leadDaEmpresa, montarAbertura, motivosDeDescarte, numeroDaEmpresa, podeEntrarNaFila, resumoDosMotivos, usuarioDaEmpresa } from '../lib/sdr-auto.js';
import { hojeSP, horaSP, localParaUtc } from '../lib/tempo.js';
import { esquemaLeadNovo, validar } from '../lib/validacao.js';
import { acoesVazio } from './acoes.js';

const TIQUE_MS = 30_000;
const CANDIDATAS_POR_RODADA = 40; // quantas empresas da fila são conferidas por preparo
const CHECAGENS_DO_SITE = 3; // o site recém-publicado pode demorar a responder
const ESPERA_ENTRE_CHECAGENS_MS = 8_000;
const MIN = 60_000;
const PREPARO_PRESO_MS = 25 * MIN; // empresa "criando" há mais que isto: o servidor reiniciou no meio, volta para a fila

export function criarServicoSdrAuto({ repo, sdr, crm, prospeccao, links, sites, whatsapp, equipe, acoes = acoesVazio, config, relogio = () => new Date(), log = console, baixarHtml = baixarHtmlSeguro, esperar = (ms) => new Promise((ok) => setTimeout(ok, ms)), sortear = Math.random, aleatorio = () => Math.random().toString(36).slice(2, 8) }) {
  const cfg = config.sdrAuto;
  const agora = () => relogio().getTime();
  const status = { fase: 'parado', aviso: null, avisoEm: null }; // o que a tela mostra ("o que está fazendo agora" e o último problema)
  const buscas = { dia: '', n: 0 };
  let rodando = false;
  let timer = null;

  const fase = (texto) => {
    status.fase = texto;
  };
  const avisar = (texto) => {
    status.aviso = texto;
    status.avisoEm = relogio().toISOString();
  };
  const limparAviso = () => {
    status.aviso = null;
    status.avisoEm = null;
  };
  const inicioDoDia = () => localParaUtc(hojeSP(relogio()), '00:00');
  const dentroDoHorario = () => horaSP(relogio()) >= PROSPECCAO.envioInicioH && horaSP(relogio()) < PROSPECCAO.envioFimH;
  const buscasHoje = () => {
    const dia = hojeSP(relogio());
    if (buscas.dia !== dia) Object.assign(buscas, { dia, n: 0 });
    return buscas.n;
  };

  const mapsAtivo = () => !!sdr.estado()?.maps?.configurado;
  /** As fontes escolhidas que o servidor tem de verdade agora (se o Apify saiu do ar/da configuração, segue só com o Claude). */
  const fontesAtivasDoModo = (filtros) => {
    const f = fontesDaConfig(filtros).filter((x) => x === 'ia' || mapsAtivo());
    return f.length ? f : ['ia'];
  };

  /** O que falta para o modo poder ligar (lista vazia = disponível). */
  function pendencias() {
    const p = [];
    if (config.prospeccao.alvo !== 'reuniao') p.push('O modo SDR marca videochamadas: precisa de PROSPECCAO_ALVO=reuniao no servidor.');
    if (config.prospeccao.ativo === false) p.push('A prospecção automática está desligada no servidor (PROSPECCAO_AUTO=0).');
    if (!sites.configurado) p.push('Falta a chave do gerador de sites do parceiro (PAINEL_SITES_API_KEY) no servidor.');
    if (!sdr.estado().ia.configurado) p.push('Falta a chave do Claude (ANTHROPIC_API_KEY) no servidor.');
    return p;
  }

  const exigirGestor = (ator) => {
    if (!podeGerirEquipe(ator)) throw new ErroHttp(403, 'SEM_PERMISSAO', 'Só quem tem acesso total pode ligar o modo SDR ou mudar a busca.');
  };

  // ───────── tela ─────────
  function situacaoDe(item, p) {
    if (item.estado !== 'enviada') return { chave: item.estado, motivo: item.motivo ? (MOTIVOS_DESCARTE[item.motivo] ?? null) : null };
    if (!p) return { chave: 'enviada', motivo: null };
    if (p.estado === 'agendado' || ['agendado', 'reuniao-marcada'].includes(p.motivo_fim)) return { chave: 'reuniao', motivo: null };
    if (p.estado === 'conversando') return { chave: 'conversando', motivo: null };
    if (p.estado === 'encerrado') {
      const motivos = { 'pediu-parar': 'Pediu para parar', recusou: 'Recusou', 'sem-resposta': 'Não respondeu', expirou: 'Não respondeu', 'sem-whatsapp': 'O número não tem WhatsApp', 'equipe-assumiu': 'A equipe assumiu', 'passou-para-equipe': 'Passou para a equipe', 'falha-envio': 'A mensagem não saiu' };
      return { chave: 'encerrada', motivo: motivos[p.motivo_fim] ?? null };
    }
    return { chave: p.estado === 'aguardando' ? 'enviada' : 'conversando', motivo: null };
  }

  async function estado(ator) {
    const [config0, espera, prontos, enviadas, recentes] = await Promise.all([
      repo.obterSdrAuto(),
      repo.listarFilaSdrAuto({ estados: ['espera'], limite: 500 }),
      repo.listarFilaSdrAuto({ estados: ['site-pronto', 'criando'], limite: 500 }),
      repo.contarFilaSdrAutoDesde(inicioDoDia(), 'enviada'),
      repo.listarRecentesSdrAuto({ limite: LIMITES_SDRAUTO.recentes }),
    ]);
    const codigos = recentes.map((i) => i.link_codigo).filter(Boolean);
    const [linksDos, conversas] = await Promise.all([repo.linksCurtos(codigos), Promise.all(recentes.map((i) => (i.prospeccao_id ? repo.obterProspeccao(i.prospeccao_id) : null)))]);
    const porCodigo = new Map(linksDos.map((l) => [l.codigo, l]));
    const faltas = pendencias();
    const zapOk = whatsapp.estado().estado === 'conectado';
    return {
      disponivel: faltas.length === 0,
      pendencias: faltas,
      podeGerir: podeGerirEquipe(ator),
      ligado: config0.ligado,
      segmento: config0.segmento,
      local: config0.regiao,
      filtros: { ...(config0.filtros ?? {}), fontes: fontesDaConfig(config0.filtros) },
      fontesDisponiveis: { ia: !!sdr.estado().ia.configurado, maps: mapsAtivo() },
      regrasFixas: REGRAS_FIXAS,
      intervaloMin: INTERVALO_MIN,
      whatsappConectado: zapOk,
      fase: config0.ligado ? status.fase : 'parado',
      aviso: status.aviso ? { texto: status.aviso, em: status.avisoEm } : null,
      proximoEm: config0.ligado ? config0.proximo_em : null,
      hoje: { enviadas, limite: cfg.porDia, buscas: buscasHoje(), limiteBuscas: cfg.buscasPorDia },
      fila: { espera: espera.length, prontos: prontos.length },
      recentes: recentes.map((item, i) => {
        const l = item.link_codigo ? porCodigo.get(item.link_codigo) : null;
        const sit = situacaoDe(item, conversas[i]);
        return { id: item.id, nome: item.nome, instagram: item.empresa?.instagram?.usuario ?? null, situacao: sit.chave, rotulo: ROTULO_SITUACAO[sit.chave] ?? '', motivo: sit.motivo, em: item.atualizado_em, link: l ? links.enderecoDe(l.codigo) : null, cliques: l?.cliques ?? 0 };
      }),
    };
  }

  // ───────── ligar / desligar / escolher a busca ─────────
  /** `dados` já validado pela rota: { ligado, segmento, local, filtros }. Só quem tem acesso total. */
  async function configurar(ator, { ligado, segmento, local, filtros }) {
    exigirGestor(ator);
    const atual = await repo.obterSdrAuto();
    const fontes = fontesDaConfig(filtros);
    if (fontes.includes('maps') && !mapsAtivo()) throw new ErroHttp(422, 'MODO_SDR_INDISPONIVEL', 'A busca no Google Maps não está ativa no servidor (falta o APIFY_API_TOKEN). Escolha só o Claude ou configure o Apify.');
    const novoFiltros = { fontes, site: filtros?.site ?? 'qualquer', seguidores: filtros?.seguidores ?? { min: null, max: null, semNumero: true }, avaliacoes: filtros?.avaliacoes ?? { min: null, max: null, semNumero: true } };
    if (ligado) {
      const faltas = pendencias();
      if (faltas.length) throw new ErroHttp(422, 'MODO_SDR_INDISPONIVEL', faltas[0]);
      if (!segmento || !local) throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Escolha o nicho e a região antes de ligar o modo SDR.', { segmento: segmento ? undefined : 'Diga o nicho.', local: local ? undefined : 'Diga a região.' });
    }
    const mudouBusca = atual.segmento !== segmento || atual.regiao !== local || JSON.stringify({ fontes: fontesDaConfig(atual.filtros), ...(atual.filtros ?? {}) }) !== JSON.stringify(novoFiltros);
    const campos = { ligado: !!ligado, segmento, regiao: local, filtros: novoFiltros };
    if (ligado && !atual.ligado) Object.assign(campos, { responsavel_email: ator.email, proximo_em: relogio().toISOString() }); // começa já (a cadência de 10 min vale entre uma e outra)
    await repo.salvarSdrAuto(campos);
    if (mudouBusca) await descartarFila('busca-mudou'); // o que estava esperando era da busca antiga
    if (ligado) limparAviso();
    else fase('parado');
    log.info?.(`[sdr-auto] modo SDR ${ligado ? 'ligado' : 'desligado'} por ${ator.email}`);
    return estado(ator);
  }

  /** Empresas que ainda não saíram da fila (sem site criado) ficam fora quando a busca muda. As que já têm site pronto continuam: o trabalho já foi feito. */
  async function descartarFila(motivo) {
    for (const item of await repo.listarFilaSdrAuto({ estados: ['espera'], limite: 500 })) await repo.atualizarItemSdrAuto(item.id, { estado: 'descartada', motivo });
  }

  const descartar = (item, motivo) => repo.atualizarItemSdrAuto(item.id, { estado: 'descartada', motivo });

  // ───────── busca ─────────
  /** Procura empresas novas e põe na fila só as que servem (Instagram + WhatsApp + horário conhecido + filtros extras). Devolve quantas entraram. */
  async function buscarMais(c) {
    if (buscasHoje() >= cfg.buscasPorDia) {
      fase('esperando amanhã (teto de buscas do dia)');
      avisar(`O modo SDR usou as ${cfg.buscasPorDia} buscas de hoje. Continua amanhã (SDRAUTO_BUSCAS_POR_DIA muda o teto).`);
      return 0;
    }
    fase('procurando empresas');
    buscas.n += 1;
    const [noCrm, excluir] = await Promise.all([crm.indiceDeContatos(), repo.nomesRecentesSdrAuto({ limite: 60 })]);
    const fontes = fontesAtivasDoModo(c.filtros);
    const pedido = { segmento: c.segmento, local: c.regiao, filtros: filtrosCompletos(c.filtros), excluir, rodada: ((buscas.n - 1) % 3) + 1, verificarSites: true, fontes };
    let r;
    try {
      r = await sdr.buscar(pedido, { conhecida: (e) => noCrm.tem(e) });
    } catch (erro) {
      const e = erro instanceof ErroHttp ? erro : new ErroHttp(502, 'ERRO', 'Falha na busca.');
      if (e.codigo === 'SDR_LIMITE_DIARIO' || e.codigo === 'MAPS_LIMITE_DIARIO') avisar(`A busca ${e.codigo === 'MAPS_LIMITE_DIARIO' ? 'no Google Maps' : 'inteligente'} chegou ao teto diário. O modo SDR volta amanhã.`);
      else avisar(`A busca de empresas falhou (${e.message}). Tento de novo em alguns minutos.`);
      log.error(`[sdr-auto] busca falhou: ${e.codigo}`);
      await repo.salvarSdrAuto({ proximo_em: new Date(agora() + (e.codigo === 'SDR_LIMITE_DIARIO' || e.codigo === 'MAPS_LIMITE_DIARIO' ? 60 : 5) * MIN).toISOString() });
      return 0;
    }
    acoes.registrar({ email: c.responsavel_email, nome: c.responsavel_email }, 'busca', { nicho: c.segmento, regiao: c.regiao, detalhes: { automatico: true, encontradas: r.empresas.length } });
    for (const f of r.falhas ?? []) log.error?.(`[sdr-auto] a fonte ${f.fonte} falhou nesta busca (${f.codigo}); segui com a outra`);
    const candidatas = r.empresas.filter((e) => podeEntrarNaFila(e, c.filtros));
    const chaves = candidatas.map((e) => chaveZap(numeroDaEmpresa(e)));
    const ja = new Set(await repo.chavesJaNaFilaSdrAuto(chaves));
    const folga = LIMITES_SDRAUTO.fila - (await repo.listarFilaSdrAuto({ estados: ['espera'], limite: 500 })).length;
    let entraram = 0;
    for (const e of candidatas) {
      const chave = chaveZap(numeroDaEmpresa(e));
      if (ja.has(chave) || entraram >= folga) continue;
      ja.add(chave);
      const item = await repo.criarItemSdrAuto({ chave, nome: e.nome, empresa: empresaParaFila(e), nicho: c.segmento, regiao: c.regiao });
      if (item) entraram += 1;
    }
    const motivos = resumoDosMotivos(motivosDeDescarte(r.empresas, c.filtros));
    log.info?.(`[sdr-auto] busca: ${r.empresas.length} empresas, ${candidatas.length} servem, ${entraram} entraram na fila${motivos ? ` (barradas: ${motivos})` : ''}`);
    if (!entraram) avisar(`A busca não trouxe empresa que sirva${motivos ? ` (${motivos})` : ''}. Para servir, a empresa precisa ter Instagram, WhatsApp brasileiro e horário de funcionamento achado. Se o nicho tem pouca informação pública ou se o filtro "site próprio" está restrito, vale mudar.${fontes.length === 1 && fontes[0] === 'maps' ? ' O Google Maps sozinho quase nunca traz o Instagram: ligue também o Claude.' : ''} Tento de novo com outros bairros.`);
    return entraram;
  }

  // ───────── escolher quem chamar agora ─────────
  /** A primeira da fila que pode ser chamada neste instante: aberta, e sem nenhum motivo para não procurar. Quem não serve por motivo definitivo sai da fila. */
  async function escolher(noCrm) {
    const itens = [...(await repo.listarFilaSdrAuto({ estados: ['site-pronto'], limite: CANDIDATAS_POR_RODADA })), ...(await repo.listarFilaSdrAuto({ estados: ['espera'], limite: CANDIDATAS_POR_RODADA }))].slice(0, CANDIDATAS_POR_RODADA);
    const limite = agora() - LIMITES_SDRAUTO.validadeFilaH * 3_600_000;
    for (const item of itens) {
      if (item.estado === 'espera' && new Date(item.criado_em).getTime() < limite) {
        await descartar(item, 'expirou');
        continue;
      }
      if (noCrm.tem(item.empresa)) {
        await descartar(item, 'no-crm');
        continue;
      }
      const motivo = await prospeccao.motivoParaNaoChamar(item.chave);
      if (motivo === 'desligado') return null;
      if (motivo) {
        await descartar(item, motivo);
        continue;
      }
      if (abertaAgora(item.empresa, relogio()) !== true) continue; // fechada neste instante: fica na fila para depois
      return item;
    }
    return null;
  }

  // ───────── o preparo de UMA empresa ─────────
  async function criarSite(item) {
    const e = item.empresa;
    fase(`criando o site de ${e.nome}`);
    const usuario = usuarioDaEmpresa(e);
    const job = await sites.criarPorLink({ usuario, whatsapp: formatarTelefone(numeroDaEmpresa(e)), bio: bioParaSite(e) });
    const slug = await sites.aguardarSite(job);
    fase(`publicando o site de ${e.nome}`);
    const url = await sites.publicar(slug, nomeDoLink(e.nome, aleatorio()));
    return repo.atualizarItemSdrAuto(item.id, { estado: 'site-pronto', site_slug: slug, site_url: url });
  }

  /** O site recém-publicado responde? (confere por fora, com a defesa SSRF: nunca mandamos link morto ao cliente). */
  async function siteNoAr(url) {
    for (let i = 0; i < CHECAGENS_DO_SITE; i += 1) {
      try {
        const r = await baixarHtml(url, { timeoutMs: 8_000, permitirLoopback: config.sdr.permitirLoopback });
        if (r.status >= 200 && r.status < 400) return true;
      } catch {
        /* ainda subindo */
      }
      if (i < CHECAGENS_DO_SITE - 1) await esperar(ESPERA_ENTRE_CHECAGENS_MS);
    }
    return false;
  }

  /**
   * Faz o preparo completo de `item0` e abre a conversa. Qualquer falha devolve a empresa à fila (ou a descarta depois de 2 tentativas):
   * nunca lança e nunca deixa a empresa "presa" no meio.
   */
  async function prepararEEnviar(c, item0, noCrm) {
    let item = await repo.reservarItemSdrAuto(item0.id, ['espera', 'site-pronto'], 'criando'); // atômico: dois ciclos nunca pegam a mesma empresa
    if (!item) return false;
    const voltar = async (estado, campos = {}) => repo.atualizarItemSdrAuto(item.id, { estado, ...campos });
    try {
      if (!item.site_url) {
        try {
          item = await criarSite(item);
        } catch (erro) {
          const tentativas = item.tentativas + 1;
          log.error(`[sdr-auto] site não foi criado (${erro.tipo ?? 'erro'}): ${erro.message}`);
          avisar(erro instanceof ErroSites && ['autenticacao', 'config'].includes(erro.tipo) ? erroSitesParaHttp(erro).message : `Não consegui criar o site de ${item.nome}. ${tentativas >= LIMITES_SDRAUTO.tentativasSite ? 'Desisti dessa empresa e sigo para outra.' : 'Tento de novo.'}`);
          if (tentativas >= LIMITES_SDRAUTO.tentativasSite) await voltar('descartada', { motivo: 'falha-site', tentativas });
          else await voltar('espera', { tentativas });
          return false;
        }
      }
      fase(`conferindo o site de ${item.nome}`);
      if (!(await siteNoAr(item.site_url))) {
        const tentativas = item.tentativas + 1;
        avisar(`O site de ${item.nome} ainda não abriu. ${tentativas >= LIMITES_SDRAUTO.tentativasPreparo ? 'Desisti dessa empresa e sigo para outra.' : 'Tento de novo no próximo ciclo.'}`);
        if (tentativas >= LIMITES_SDRAUTO.tentativasPreparo) await voltar('descartada', { motivo: 'falha-site', tentativas });
        else await voltar('site-pronto', { tentativas });
        return false;
      }
      if (!item.link_codigo) item = await repo.atualizarItemSdrAuto(item.id, { link_codigo: (await links.criar(item.site_url)).codigo });

      // Passou tempo desde a escolha (o site demora minutos): confere de novo tudo o que pode ter mudado antes de escrever para a pessoa.
      const atual = await repo.obterSdrAuto();
      if (!atual.ligado) {
        await voltar('site-pronto'); // desligaram o modo no meio do preparo: o site fica pronto para quando ligar de novo
        return false;
      }
      if (abertaAgora(item.empresa, relogio()) !== true) {
        await repo.salvarSdrAuto({ proximo_em: new Date(agora() + MIN).toISOString() });
        await voltar('site-pronto');
        return false;
      }
      const motivo = noCrm.tem(item.empresa) ? 'no-crm' : await prospeccao.motivoParaNaoChamar(item.chave);
      if (motivo === 'desligado') {
        await voltar('site-pronto');
        return false;
      }
      if (motivo) {
        await descartar(item, motivo);
        return false;
      }

      fase(`salvando ${item.nome} no CRM`);
      const dadosLead = validar(esquemaLeadNovo, { ...leadDaEmpresa(item.empresa, { segmento: c.segmento, local: c.regiao }), origem: 'sdr', sdr: c.responsavel_email });
      const { lead, jaExistia } = await crm.criarLead({ email: c.responsavel_email, nome: 'Modo SDR (automático)', automatico: true }, dadosLead);
      if (jaExistia) {
        await descartar(item, 'no-crm');
        return false;
      }

      const dono = (await equipe.pessoas()).find((p) => p.email === c.responsavel_email);
      const texto = montarAbertura({ nome: item.nome, link: links.enderecoDe(item.link_codigo), agora: relogio(), sortear });
      const r = await prospeccao.iniciarDoSdr({ numero: numeroDaEmpresa(item.empresa), leadId: lead.id, nome: item.nome, responsavel: c.responsavel_email, responsavelNome: dono?.nome ?? '', texto, horarios: item.empresa.horarios, nicho: c.segmento, regiao: c.regiao });
      if (!r.ok) {
        if (r.motivo === 'desligado') await voltar('site-pronto');
        else await descartar(item, r.motivo);
        return false;
      }
      await voltar('enviada', { prospeccao_id: r.prospeccao.id });
      limparAviso();
      log.info?.(`[sdr-auto] ${item.nome}: site pronto e conversa aberta`);
      return true;
    } catch (erro) {
      log.error('[sdr-auto] preparo falhou:', erro.message);
      const tentativas = item.tentativas + 1;
      avisar(`Algo falhou ao preparar ${item.nome}. ${tentativas >= LIMITES_SDRAUTO.tentativasPreparo ? 'Desisti dessa empresa e sigo para outra.' : 'Tento de novo no próximo ciclo.'}`);
      await (tentativas >= LIMITES_SDRAUTO.tentativasPreparo ? voltar('descartada', { motivo: 'falha-site', tentativas }) : voltar(item.site_url ? 'site-pronto' : 'espera', { tentativas })).catch(() => {});
      return false;
    }
  }

  // ───────── o ciclo ─────────
  /** Um passo do modo SDR. Devolve true se abriu uma conversa. Nunca lança. */
  async function tique() {
    if (rodando) return false;
    rodando = true;
    try {
      const c = await repo.obterSdrAuto();
      if (!c.ligado) return false;
      await recuperarPresos();
      if (c.proximo_em && agora() < new Date(c.proximo_em).getTime()) {
        fase('esperando o próximo horário (uma empresa a cada 10 minutos)');
        return false;
      }
      if (!dentroDoHorario()) {
        fase(`fora do horário de envio (${PROSPECCAO.envioInicioH}h às ${PROSPECCAO.envioFimH}h)`);
        return false;
      }
      if (whatsapp.estado().estado !== 'conectado') {
        fase('esperando o WhatsApp conectar');
        avisar('O WhatsApp não está conectado: o modo SDR espera. Conecte na aba Suporte.');
        return false;
      }
      if ((await repo.contarFilaSdrAutoDesde(inicioDoDia(), 'enviada')) >= cfg.porDia) {
        fase('esperando amanhã (teto de empresas do dia)');
        avisar(`Chegou ao teto de ${cfg.porDia} empresas por dia (SDRAUTO_POR_DIA). Continua amanhã.`);
        return false;
      }

      const noCrm = await crm.indiceDeContatos();
      let alvo = await escolher(noCrm);
      let buscou = false;
      if (!alvo && (await repo.listarFilaSdrAuto({ estados: ['espera', 'site-pronto'], limite: 1 })).length === 0) {
        buscou = true; // a fila está vazia: é a única hora em que se gasta uma busca
        if ((await buscarMais(c)) > 0) alvo = await escolher(noCrm);
      }
      if (!alvo) {
        const sobrou = (await repo.listarFilaSdrAuto({ estados: ['espera', 'site-pronto'], limite: 1 })).length > 0;
        fase(sobrou ? 'esperando alguma empresa da fila abrir' : 'sem empresas novas por enquanto');
        if (buscou) {
          const depois = await repo.obterSdrAuto(); // a busca pode já ter marcado uma espera maior (ex.: teto do dia): essa vale
          if (!depois.proximo_em || new Date(depois.proximo_em).getTime() <= agora()) await repo.salvarSdrAuto({ proximo_em: new Date(agora() + INTERVALO_MIN * MIN).toISOString() }); // busca que não rendeu: não repete a cada 30 s
        }
        return false;
      }
      await repo.salvarSdrAuto({ proximo_em: new Date(agora() + INTERVALO_MIN * MIN).toISOString() }); // a cadência de 10 min conta a partir do começo do preparo
      const ok = await prepararEEnviar(c, alvo, noCrm);
      fase(ok ? 'esperando o próximo horário (uma empresa a cada 10 minutos)' : 'esperando o próximo ciclo');
      return ok;
    } catch (erro) {
      log.error('[sdr-auto] falha no ciclo:', erro.message);
      avisar('O modo SDR teve um problema inesperado e tenta de novo no próximo ciclo.');
      return false;
    } finally {
      rodando = false;
    }
  }

  /** Empresa "criando" há muito tempo = o servidor reiniciou no meio do preparo: volta para a fila (com o site, se já existe). */
  async function recuperarPresos() {
    for (const item of await repo.listarFilaSdrAuto({ estados: ['criando'], limite: 20 })) {
      if (agora() - new Date(item.atualizado_em).getTime() > PREPARO_PRESO_MS) await repo.atualizarItemSdrAuto(item.id, { estado: item.site_url ? 'site-pronto' : 'espera' });
    }
  }

  return {
    estado,
    configurar,
    tique,
    iniciar(intervaloMs = TIQUE_MS) {
      if (timer) return;
      timer = setInterval(() => tique(), intervaloMs);
      timer.unref?.();
    },
    parar() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
