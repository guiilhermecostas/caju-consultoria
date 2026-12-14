// Prospecção automática por WhatsApp (SDR): quando uma ligação feita pelo painel NÃO é atendida (sem resposta, ocupado ou recusada),
// o cliente recebe "Opa, tentei te ligar mas não tive sucesso, posso te ligar em outro momento?" e a conversa é conduzida até ele dizer
// o melhor dia e horário. O ALVO (config.prospeccao.alvo) decide o que isso vira:
//  · 'reuniao' (padrão): uma VIDEOCHAMADA rápida (até 20 minutos) na sala própria, com o link enviado pelo WhatsApp. Quem a atende depois é o fluxo
//    de remarcação (lembretes de 3 h, 1 h e 20 min; "não vou conseguir" remarca);
//  · 'retorno': um retorno do CRM para quem ligou (com aviso 5 min antes, como os outros retornos).
//
// Quem decide o quê:
//  · A IA (Claude) só LÊ a resposta e ESCREVE o trecho persuasivo. Quem marca o horário, confere a agenda e decide parar é este código.
//  · Sem IA (sem chave, teto do dia, fora do ar, resposta fora do formato) a conversa segue com frases prontas e as regras fixas.
//  · "Para", "não me mande mais", ameaça de denúncia etc. são obedecidos por REGRA FIXA, mesmo que a IA não perceba: o número fica
//    bloqueado para sempre. Quem recusa é abordado UMA vez de novo (como pedido pela equipe); a segunda recusa encerra por 30 dias.
//  · Quando perguntam se é robô, a resposta é honesta (o texto nunca diz que é uma pessoa) e a conversa segue.
//
// Garantias de funcionamento (o estado vive no banco: sobrevive a deploy):
//  · uma ligação perdida gera no máximo UMA conversa (índice único) e um número tem no máximo UMA conversa ativa;
//  · aberturas só entre 08:00 e 20:00, espaçadas, com teto diário; nunca para quem tem reunião marcada nem para quem pediu para parar;
//  · cada resposta espera de 3 a 5 s ("digitando…"), mensagens seguidas viram UMA resposta, mensagem repetida nunca é tratada duas vezes;
//  · se alguém da equipe escreveu na conversa, o automático para; "Assumir" no Suporte faz o mesmo;
//  · lembretes: até 3, 30 min depois de o cliente VER a mensagem (ou 3 h depois, se não dá para saber), nunca fora do horário e
//    nunca depois de 48 h; cada mensagem do cliente zera a contagem.
import { emailDoWhatsapp } from '../../shared/crm.js';
import { PROSPECCAO } from '../../shared/opcoes.js';
import { formatarTelefone } from '../../shared/ligacao.js';
import { chaveZap } from '../../shared/zap.js';
import { criarCaixaDeEntrada } from '../lib/caixa-de-entrada.js';
import { demonstrouInteresse, interpretar, pareceAtendimentoAutomatico, soSaudacao } from '../lib/conversa-prospeccao.js';
import { ErroHttp } from '../lib/erros.js';
import { estaLivre, janelasDoPeriodo, janelasLivres, livresDoDia, proximasJanelas, vizinhasDe } from '../lib/janelas-retorno.js';
import { dataValida, formatarSP, hojeSP, horaSP, localParaUtc, somarDias } from '../lib/tempo.js';
import { statusFuncionamento } from '../../shared/funcionamento.js';
import { emailAvisoProspeccao } from '../mailer/modelos.js';
import { acoesVazio } from './acoes.js';
import { diaFalado, horaFalada } from './atendimento-remarcar.js';
import { textoSeguro } from './prospeccao-ia.js';

export const ABERTURA = 'Opa, tentei te ligar mas não tive sucesso, posso te ligar em outro momento?';
const AUTOR = 'Atendimento automático (WhatsApp)';
const CTA = 'Qual o melhor dia e horário para eu te ligar?';
const CTA_CURTA = 'Qual dia e horário ficam melhores para você?';
const PERDIDAS = new Set(['nao-atendida', 'ocupado', 'cancelada']); // "falhou" é problema nosso (operadora/conta), não do cliente
const CANCELADA_MIN_SEG = 8; // "cancelada" só vale se tocou tempo suficiente (o discador desliga em 25 s; um clique por engano não conta)
const ATRASO_ABERTURA_MS = [45_000, 90_000]; // a mensagem não sai no mesmo segundo da ligação
const ESPACO_ENTRE_ABERTURAS_MS = 30_000;
const TIQUE_MS = 15_000;
const REABRE_MS = 72 * 3_600_000; // resposta tardia de quem tinha ficado sem resposta reabre a conversa por até 72 h
const HUMANO_JANELA = 2_000;
const MAX_ENVIO_TENTATIVAS = 4;
const SEM_WHATSAPP = 'SEM_WHATSAPP';

const minutos = (n) => n * 60_000;
const horas = (n) => n * 3_600_000;
const quandoFalado = (data, hora, hoje) => `${diaFalado(data, hoje)} às ${horaFalada(hora)}`;

/** "hoje às 15h ou às 16h30" · "hoje às 17h ou amanhã às 9h". */
export function textoOpcoes(janelas, hoje) {
  if (janelas.length === 1) return quandoFalado(janelas[0].data, janelas[0].hora, hoje);
  const [a, b] = janelas;
  return a.data === b.data ? `${quandoFalado(a.data, a.hora, hoje)} ou às ${horaFalada(b.hora)}` : `${quandoFalado(a.data, a.hora, hoje)} ou ${quandoFalado(b.data, b.hora, hoje)}`;
}

/**
 * Duas opções CONCRETAS de horário, espaçadas (uma de manhã, outra à tarde) e de preferência a partir de amanhã: dá tempo de o cliente se preparar
 * (ninguém comparece a uma conversa marcada para daqui a 20 minutos com quem acabou de conhecer). `livres` = janelas livres [{data,hora,ms}].
 */
export function duasOpcoes(livres, hoje) {
  const futuras = livres.filter((j) => j.data > hoje);
  const base = futuras.length ? futuras : livres;
  if (!base.length) return [];
  const doDia = base.filter((j) => j.data === base[0].data);
  const a = doDia.find((j) => j.hora >= '10:00') ?? doDia[0];
  const b = doDia.find((j) => j.hora >= '15:00' && j !== a) ?? base.find((j) => j !== a && Math.abs(j.ms - a.ms) >= 2 * 3_600_000) ?? base.find((j) => j !== a);
  return b ? [a, b].sort((x, y) => x.ms - y.ms) : [a];
}

const MENSAGENS = {
  parar: 'Entendido! Peço desculpas pelo incômodo e não vou mais te procurar por aqui. Desejo muito sucesso no seu negócio! 🙏',
  despedida: 'Tudo bem, respeito a sua decisão! Se mudar de ideia, é só me chamar por aqui. Muito sucesso para você! 🙏',
  honesta: 'Sou o assistente virtual da Caju: cuido do primeiro contato e da agenda 🙂 Quem te liga é uma pessoa da nossa equipe, e a conversa é rápida e sem compromisso.',
  explicacao: 'Somos a Caju Consultoria: ajudamos pequenos negócios a vender mais, com estratégia personalizada, inteligência artificial no dia a dia e uma estrutura própria de tráfego pago. Quero te mostrar, numa conversa rápida, como isso pode funcionar no seu negócio, sem compromisso.',
  equipe: 'Vou pedir para alguém da nossa equipe te chamar por aqui, tudo bem? Obrigado pela paciência! 🙂',
  reposicionar: [
    'Entendo, e agradeço a sinceridade! Só que o motivo do meu contato é uma oportunidade de negócio que pode fazer diferença no seu negócio, e vale uns minutinhos da sua atenção, sem compromisso.',
    'Imagino que a rotina esteja corrida! Mas eu gostaria muito de conversar com você sobre uma oportunidade de negócio pensada para o seu tipo de empresa. Prometo ser rápido e direto.',
  ],
  lembretes: [
    'Oi! Passando só para reforçar: a nossa ligação é rapidinha e é sobre uma oportunidade de negócio que pode ajudar o seu negócio a vender mais.',
    'Sei que a correria é grande, por isso prefiro combinar o melhor momento para você. São poucos minutinhos, sem compromisso, e vale a pena ouvir.',
    'Essa é a minha última tentativa por aqui, não quero incomodar! Se fizer sentido conversar sobre essa oportunidade de negócio, é só me dizer quando.',
  ],
};
const FIM_DO_ULTIMO_LEMBRETE = 'Se preferir que eu não escreva mais, é só avisar.';

/** Tudo o que muda quando o alvo é uma VIDEOCHAMADA em vez de uma ligação. A abertura ("Opa, tentei te ligar…") é a mesma nos dois. */
const PITCH_REUNIAO = 'É uma videochamada direta e rápida, de no máximo 20 minutos, que vai ajudar a sua empresa. E essa decisão pode mudar completamente o seu negócio, da água para o vinho!';
// Alvo "reunião": a conversa segue o roteiro de um SDR humano, EM ETAPAS, e a videochamada só é proposta depois de o cliente mostrar interesse
// (sem conversa antes, ninguém comparece): 1) abertura → 2) pedir permissão → 3) pitch em poucas frases → 4) perguntar se vale uma conversa →
// 5) só então um horário concreto. O assistente sempre se apresenta como virtual (nunca finge ser uma pessoa) e não promete resultado nem preço.
const PERGUNTA_PERMISSAO = 'Posso te explicar em 30 segundos e aí você decide se vale a pena?';
const PERGUNTA_INTERESSE = 'Isso valeria uma conversa rápida para você?';
const PERGUNTA_INTERESSE_SITE = 'Valeria uma conversa rápida para te mostrar o site e como podemos ajudar o seu negócio a vender mais?'; // Modo SDR: ele recebeu o link do site pré-pronto
const ETAPAS = {
  permissao: [
    `Opa, tudo bem? Aqui é o assistente virtual da Caju Consultoria 🙂 Vou ser 100% honesto: tenho uma proposta para o seu negócio. ${PERGUNTA_PERMISSAO}`,
    `Oi, tudo bem? Aqui é o assistente virtual da Caju Consultoria 🙂 Vou ser direto: tenho uma proposta para o seu negócio e não quero tomar o seu tempo à toa. ${PERGUNTA_PERMISSAO}`,
  ],
  pitch: 'A Caju ajuda pequenos negócios a vender mais: montamos uma estratégia personalizada para o modelo de cada negócio, colocamos a inteligência artificial para trabalhar no dia a dia e criamos uma estrutura própria de tráfego pago para gerar vendas.',
  convite: 'Que bom! Fazemos uma videochamada rápida, de no máximo vinte minutos: mostramos como isso funcionaria no seu negócio e vemos juntos se faz sentido, sem compromisso.',
  // Depois de um "não" NÃO se repete a mesma pergunta: um recado novo, leve, e a saída fácil ("sem problema, não escrevo mais").
  reposicionar: [
    'Tranquilo, respeito total! Só deixo um recado: ajudamos negócios como o seu a vender mais, com estratégia, inteligência artificial e tráfego pago. Se quiser saber como, é só responder "quero saber". Se preferir que eu não escreva mais, me avise 🙂',
    'Sem problema, entendo! Só para você ter a informação: a Caju monta a estratégia, a IA e o tráfego pago que fazem pequenos negócios venderem mais. Se tiver curiosidade, responda "quero saber" e eu te conto em poucas linhas. Se não, é só falar e eu não incomodo mais 🙂',
  ],
  naoEntendiDeNovo: 'Sem pressa! Pode responder só com "sim" ou "não" 🙂',
  ocupado: 'Sem problema, imagino a correria! Qual o melhor horário para a gente falar rapidinho?',
  naoEntendi: 'Desculpa, não entendi direito 😅',
};
const TEXTOS = {
  retorno: {
    cta: CTA,
    ctaCurta: CTA_CURTA,
    mensagens: MENSAGENS,
    ocupado: ['Sem problema! Me diz o melhor dia e horário que a gente te liga, combinado?', 'Tranquilo, eu entendo a correria! {ctaCurta}'],
    janelas: 'Ligamos em janelas de 30 em 30 minutos, das 9h às 18h.',
    pedirHora: ['Beleza, {dia}! E que horas fica melhor para você? Ligamos das 9h às 18h.', 'Combinado, {dia}. Qual horário você prefere? Ligamos das 9h às 18h.'],
    naoEntendi: 'Desculpa, não entendi direito 😅 Me diz o dia e o horário que ficam bons para te ligar (por exemplo: "amanhã às 15h").',
    semJanelas: 'Não há janelas livres de retorno nos próximos dias para atender o pedido do cliente.',
    notaInicio: 'Ligação não atendida: o WhatsApp vai combinar o melhor horário de retorno',
    rotuloMarcado: 'Retorno combinado',
    humanoEquipe: 'O atendimento automático respondeu com a verdade (assistente virtual) e segue combinando o retorno. Entre na conversa se preferir assumir.',
  },
  reuniao: {
    cta: 'Qual o melhor dia e horário para a nossa chamada rápida?',
    ctaCurta: 'Qual dia e horário ficam melhores para você?',
    mensagens: {
      parar: MENSAGENS.parar,
      despedida: MENSAGENS.despedida,
      equipe: MENSAGENS.equipe,
      honesta: `Sou o assistente virtual da Caju: cuido do primeiro contato e da agenda 🙂 Quem faz a videochamada com você é uma pessoa da nossa equipe, e ela é rápida (no máximo 20 minutos) e sem compromisso.`,
      explicacao: `Somos a Caju Consultoria: ajudamos pequenos negócios a vender mais, com estratégia personalizada, inteligência artificial no dia a dia e uma estrutura própria de tráfego pago. Quero te mostrar, numa videochamada direta de no máximo 20 minutos, como isso pode funcionar no seu negócio, sem compromisso.`,
      reposicionar: [
        `Entendo, e agradeço a sinceridade! Só que o motivo do meu contato é uma oportunidade de negócio que pode fazer diferença para você. ${PITCH_REUNIAO}`,
        `Imagino que a rotina esteja corrida! Mas eu gostaria muito de te apresentar uma oportunidade de negócio pensada para o seu tipo de empresa. ${PITCH_REUNIAO}`,
      ],
      lembretes: [
        'Oi! Passando só para reforçar: tenho uma proposta para o seu negócio e consigo explicar em poucos segundos, sem compromisso.',
        'Sei que a correria é grande! Se fizer sentido, eu explico rapidinho e você decide com calma, sem pressão.',
        'Essa é a minha última tentativa por aqui, não quero incomodar! Se fizer sentido conversar sobre essa proposta, é só me dizer.',
      ],
    },
    ocupado: ['Sem problema! Me diz o melhor dia e horário para a nossa chamada rápida, combinado?', 'Tranquilo, eu entendo a correria! {ctaCurta}'],
    janelas: 'Fazemos as chamadas em janelas de 30 em 30 minutos, das 9h às 18h.',
    pedirHora: ['Beleza, {dia}! E que horas fica melhor para você? As chamadas são das 9h às 18h.', 'Combinado, {dia}. Qual horário você prefere? As chamadas são das 9h às 18h.'],
    naoEntendi: 'Desculpa, não entendi direito 😅 Me diz o dia e o horário que ficam bons para a nossa chamada (por exemplo: "amanhã às 15h").',
    semJanelas: 'Não há horários livres na agenda dos próximos dias para atender o pedido do cliente.',
    notaInicio: 'Ligação não atendida: o WhatsApp vai combinar uma videochamada rápida (até 20 minutos) no lugar da ligação',
    rotuloMarcado: 'Videochamada marcada',
    humanoEquipe: 'O atendimento automático respondeu com a verdade (assistente virtual) e segue combinando a videochamada. Entre na conversa se preferir assumir.',
  },
};
/** O texto da IA às vezes vem sem ponto final; antes de juntar com outra frase, fecha com ponto. */
const frase = (texto) => (/[.!…]$/.test(texto) ? texto : `${texto}.`);
const preencher = (texto, valores) => Object.entries(valores).reduce((t, [k, v]) => t.replaceAll(`{${k}}`, v), texto);

const ORIGEM_SDR = 'sdr-auto'; // conversa aberta pelo Modo SDR da SDR IA (site pré-pronto), não por uma ligação perdida
const ESPERA_MAX_FECHADA_H = 3; // empresa que ficou fechada o tempo todo: a mensagem de abertura não sai e a conversa é encerrada

export function criarProspeccao({ repo, whatsapp, crm, agenda, mailer, config, acoes = acoesVazio, relogio = () => new Date(), log = console, ia = null, conhecimento = null, agendar = (fn, ms) => setTimeout(fn, ms).unref?.() ?? 0, sortear = Math.random }) {
  const cfg = config.prospeccao ?? { ativo: false, iaPorDia: 0, aberturasPorDia: 30 };
  const ativo = cfg.ativo !== false;
  const reuniao = cfg.alvo !== 'retorno'; // padrão: videochamada rápida
  const T = reuniao ? TEXTOS.reuniao : TEXTOS.retorno;
  const { cta: CTA_T, ctaCurta: CTA_CURTA_T, mensagens: MSG } = T;
  const ator = (p) => ({ email: p.responsavel_email, nome: AUTOR, automatico: true });
  /** A pergunta que fica pendente conforme a etapa da conversa (lembretes e frases de apoio repetem a MESMA pergunta, nunca pulam para "qual horário?"). */
  const perguntaInteresse = (ctx) => (ctx?.origem === ORIGEM_SDR ? PERGUNTA_INTERESSE_SITE : PERGUNTA_INTERESSE);
  const perguntaDaFase = (fase, ctx) => (!reuniao ? CTA_T : fase === 'abertura' || fase === 'permissao' ? PERGUNTA_PERMISSAO : fase === 'pitch' ? perguntaInteresse(ctx) : CTA_T);
  /** O combinado é um RETORNO para quem ligou (tarefa no CRM) e não uma videochamada: sempre no alvo "retorno" e, no alvo "reunião", quando o cliente estava ocupado. */
  const comoRetorno = (p) => !reuniao || p.contexto?.tipo === 'retorno';
  const conhecimentoDaIa = async () => {
    try {
      return (await conhecimento?.paraPrompt?.()) ?? '';
    } catch (erro) {
      log.error('[prospeccao] não consegui ler o conhecimento da IA:', erro.message);
      return '';
    }
  };
  const indice = new Map(); // chave → { id, estado, motivo, em }  (o que a caixa de entrada consulta, de forma síncrona)
  const mensagensDoCliente = new Map(); // chave → instante (ms) da última mensagem recebida (vale antes de o banco gravar)
  const respostas = new Map(); // chatId → instantes das respostas da última hora
  const iaDoDia = { dia: '', n: 0 };
  let ultimaAberturaMs = 0;
  let timer = null;
  let rodando = false;

  const agora = () => relogio().getTime();
  const variante = (lista) => lista[Math.min(lista.length - 1, Math.floor(sortear() * lista.length))];
  const sorteio = (min, max) => min + Math.floor(sortear() * (max - min + 1));
  const horaAgora = () => formatarSP(relogio(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

  // ───────── utilidades ─────────
  const lembrar = (p) => indice.set(p.chave, { id: p.id, estado: p.estado, motivo: p.motivo_fim, em: new Date(p.atualizado_em).getTime() });

  async function gravar(p, campos) {
    const novo = await repo.atualizarProspeccao(p.id, campos);
    if (novo) lembrar(novo);
    return novo ?? p;
  }

  /** Anotação no histórico do cliente (nunca derruba o atendimento). */
  async function anotar(p, texto) {
    if (!p.lead_id) return;
    try {
      await crm.anotarPara(p.lead_id, AUTOR, texto);
    } catch (erro) {
      log.error('[prospeccao] não consegui anotar no CRM:', erro.message);
    }
  }

  async function avisarEquipe(p, titulo, texto) {
    try {
      await mailer.enviar({ para: p.responsavel_email, ...emailAvisoProspeccao({ titulo, texto, nome: p.nome, numero: formatarTelefone(p.numero.slice(2)) }), chaveIdempotencia: `prospeccao-${p.id}-${titulo.replace(/\W+/g, '').slice(0, 24)}-${Math.floor(agora() / 60_000)}` });
    } catch (erro) {
      log.error('[prospeccao] não consegui avisar por e-mail:', erro.message);
    }
  }

  async function encerrar(p, motivo, { nota = null } = {}) {
    const novo = await gravar(p, { estado: 'encerrado', motivo_fim: motivo, proximo_em: null });
    if (nota) await anotar(p, nota);
    return novo;
  }

  const temReuniaoFutura = async (chave) => (await repo.listarAgendamentos({ filtro: 'proximos', agora: relogio(), limite: 500 })).some((a) => chaveZap(a.whatsapp) === chave);

  const dentroDoHorarioDeEnvio = (d = relogio()) => horaSP(d) >= PROSPECCAO.envioInicioH && horaSP(d) < PROSPECCAO.envioFimH;
  /** Primeiro instante em que podemos escrever por iniciativa nossa: agora, ou 08:00 (com uma folga) do próximo período permitido. */
  function proximoEnvioPermitido(ms) {
    const d = new Date(ms);
    if (dentroDoHorarioDeEnvio(d)) return ms;
    const dia = horaSP(d) < PROSPECCAO.envioInicioH ? hojeSP(d) : somarDias(hojeSP(d), 1);
    return +localParaUtc(dia, `${String(PROSPECCAO.envioInicioH).padStart(2, '0')}:00`) + sorteio(0, 600_000);
  }

  function iaDisponivel() {
    if (!ia || cfg.iaPorDia <= 0) return false;
    const dia = hojeSP(relogio());
    if (iaDoDia.dia !== dia) Object.assign(iaDoDia, { dia, n: 0 });
    return iaDoDia.n < cfg.iaPorDia;
  }
  const contarIa = () => {
    iaDoDia.n += 1;
  };

  // ───────── janelas de retorno (quem ligou, 30 em 30 min) ─────────
  async function janelasDe(p) {
    const d = relogio();
    const ate = localParaUtc(somarDias(hojeSP(d), PROSPECCAO.diasAFrente + 1), '00:00');
    const [retornos, reunioes] = await Promise.all([comoRetorno(p) ? repo.listarRetornos({ feito: false, responsavel: p.responsavel_email, desde: d.toISOString(), ate: ate.toISOString(), limite: 1000 }) : [], agenda.reunioesEntre(d, ate)]); // videochamada: a agenda é de todos, só reunião marcada bloqueia
    return janelasLivres({ agora: d, retornosMs: retornos.filter((r) => r.id !== p.retorno_id).map((r) => +new Date(r.quando)), reunioesMs: reunioes });
  }

  // ───────── 1. ligação perdida → conversa na fila ─────────
  async function leadDaLigacao(l) {
    if (l.lead_id) return l.lead_id;
    const achado = await crm.leadPorTelefone(l.numero.slice(1));
    if (achado) return achado.id;
    const { lead } = await crm.criarLead({ email: l.membro_email, nome: AUTOR }, { nome: String(l.nome || formatarTelefone(l.numero.slice(3))).slice(0, 120), whatsapp: l.numero.slice(1), origem: 'manual' });
    return lead.id;
  }

  /** Chamado quando a Twilio avisa o fim de uma ligação. Nunca lança: o que acontece aqui jamais atrapalha o registro da ligação. */
  async function aoLigacaoPerdida(l) {
    try {
      if (!ativo || !PERDIDAS.has(l.status)) return;
      if (l.status === 'cancelada' && !((new Date(l.encerrada_em).getTime() - new Date(l.iniciada_em).getTime()) / 1000 >= CANCELADA_MIN_SEG)) return;
      const numero = String(l.numero).replace(/\D/g, '');
      if (!/^55\d{2}9\d{8}$/.test(numero)) return; // telefone fixo não tem WhatsApp
      const chave = chaveZap(numero);
      if (await repo.numeroBloqueado(chave, new Date(agora() - PROSPECCAO.recusaBloqueioDias * 86_400_000))) return;
      if (await temReuniaoFutura(chave)) return; // quem já tem reunião marcada é atendido pelo fluxo de remarcação
      if (await repo.followupAtivo(chave)) return; // quem está em follow-up depois de uma reunião já tem a SDR IA conversando
      const ultima = await repo.ultimaProspeccao(chave);
      if (ultima && agora() - new Date(ultima.criado_em).getTime() < PROSPECCAO.novaProspeccaoDias * 86_400_000) return; // não insiste com quem já foi procurado há pouco
      if ((await repo.contarProspeccoesDesde(localParaUtc(hojeSP(relogio()), '00:00'))) >= cfg.aberturasPorDia) {
        log.warn(`[prospeccao] teto de ${cfg.aberturasPorDia} conversas novas por dia atingido: a mensagem para ${chave.slice(0, 4)}… não será enviada`);
        return;
      }
      const leadId = await leadDaLigacao(l);
      const p = await repo.criarProspeccao({ chave, numero, leadId, ligacaoId: l.id, nome: l.nome ?? '', responsavel: l.membro_email, proximoEm: proximoEnvioPermitido(agora() + sorteio(...ATRASO_ABERTURA_MS)), contexto: { fase: 'abertura' } });
      if (!p) return; // o mesmo aviso chegou duas vezes, ou já existe conversa ativa
      lembrar(p);
      await anotar(p, T.notaInicio);
    } catch (erro) {
      log.error('[prospeccao] aoLigacaoPerdida:', erro.message);
    }
  }

  // ───────── 2. abertura ─────────
  async function abrir(p0) {
    if (agora() - ultimaAberturaMs < ESPACO_ENTRE_ABERTURAS_MS) return; // uma de cada vez, com folga (protege o número contra bloqueio)
    const p = await repo.reservarProspeccao(p0.id, ['abertura-pendente'], 'enviando');
    if (!p) return;
    const voltar = (ms, campos = {}) => gravar(p, { estado: 'abertura-pendente', proximo_em: new Date(agora() + ms).toISOString(), ...campos });
    if (!dentroDoHorarioDeEnvio()) return void (await voltar(Math.max(60_000, proximoEnvioPermitido(agora()) - agora())));
    if ((await repo.numeroBloqueado(p.chave, new Date(agora() - PROSPECCAO.recusaBloqueioDias * 86_400_000))) || (await temReuniaoFutura(p.chave))) {
      await encerrar(p, 'reuniao-marcada');
      return;
    }
    const doSdr = p.contexto?.origem === ORIGEM_SDR;
    if (doSdr && statusFuncionamento(p.contexto.horarios ?? null, relogio()).agoraAberta !== true) {
      // Modo SDR: só se escreve para empresa ABERTA no momento do envio (se fechou nesse meio tempo, espera abrir; se não abrir em algumas horas, desiste)
      if (agora() - new Date(p.criado_em).getTime() > horas(ESPERA_MAX_FECHADA_H)) await encerrar(p, 'falha-envio', { nota: 'A empresa ficou fechada: a mensagem com o site pré-pronto não foi enviada' });
      else await voltar(minutos(5));
      return;
    }
    if (whatsapp.estado().estado !== 'conectado') {
      if (p.tentativas_envio + 1 >= MAX_ENVIO_TENTATIVAS) await encerrar(p, 'falha-envio', { nota: 'Não consegui mandar a mensagem de retorno: o WhatsApp estava desconectado' });
      else await voltar(minutos(5), { tentativas_envio: p.tentativas_envio + 1 });
      return;
    }
    try {
      ultimaAberturaMs = agora();
      const texto = doSdr && p.contexto.abertura ? p.contexto.abertura : ABERTURA;
      const r = await whatsapp.iniciarConversa(p.numero, texto, { auto: true });
      await gravar(p, {
        estado: 'aguardando',
        msgs_bot: 1,
        ultima_nossa_msg: r.msgId,
        ultima_nossa_em: new Date(agora()).toISOString(),
        proximo_em: new Date(proximoEnvioPermitido(agora() + minutos(PROSPECCAO.naoLidoEsperaMin))).toISOString(),
        contexto: { ...p.contexto, chatId: r.chatId, fase: doSdr && reuniao ? 'pitch' : 'abertura' }, // Modo SDR: a 1ª mensagem já se apresentou e convidou, a próxima etapa é ouvir se há interesse
      });
      await anotar(p, `Mandou pelo WhatsApp: "${texto}"`);
      if (doSdr) await registrarPrimeiroContato(p);
    } catch (erro) {
      if (erro instanceof ErroHttp && erro.codigo === SEM_WHATSAPP) await encerrar(p, 'sem-whatsapp', { nota: 'Este número não tem WhatsApp: a mensagem de retorno não foi enviada' });
      else if (p.tentativas_envio + 1 >= MAX_ENVIO_TENTATIVAS) await encerrar(p, 'falha-envio', { nota: 'Não consegui mandar a mensagem de retorno pelo WhatsApp' });
      else await voltar(erro instanceof ErroHttp && erro.status === 429 ? 60_000 : minutos(3), { tentativas_envio: p.tentativas_envio + 1 });
      log.error(`[prospeccao] abertura não saiu (${erro.codigo ?? 'erro'}): ${erro.message}`);
    }
  }

  /**
   * Por que NÃO devemos procurar este número por iniciativa nossa (null = pode). Mesmo vocabulário dos motivos de descarte do Modo SDR.
   * Quem pediu para parar (aqui ou no follow-up) nunca mais é procurado; quem já tem reunião ou conversa em andamento é atendido pelos outros fluxos.
   */
  async function motivoParaNaoChamar(chave) {
    if (!ativo) return 'desligado';
    if (await repo.numeroBloqueado(chave, new Date(agora() - PROSPECCAO.recusaBloqueioDias * 86_400_000))) return 'bloqueado';
    if (await temReuniaoFutura(chave)) return 'reuniao-marcada';
    if (await repo.followupAtivo(chave)) return 'em-followup';
    const ultima = await repo.ultimaProspeccao(chave);
    if (ultima && agora() - new Date(ultima.criado_em).getTime() < PROSPECCAO.novaProspeccaoDias * 86_400_000) return 'contatada-recentemente'; // não insiste com quem já foi procurado há pouco
    return null;
  }

  /** Modo SDR: o primeiro contato conta como "abordagem" (KPI, metas e Overview), em nome de quem ligou o modo. Nunca derruba a conversa. */
  async function registrarPrimeiroContato(p) {
    try {
      if (p.lead_id) {
        const atual = await repo.obterLead(p.lead_id);
        if (atual) await repo.atualizarLead(p.lead_id, { abordado_em: relogio(), ...(atual.sdr_email ? {} : { sdr_email: p.responsavel_email }) });
      }
    } catch (erro) {
      log.error('[prospeccao] mensagem enviada, mas não consegui marcar o cliente como abordado:', erro.message);
    }
    await acoes.registrar({ email: p.responsavel_email, nome: p.contexto?.responsavelNome || p.responsavel_email }, 'abordagem-whatsapp', { leadId: p.lead_id, nicho: p.contexto?.nicho, regiao: p.contexto?.regiao, detalhes: { automatico: true, origem: 'modo-sdr' } });
  }

  /**
   * Modo SDR: abre uma conversa por iniciativa nossa (não houve ligação). `texto` é a primeira mensagem, escrita pelo servidor (com o link curto
   * do site pré-pronto). Daqui em diante a conversa é a mesma da ligação perdida: responde, lembra (até 3 vezes, só depois de ele ver) e
   * marca a videochamada na agenda. Devolve { ok, prospeccao } ou { ok: false, motivo } (o mesmo vocabulário da fila do modo).
   */
  async function iniciarDoSdr({ numero, leadId, nome, responsavel, responsavelNome = '', texto, horarios, nicho = null, regiao = null }) {
    const chave = chaveZap(numero);
    const motivo = await motivoParaNaoChamar(chave);
    if (motivo) return { ok: false, motivo };
    const contexto = { fase: 'abertura', origem: ORIGEM_SDR, abertura: String(texto).slice(0, 1200), horarios: horarios ?? null, responsavelNome: String(responsavelNome).slice(0, 120), nicho, regiao };
    const p = await repo.criarProspeccao({ chave, numero, leadId, ligacaoId: null, nome: String(nome ?? '').slice(0, 200), responsavel, proximoEm: proximoEnvioPermitido(agora()), contexto });
    if (!p) return { ok: false, motivo: 'contatada-recentemente' }; // já existe conversa ativa com este número
    lembrar(p);
    await anotar(p, 'Modo SDR: o assistente virtual vai enviar pelo WhatsApp um site pré-pronto feito a partir do Instagram da empresa');
    return { ok: true, prospeccao: p };
  }

  // ───────── 3. lembretes (viu e não respondeu, ou ficou quieto) ─────────
  /** A equipe escreveu na conversa depois da nossa última mensagem? Então ela assumiu: o automático para. */
  function equipeAssumiu(p, conv) {
    const i = conv.mensagens.findIndex((m) => m.id === p.ultima_nossa_msg);
    const depois = i >= 0 ? conv.mensagens.slice(i + 1) : conv.mensagens.filter((m) => m.em > new Date(p.ultima_nossa_em ?? 0).getTime() + HUMANO_JANELA);
    return depois.some((m) => m.deMim && !m.auto);
  }

  /** O que já foi dito, SEM as mensagens do cliente que ainda não foram respondidas (elas vão à parte, como a mensagem a interpretar). */
  function historicoAteAqui(conv) {
    const lista = [...conv.mensagens];
    while (lista.length && !lista.at(-1).deMim) lista.pop();
    return lista.slice(-12).map((m) => ({ de: m.deMim ? 'nos' : 'cliente', texto: m.texto }));
  }
  const empresaDe = (p) => (p.nome && !/^\(?\d/.test(p.nome) ? p.nome : '');

  async function enviarNossa(p, chatId, texto) {
    const r = chatId ? await whatsapp.responder(chatId, texto) : await whatsapp.iniciarConversa(p.numero, texto, { auto: true });
    return r.msgId;
  }

  async function lembrarCliente(p0) {
    const anterior = p0.estado;
    const p = await repo.reservarProspeccao(p0.id, ['aguardando', 'conversando'], 'enviando');
    if (!p) return;
    // Devolve ao estado de antes SÓ se ainda está "enviando": se o cliente respondeu no meio e a conversa andou (combinou, parou…), isso vale mais.
    const voltar = async (campos) => {
      await repo.reservarProspeccao(p.id, ['enviando'], anterior);
      return gravar(p, campos);
    };
    const chatId = p.contexto?.chatId ?? null;
    if (chatId && caixa.pendente(chatId)) return void (await voltar({ proximo_em: new Date(agora() + 20_000).toISOString() })); // o cliente acabou de escrever: a resposta dele vem primeiro
    const clienteMs = Math.max(mensagensDoCliente.get(p.chave) ?? 0, p.ultima_cliente_em ? new Date(p.ultima_cliente_em).getTime() : 0);
    if (clienteMs > (p.ultima_nossa_em ? new Date(p.ultima_nossa_em).getTime() : 0)) return void (await voltar({ proximo_em: null })); // ele respondeu: não é caso de lembrar
    if (agora() - new Date(p.criado_em).getTime() > horas(PROSPECCAO.vidaMaxH)) return void (await encerrar(p, 'expirou', { nota: 'Sem resposta do cliente em 48 horas: o atendimento automático parou' }));
    if (p.toques >= PROSPECCAO.toquesMax) return void (await encerrar(p, 'sem-resposta', { nota: 'O cliente não respondeu às mensagens do WhatsApp: o atendimento automático parou' }));
    if (!dentroDoHorarioDeEnvio()) return void (await voltar({ proximo_em: new Date(proximoEnvioPermitido(agora())).toISOString() }));
    if (whatsapp.estado().estado !== 'conectado') return void (await voltar({ proximo_em: new Date(agora() + minutos(5)).toISOString() }));
    let conv = null;
    try {
      conv = chatId ? whatsapp.conversa(chatId) : null;
    } catch {
      conv = null;
    }
    if (conv && equipeAssumiu(p, conv)) return void (await encerrar(p, 'equipe-assumiu'));
    if ((await repo.numeroBloqueado(p.chave, new Date(agora() - PROSPECCAO.recusaBloqueioDias * 86_400_000))) || (await temReuniaoFutura(p.chave))) return void (await encerrar(p, 'reuniao-marcada'));

    const toque = p.toques + 1;
    let texto = null;
    if (iaDisponivel()) {
      try {
        contarIa();
        const hoje = hojeSP(relogio());
        texto = (await ia.lembrar({ hoje, hora: horaAgora(), empresa: empresaDe(p), fase: 'sem resposta', historico: conv ? historicoAteAqui(conv) : [], toque, toquesMax: PROSPECCAO.toquesMax, origem: p.contexto?.origem, conhecimento: await conhecimentoDaIa() })).texto;
        texto = textoSeguro(texto);
      } catch (erro) {
        log.error('[prospeccao] IA fora do ar, usando frase pronta:', erro.message);
      }
    }
    texto ??= MSG.lembretes[Math.min(toque, MSG.lembretes.length) - 1];
    const aberta = p.contexto?.fase === 'escolha' && p.contexto.opcoes?.length ? p.contexto.opcoes.filter((o) => +localParaUtc(o.data, o.hora) > agora()) : [];
    // se ele estava escolhendo entre horários, o lembrete retoma ESSA escolha (em vez de recomeçar a pergunta)
    const pedido = aberta.length ? `Ainda consigo ${textoOpcoes(aberta, hojeSP(relogio()))}. ${aberta.length > 1 ? 'Qual dos dois fica melhor?' : 'Pode ser?'}` : perguntaDaFase(p.contexto?.fase, p.contexto);
    const mensagem = `${frase(texto)} ${pedido}${toque >= PROSPECCAO.toquesMax ? ` ${FIM_DO_ULTIMO_LEMBRETE}` : ''}`;
    try {
      const msgId = await enviarNossa(p, chatId, mensagem);
      await voltar({
        toques: toque,
        msgs_bot: p.msgs_bot + 1,
        ultima_nossa_msg: msgId,
        ultima_nossa_em: new Date(agora()).toISOString(),
        lida_em: null,
        proximo_em: new Date(proximoEnvioPermitido(agora() + minutos(PROSPECCAO.naoLidoEsperaMin))).toISOString(),
      });
      await anotar(p, `Lembrete ${toque} de ${PROSPECCAO.toquesMax} enviado pelo WhatsApp (o cliente ainda não respondeu)`);
    } catch (erro) {
      log.error('[prospeccao] lembrete não saiu:', erro.message);
      await voltar({ tentativas_envio: p.tentativas_envio + 1, proximo_em: new Date(agora() + minutos(5)).toISOString() });
    }
  }

  /** O WhatsApp avisou que o cliente VIU a nossa última mensagem: se não responder em 30 min, o lembrete sai. */
  async function aoLeitura({ chatId, msgId, em }) {
    if (!ativo) return;
    const numero = /^(\d{5,20})-s$/.exec(chatId)?.[1];
    const entrada = numero ? indice.get(chaveZap(numero)) : null;
    if (!entrada || entrada.estado === 'encerrado') return;
    const p = await repo.obterProspeccao(entrada.id);
    if (!p || !['aguardando', 'conversando'].includes(p.estado) || p.ultima_nossa_msg !== msgId || p.lida_em) return;
    const clienteMs = Math.max(mensagensDoCliente.get(p.chave) ?? 0, p.ultima_cliente_em ? new Date(p.ultima_cliente_em).getTime() : 0);
    if (clienteMs > new Date(p.ultima_nossa_em ?? 0).getTime()) return;
    const alvo = em + minutos(PROSPECCAO.lidoEsperaMin);
    const atual = p.proximo_em ? new Date(p.proximo_em).getTime() : Infinity;
    await gravar(p, { lida_em: new Date(em).toISOString(), proximo_em: new Date(Math.min(atual, Math.max(alvo, agora()))).toISOString() });
  }

  // ───────── 4. o cliente respondeu ─────────
  const aceita = ({ numero }) => {
    if (!ativo) return false;
    const e = indice.get(chaveZap(numero));
    if (!e) return false;
    if (e.estado !== 'encerrado') return true;
    return (e.motivo === 'sem-resposta' || e.motivo === 'expirou') && agora() - e.em < REABRE_MS; // resposta tardia reabre a conversa
  };

  async function enviarResposta(p, chatId, texto, campos) {
    const msgId = await enviarNossa(p, chatId, texto);
    const lista = (respostas.get(chatId) ?? []).filter((x) => x > agora() - horas(1));
    respostas.set(chatId, [...lista, agora()]);
    return gravar(p, { ...campos, msgs_bot: p.msgs_bot + 1, ultima_nossa_msg: msgId, ultima_nossa_em: new Date(agora()).toISOString(), lida_em: null });
  }

  /** Passa para uma pessoa: avisa o cliente, encerra e avisa quem ligou. */
  async function passarParaEquipe(p, chatId, razao, { falar = true } = {}) {
    if (falar) {
      try {
        await enviarNossa(p, chatId, MSG.equipe);
      } catch (erro) {
        log.error('[prospeccao] aviso ao cliente não saiu:', erro.message);
      }
    }
    await encerrar(p, 'passou-para-equipe', { nota: razao });
    await avisarEquipe(p, 'Cliente do WhatsApp precisa de você', razao);
  }

  /** Marca (ou muda) o retorno no CRM para a janela escolhida e confirma ao cliente. */
  async function combinar(p, chatId, data, hora, hoje, { mudou = false } = {}) {
    if (!comoRetorno(p)) return combinarReuniao(p, chatId, data, hora, hoje);
    const ator = { email: p.responsavel_email, nome: AUTOR, automatico: true };
    let retornoId = p.retorno_id;
    try {
      if (retornoId) {
        try {
          await crm.editarRetorno(ator, retornoId, { data, hora });
        } catch (erro) {
          if (!(erro instanceof ErroHttp) || ![404, 409].includes(erro.status)) throw erro;
          retornoId = null; // o retorno antigo foi concluído ou apagado: cria outro
        }
      }
      if (!retornoId) {
        if (!p.lead_id) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Cliente não encontrado.');
        retornoId = (await crm.marcarRetorno(ator, p.lead_id, { data, hora, nota: 'Combinado pelo WhatsApp (atendimento automático)' })).retorno.id;
      }
    } catch (erro) {
      log.error('[prospeccao] não consegui marcar o retorno:', erro.message);
      await passarParaEquipe(p, chatId, `O cliente quer retorno ${quandoFalado(data, hora, hoje)}, mas o sistema não conseguiu marcar sozinho (${erro.message}). Marque manualmente.`);
      return;
    }
    const quando = quandoFalado(data, hora, hoje);
    const texto = variante([
      `Fechado! Te ligo ${quando} ✅ Já deixei anotado aqui. Se precisar mudar, é só me avisar!`,
      `Perfeito! Combinado então: ${quando} ✅ Quem vai te ligar já está avisado. Qualquer imprevisto, me chama por aqui!`,
    ]);
    await enviarResposta(p, chatId, texto, { estado: 'agendado', retorno_id: retornoId, remarcacoes: p.remarcacoes + (mudou ? 1 : 0), toques: 0, proximo_em: new Date(agora() + horas(24)).toISOString(), contexto: { chatId, fase: 'agendado', recusas: p.contexto.recusas ?? 0 } });
    await avisarEquipe(p, 'Retorno combinado pelo WhatsApp', `${p.nome || 'O cliente'} combinou ser chamado ${quando}. O retorno já está no CRM.`);
  }

  /**
   * Alvo "reuniao": marca a VIDEOCHAMADA na agenda (sala própria, mesmas regras do botão "Agendar reunião" do CRM: nunca sobrepõe outra,
   * leva o cliente para "Reunião agendada", entra nos KPIs de quem ligou), fecha os retornos por ligação que estavam pendentes (a
   * videochamada os substitui) e manda o link pelo WhatsApp. O cliente não passou e-mail: a agenda usa um e-mail "sem endereço" que nunca recebe nada.
   * Depois disso, mudanças ("não vou conseguir") são atendidas pelo fluxo de remarcação, que já conhece a reunião.
   */
  async function combinarReuniao(p, chatId, data, hora, hoje) {
    const quando = quandoFalado(data, hora, hoje);
    if (!p.contexto?.interesse) {
      // Trava de segurança: NUNCA marcamos videochamada com quem ainda não disse que quer conversar (sem isso o cliente não comparece e nós
      // gastamos a agenda da equipe). Chegar aqui sem interesse confirmado é um erro de fluxo: volta a perguntar, sem marcar nada.
      log.error('[prospeccao] pedido de videochamada sem interesse confirmado: nada foi marcado');
      return void (await perguntar(p, chatId, `${ETAPAS.pitch} ${perguntaInteresse(p.contexto)}`, { fase: 'pitch', data, hora }));
    }
    let r;
    try {
      if (!p.lead_id) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Cliente não encontrado.');
      r = await crm.agendarReuniao(ator(p), p.lead_id, { email: emailDoWhatsapp(p.numero), data, hora, observacao: 'Videochamada rápida combinada pelo WhatsApp (atendimento automático)' });
    } catch (erro) {
      if (erro instanceof ErroHttp && erro.status === 409) {
        const viz = vizinhasDe(await janelasDe(p), data, hora); // alguém ocupou o horário no meio do caminho
        if (viz.length) return oferecer(p, chatId, viz, hoje, `${quando} acabou de ficar ocupado 😅`);
      }
      log.error('[prospeccao] não consegui marcar a videochamada:', erro.message);
      await passarParaEquipe(p, chatId, `O cliente quer a videochamada ${quando}, mas o sistema não conseguiu marcar sozinho (${erro.message}). Marque manualmente.`);
      return;
    }
    try {
      for (const pendente of await repo.listarRetornos({ feito: false, leadId: p.lead_id, limite: 50 })) await crm.concluirRetorno(ator(p), pendente.id, { feito: true });
    } catch (erro) {
      log.error('[prospeccao] videochamada marcada, mas não concluí os retornos do cliente:', erro.message); // a reunião já existe: isto nunca a desfaz
    }
    const texto = variante([
      `Fechado! Nossa videochamada rápida (no máximo 20 minutos) está marcada para ${quando} ✅ Na hora, é só abrir este link (a sala abre 15 minutos antes): ${r.link} Eu te lembro antes. Se precisar mudar, é só me avisar por aqui!`,
      `Perfeito! Combinado: ${quando} ✅ É uma videochamada direta, de no máximo 20 minutos. Entre por este link (a sala abre 15 minutos antes): ${r.link} Eu te lembro antes, e qualquer imprevisto me chama por aqui!`,
    ]);
    await enviarResposta(p, chatId, texto, { estado: 'agendado', toques: 0, proximo_em: new Date(agora() + horas(24)).toISOString(), contexto: { chatId, fase: 'agendado', recusas: p.contexto.recusas ?? 0 } });
    await avisarEquipe(p, 'Videochamada combinada pelo WhatsApp', `${p.nome || 'O cliente'} combinou uma videochamada rápida ${quando}. Ela já está na agenda (aba Reuniões) e o link foi enviado a ele pelo WhatsApp.`);
  }

  /** Ofereço as janelas mais próximas e espero a escolha. */
  async function oferecer(p, chatId, janelas, hoje, abertura) {
    const texto = `${abertura} Consigo ${textoOpcoes(janelas, hoje)}.${janelas.length === 1 ? ' Pode ser?' : ' Qual dos dois fica melhor para você?'}`;
    await enviarResposta(p, chatId, texto, { estado: 'conversando', proximo_em: new Date(proximoEnvioPermitido(agora() + minutos(PROSPECCAO.naoLidoEsperaMin))).toISOString(), contexto: { ...p.contexto, chatId, fase: 'escolha', data: janelas[0].data, hora: null, opcoes: janelas.map((j) => ({ data: j.data, hora: j.hora })) } });
  }

  const perguntar = (p, chatId, texto, contexto) =>
    enviarResposta(p, chatId, texto, { estado: 'conversando', proximo_em: new Date(proximoEnvioPermitido(agora() + minutos(PROSPECCAO.naoLidoEsperaMin))).toISOString(), contexto: { ...p.contexto, chatId, ...contexto } });

  /** Dia + hora pedidos: livre → marca; ocupado → um antes e um depois. */
  async function avaliar(p, chatId, data, hora, hoje, { mudou }) {
    const livres = await janelasDe(p);
    if (estaLivre(livres, data, hora)) return combinar(p, chatId, data, hora, hoje, { mudou });
    const viz = vizinhasDe(livres, data, hora);
    if (!viz.length) return passarParaEquipe(p, chatId, T.semJanelas);
    const longe = data > somarDias(hoje, PROSPECCAO.diasAFrente);
    const naGrade = /^(0[9]|1[0-7]):(00|30)$/.test(hora);
    const abertura = longe ? `Consigo marcar só para os próximos ${PROSPECCAO.diasAFrente} dias.` : naGrade ? `${diaFalado(data, hoje)} às ${horaFalada(hora)} já está ocupado 😅` : T.janelas;
    return oferecer(p, chatId, viz, hoje, abertura);
  }

  /** "Estou livre agora": a próxima janela de 30 min, se estiver livre; se não, as próximas que estiverem. */
  async function avaliarAgora(p, chatId, hoje, { mudou }) {
    const livres = await janelasDe(p);
    const nominal = janelasLivres({ agora: relogio(), retornosMs: [], reunioesMs: [] })[0]; // a próxima janela da grade, ocupada ou não
    if (!livres.length) return passarParaEquipe(p, chatId, T.semJanelas);
    if (nominal && nominal.data === hoje && livres[0].ms === nominal.ms) return combinar(p, chatId, livres[0].data, livres[0].hora, hoje, { mudou });
    const abertura = !nominal || nominal.data !== hoje ? 'Agora já estamos fora do horário das ligações 😅' : `${quandoFalado(nominal.data, nominal.hora, hoje)} já está ocupado 😅`;
    return oferecer(p, chatId, proximasJanelas(livres, 2), hoje, abertura);
  }

  /** Interesse confirmado: se ele já tinha adiantado um dia e hora usa esse, senão oferece duas opções concretas (de preferência de amanhã em diante). */
  async function proporHorarios(p0, chatId, hoje) {
    const p = await gravar(p0, { contexto: { ...p0.contexto, chatId, interesse: true, tipo: null } });
    const c = p.contexto;
    if (c.data && c.hora && +localParaUtc(c.data, c.hora) >= agora() + minutos(PROSPECCAO.antecedenciaMin)) return avaliar(p, chatId, c.data, c.hora, hoje, { mudou: false });
    const opcoes = duasOpcoes(await janelasDe(p), hoje);
    if (!opcoes.length) return passarParaEquipe(p, chatId, T.semJanelas);
    return oferecer(p, chatId, opcoes, hoje, ETAPAS.convite);
  }

  /**
   * Etapas iniciais da conversa no alvo "reunião" (abertura → permissão → pitch → interesse). Só depois do interesse entram dia e hora.
   * Devolve true se tratou a resposta; false deixa o fluxo normal seguir (parar, "não tenho perfil", horário dado depois do pitch).
   */
  async function conduzir(p, chatId, { fase, intencao, data, hora, textoIa, hoje, textoOriginal }) {
    const ctx = p.contexto ?? {};
    const inicio = textoIa ? `${frase(textoIa)} ` : '';
    const adiantado = { ...(data ? { data } : {}), ...(hora ? { hora } : {}) }; // o que ele já disse de dia/hora vale DEPOIS de dizer que quer conversar
    // Sem entender: pede UMA vez com outras palavras e, na segunda, passa para uma pessoa (nada de repetir a mesma frase várias vezes).
    const naoEntendi = async (pergunta, campos) => {
      const erros = (ctx.erros ?? 0) + 1;
      if (erros >= 3 || (erros >= 2 && ctx.pediuClareza)) return void (await passarParaEquipe(p, chatId, 'O atendimento automático não conseguiu entender o que o cliente quis dizer.'));
      await perguntar(p, chatId, `${erros === 1 ? ETAPAS.naoEntendi : ETAPAS.naoEntendiDeNovo} ${pergunta}`, { ...campos, erros, pediuClareza: true });
    };
    if (['parar', 'semperfil', 'escolheu'].includes(intencao)) return false;
    if (intencao === 'humano') {
      await perguntar(p, chatId, `${MSG.honesta} ${perguntaDaFase(fase, ctx)}`, { fase: fase === 'abertura' ? 'permissao' : fase, humano: true });
      await avisarEquipe(p, 'O cliente perguntou se é um robô', T.humanoEquipe);
      return true;
    }
    if (intencao === 'recusa') {
      if ((ctx.recusas ?? 0) >= 1) {
        await enviarResposta(p, chatId, MSG.despedida, {});
        await encerrar(p, 'recusou', { nota: 'O cliente recusou duas vezes: sem novas tentativas por 30 dias' });
        return true;
      }
      await perguntar(p, chatId, textoIa ? `${frase(textoIa)} Se quiser saber como, é só responder "quero saber". Se preferir que eu não escreva mais, me avise 🙂` : variante(ETAPAS.reposicionar), { fase: 'permissao', recusas: (ctx.recusas ?? 0) + 1, tipo: null });
      return true;
    }
    if (intencao === 'ocupado') {
      // "tô ocupado": combina o MELHOR HORÁRIO para a equipe falar com ele (vira um retorno no CRM de quem ligou), sem empurrar a videochamada
      await perguntar(p, chatId, `${inicio}${ETAPAS.ocupado}`, { fase: 'permissao', ocupado: true, tipo: 'retorno', ...adiantado });
      return true;
    }
    if (fase !== 'abertura' && soSaudacao(textoOriginal)) {
      // "bom dia, tudo bem?" é um cumprimento, não um "sim" (vale mesmo que a IA tenha lido outra coisa): responde com simpatia e nunca avança a conversa
      // por causa disso. A pergunta só é repetida uma vez; se ele continuar só cumprimentando, uma pessoa assume.
      const saudacoes = ctx.saudacoesFase === fase ? (ctx.saudacoes ?? 0) + 1 : 1; // conta por etapa da conversa
      if (saudacoes >= 3) {
        await passarParaEquipe(p, chatId, 'O cliente só cumprimentou, sem responder à proposta: uma pessoa pode retomar a conversa.');
        return true;
      }
      await perguntar(p, chatId, saudacoes === 1 ? `Tudo ótimo, obrigado! ${perguntaDaFase(fase, ctx)}` : 'Oi! 🙂 Fico à disposição: é só me dizer "sim" se eu puder explicar rapidinho, ou "não" se preferir deixar para lá.', { fase, saudacoes, saudacoesFase: fase });
      return true;
    }
    if (['horario', 'agora'].includes(intencao)) {
      if (fase === 'pitch' || ctx.tipo === 'retorno') return false; // depois do pitch, dizer o horário é dizer que topa; ocupado: o horário vira retorno
    }
    if (fase === 'abertura') {
      // primeira resposta de uma pessoa: cumprimenta, se apresenta com honestidade e PEDE PERMISSÃO antes de falar da proposta
      await perguntar(p, chatId, `${inicio}${variante(ETAPAS.permissao)}`, { fase: 'permissao', tipo: null, ...adiantado });
      return true;
    }
    if (fase === 'permissao') {
      if (['aceitou', 'agora', 'horario', 'pergunta'].includes(intencao)) {
        await perguntar(p, chatId, `${textoIa ? frase(textoIa) : 'Show, obrigado!'} ${ETAPAS.pitch} ${perguntaInteresse(ctx)}`, { fase: 'pitch', tipo: null, erros: 0, ...adiantado });
        return true;
      }
      await naoEntendi(PERGUNTA_PERMISSAO, { fase: 'permissao' });
      return true;
    }
    // fase === 'pitch': ele ouviu a proposta; "sim" = interesse → só agora entram os horários
    if (intencao === 'aceitou' || (['indefinido', 'pergunta'].includes(intencao) && !soSaudacao(textoOriginal) && demonstrouInteresse(textoOriginal))) {
      await proporHorarios(p, chatId, hoje);
      return true;
    }
    const duvidas = (ctx.duvidas ?? 0) + 1;
    if (duvidas > 3) {
      await passarParaEquipe(p, chatId, 'O cliente fez várias perguntas e ainda não decidiu: uma pessoa deve continuar a conversa.');
      return true;
    }
    await perguntar(p, chatId, `${textoIa ? frase(textoIa) : intencao === 'pergunta' ? ETAPAS.pitch : ETAPAS.naoEntendi} ${perguntaInteresse(ctx)}`, { fase: 'pitch', duvidas });
    return true;
  }

  /** Uma rodada completa (já na fila da conversa, depois da espera de 3 a 5 s). */
  async function atender(chatId, numero, texto) {
    const chave = chaveZap(numero);
    let p = await repo.prospeccaoAtiva(chave);
    if (!p) {
      const ultima = await repo.ultimaProspeccao(chave);
      if (!ultima || !['sem-resposta', 'expirou'].includes(ultima.motivo_fim) || agora() - new Date(ultima.atualizado_em).getTime() > REABRE_MS) return;
      p = await gravar(ultima, { estado: 'conversando', motivo_fim: null, toques: 0, proximo_em: null, contexto: { ...ultima.contexto, chatId, fase: 'quando' } });
    }
    if (p.estado === 'abertura-pendente') return; // ainda nem escrevemos para ele
    const t = agora();
    mensagensDoCliente.set(chave, t);
    if (await temReuniaoFutura(chave)) return void (await encerrar(p, 'reuniao-marcada')); // daqui em diante é o fluxo de remarcação
    let conv;
    try {
      conv = whatsapp.conversa(chatId);
    } catch {
      return;
    }
    if (equipeAssumiu(p, conv)) return void (await encerrar(p, 'equipe-assumiu', { nota: 'Uma pessoa da equipe assumiu a conversa: o atendimento automático parou' }));
    p = await gravar(p, { ultima_cliente_em: new Date(t).toISOString(), toques: 0, proximo_em: p.estado === 'agendado' ? p.proximo_em : null, contexto: { ...p.contexto, chatId } });
    if (pareceAtendimentoAutomatico(texto)) {
      // O WhatsApp da empresa respondeu com o robô/mensagem pronta DELES. Nosso assistente não conversa com outro robô (já aconteceu de ele
      // "combinar" horário com um atendente automático): não responde, não marca nada e chama uma pessoa da equipe.
      if (p.estado === 'agendado') return;
      return void (await passarParaEquipe(p, chatId, 'O negócio respondeu com um atendimento automático (robô ou mensagem pronta). O assistente não conversa com outro robô e não marcou nada: fale com eles por ligação ou escreva você mesmo.', { falar: false }));
    }
    if ((respostas.get(chatId) ?? []).filter((x) => x > t - horas(1)).length >= PROSPECCAO.botPorHora || p.msgs_bot >= PROSPECCAO.botPorProspeccao) {
      return void (await passarParaEquipe(p, chatId, 'A conversa passou do limite de mensagens automáticas: uma pessoa precisa continuar.', { falar: false }));
    }

    const ctx = p.contexto ?? {};
    const hoje = hojeSP(relogio());
    const fase = p.estado === 'agendado' ? 'agendado' : ctx.fase ?? 'quando';
    const opcoes = ctx.opcoes ?? [];
    const etapaInicial = reuniao && p.estado !== 'agendado' && ['abertura', 'permissao', 'pitch'].includes(fase);
    const regras = interpretar(texto, { hoje, fase: etapaInicial ? 'abertura' : fase, opcoes, dataConhecida: !!ctx.data }); // nas etapas iniciais "não" é recusa (não "esse horário não dá")
    let { intencao, data, hora, periodo, indice: escolhido, invalida } = regras;
    let textoIa = null;

    if (iaDisponivel() && intencao !== 'parar') {
      try {
        contarIa();
        const r = await ia.responder({ hoje, hora: horaAgora(), empresa: empresaDe(p), fase, opcoes, historico: historicoAteAqui(conv), mensagem: texto, origem: ctx.origem, conhecimento: await conhecimentoDaIa() });
        textoIa = textoSeguro(r.texto); // o filtro roda de novo aqui: o que sai para o cliente nunca depende só do cliente da IA
        if (r.intencao === 'parar') intencao = 'parar'; // na dúvida, obedece
        else if (!['escolheu', 'humano', 'agora'].includes(intencao) && !(intencao === 'horario' && data && hora) && !(intencao === 'horario' && r.intencao !== 'horario')) {
          // as regras só mandam quando entenderam dia E hora, ou quando a IA não viu horário nenhum; no resto a IA lê melhor ("depois de amanhã umas três da tarde")
          intencao = r.intencao;
          if (intencao === 'horario') {
            const dataIa = r.data && dataValida(r.data) && r.data >= hoje ? r.data : null;
            [data, hora, periodo] = [dataIa, r.hora, r.periodo];
            if (!data && !hora && !periodo) intencao = 'indefinido';
          }
        }
      } catch (erro) {
        log.error('[prospeccao] IA fora do ar, seguindo com as regras fixas:', erro.message);
      }
       // o cliente escreveu mais (ou está digitando/gravando) enquanto a IA pensava: nada foi feito ainda; tudo sai junto, numa resposta só
      if (caixa.cederSeEscrevendo(chatId, numero, texto)) return;
    }
    if (fase === 'escolha' && opcoes.length === 1 && intencao === 'aceitou') [intencao, escolhido] = ['escolheu', 0];
    if (etapaInicial) {
      if (fase === 'pitch' && ['horario', 'agora'].includes(intencao)) p = await gravar(p, { contexto: { ...p.contexto, interesse: true } }); // ouviu a proposta e já fala de horário: topou
      if (await conduzir(p, chatId, { fase, intencao, data, hora, textoIa, hoje, textoOriginal: texto })) return;
    }

    const mudou = p.estado === 'agendado' || !!ctx.mudando;
    if (mudou && p.remarcacoes >= PROSPECCAO.mudancasMax && ['horario', 'escolheu', 'agora'].includes(intencao)) {
      return void (await passarParaEquipe(p, chatId, 'O cliente pediu várias mudanças de horário: uma pessoa deve combinar.'));
    }

    switch (intencao) {
      case 'parar':
        await enviarResposta(p, chatId, MSG.parar, {});
        await encerrar(p, 'pediu-parar', { nota: 'O cliente pediu para não ser mais procurado pelo WhatsApp: não contatar' });
        return;
      case 'semperfil':
        await enviarResposta(p, chatId, 'Perfeito, agradeço a atenção! Desejo muito sucesso para você e para o seu negócio 🙏', {});
        await encerrar(p, 'recusou', { nota: 'O negócio já tem estrutura própria e não é o perfil da Caju: não insistir' });
        return;
      case 'humano':
        await perguntar(p, chatId, `${MSG.honesta} ${CTA_T}`, { fase: 'quando', humano: true });
        await avisarEquipe(p, 'O cliente perguntou se é um robô', T.humanoEquipe);
        return;
      case 'recusa': {
        if ((ctx.recusas ?? 0) >= 1 && p.estado !== 'agendado') {
          await enviarResposta(p, chatId, MSG.despedida, {});
          await encerrar(p, 'recusou', { nota: 'O cliente recusou duas vezes: sem novas tentativas por 30 dias' });
          return;
        }
        if (p.estado === 'agendado') {
          await perguntar(p, chatId, `Sem problema! ${CTA_CURTA_T}`, { fase: 'quando', mudando: true, data: null, hora: null });
          return;
        }
        await perguntar(p, chatId, `${textoIa ? `${frase(textoIa)}${reuniao ? ` ${PITCH_REUNIAO}` : ''}` : variante(MSG.reposicionar)} ${CTA_T}`, { fase: 'quando', recusas: (ctx.recusas ?? 0) + 1 });
        return;
      }
      case 'aceitou':
        await perguntar(p, chatId, variante([`Que ótimo! ${CTA_T}`, `Perfeito, obrigado! ${CTA_T}`]), { fase: 'quando' });
        return;
      case 'ocupado':
        await perguntar(p, chatId, variante(T.ocupado.map((x) => preencher(x, { ctaCurta: CTA_CURTA_T }))), { fase: 'quando', mudando: mudou });
        return;
      case 'pergunta':
        await perguntar(p, chatId, `${textoIa ? `${frase(textoIa)}${reuniao ? ` ${PITCH_REUNIAO}` : ''}` : MSG.explicacao} ${CTA_T}`, { fase: 'quando' });
        return;
      case 'agradeceu':
        if (ctx.agradecido) return;
        await enviarResposta(p, chatId, 'Imagina! Qualquer coisa é só chamar por aqui 😊', { contexto: { ...ctx, agradecido: true } });
        return;
      case 'escolheu': {
        const op = opcoes[escolhido];
        if (op) return void (await avaliar(p, chatId, op.data, op.hora, hoje, { mudou }));
        break;
      }
      case 'agora':
        return void (await avaliarAgora(p, chatId, hoje, { mudou }));
      case 'horario': {
        if (invalida) return void (await perguntar(p, chatId, 'Hmm, essa data não existe 🤔 Pode me dizer de novo o dia?', {}));
        const dia = data ?? ctx.data ?? null;
        const h = hora ?? ctx.hora ?? null;
        if (dia && h) {
          if (+localParaUtc(dia, h) < agora() + minutos(PROSPECCAO.antecedenciaMin)) return void (await avaliarAgora(p, chatId, hoje, { mudou })); // pediu um horário que já passou ou é logo ali
          return void (await avaliar(p, chatId, dia, h, hoje, { mudou }));
        }
        if (periodo && ['manha', 'tarde'].includes(periodo)) {
          const livres = await janelasDe(p);
          const alvo = dia ?? livres.find((j) => janelasDoPeriodo(livres, j.data, periodo).length)?.data ?? null;
          const jan = alvo ? janelasDoPeriodo(livres, alvo, periodo) : [];
          if (jan.length) return void (await oferecer(p, chatId, jan, hoje, `${diaFalado(alvo, hoje)} ${periodo === 'manha' ? 'de manhã' : 'à tarde'} dá certo 🙂`));
        }
        if (dia) return void (await perguntar(p, chatId, variante(T.pedirHora.map((x) => preencher(x, { dia: diaFalado(dia, hoje) }))), { fase: 'quando', data: dia, hora: null }));
        if (h) return void (await perguntar(p, chatId, `Certo, às ${horaFalada(h)}! Para qual dia seria?`, { fase: 'quando', data: null, hora: h }));
        break;
      }
      default:
        break;
    }

    // não entendi (ou a IA só puxou conversa): tenta de novo e, se continuar, passa para uma pessoa
    const erros = (ctx.erros ?? 0) + 1;
    if (erros >= 3 || (erros >= 2 && !textoIa)) return void (await passarParaEquipe(p, chatId, 'O atendimento automático não entendeu o que o cliente quis dizer.'));
    const fala = textoIa ? `${frase(textoIa)} ${CTA_T}` : T.naoEntendi;
    if (p.estado === 'agendado') await enviarResposta(p, chatId, 'Está combinado ✅ Se precisar mudar o horário, é só me dizer o novo dia e horário.', { contexto: { ...ctx, chatId, erros } });
    else await perguntar(p, chatId, fala, { fase: 'quando', erros });
  }

  const caixa = criarCaixaDeEntrada({ nome: 'prospeccao', whatsapp, processar: atender, aceita, agora, agendar, sortear, log });

  // ───────── 5. ciclo em segundo plano ─────────
  async function recarregarIndice() {
    for (const p of await repo.listarProspeccoesDesde(new Date(agora() - REABRE_MS))) lembrar(p);
  }

  /** Um passo: faz o que está na hora (abrir conversas, mandar lembretes, encerrar o que travou). Devolve quantas ações fez. */
  async function tique() {
    if (rodando || !ativo) return 0;
    rodando = true;
    let feitas = 0;
    try {
      await recarregarIndice();
      const devidas = await repo.listarProspeccoesDevidas({ agora: relogio(), limite: 20 });
      for (const p of devidas) {
        try {
          if (p.estado === 'enviando') await encerrar(p, 'falha-envio', { nota: 'O envio da mensagem travou: o atendimento automático parou' });
          else if (p.estado === 'abertura-pendente') await abrir(p);
          else if (p.estado === 'agendado') await encerrar(p, 'agendado');
          else await lembrarCliente(p);
          feitas += 1;
        } catch (erro) {
          log.error(`[prospeccao] falha ao tratar ${p.id}:`, erro.message);
        }
      }
    } catch (erro) {
      log.error('[prospeccao] falha no ciclo:', erro.message);
    } finally {
      rodando = false;
    }
    return feitas;
  }

  // ───────── painel (aba Suporte) ─────────
  const chaveDoChat = (chatId) => {
    const numero = /^(\d{5,20})-s$/.exec(String(chatId))?.[1];
    return numero ? chaveZap(numero) : '';
  };
  const ROTULOS = { 'abertura-pendente': 'Vai mandar a mensagem de retorno', enviando: 'Enviando', aguardando: 'Esperando o cliente responder', conversando: 'Combinando o horário', agendado: T.rotuloMarcado };

  /** O que o cabeçalho da conversa mostra: está em prospecção automática? (nada sensível: só o estado) */
  async function porConversa(chatId) {
    const chave = chaveDoChat(chatId);
    const e = chave ? indice.get(chave) : null;
    if (!e || e.estado === 'encerrado') return null;
    return { estado: e.estado, rotulo: ROTULOS[e.estado] ?? 'Em andamento' };
  }

  /** "Assumir": a pessoa da equipe para o automático nesta conversa. */
  async function assumir(ator, chatId) {
    const chave = chaveDoChat(chatId);
    const p = chave ? await repo.prospeccaoAtiva(chave) : null;
    if (!p) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Esta conversa não está em atendimento automático.');
    await encerrar(p, 'equipe-assumiu', { nota: `${ator.nome} assumiu a conversa: o atendimento automático parou` });
    return { ok: true };
  }

  function ligar() {
    whatsapp.aoReceber(caixa.receber);
    whatsapp.aoLer(aoLeitura);
  }

  return {
    ligar,
    iniciar(intervaloMs = TIQUE_MS) {
      if (timer || !ativo) return;
      recarregarIndice().catch((e) => log.error('[prospeccao] não consegui carregar as conversas:', e.message));
      timer = setInterval(() => tique(), intervaloMs);
      timer.unref?.();
    },
    parar() {
      if (timer) clearInterval(timer);
      timer = null;
    },
    tique,
    recarregarIndice,
    aoLigacaoPerdida,
    iniciarDoSdr,
    motivoParaNaoChamar,
    aoLeitura,
    receber: caixa.receber,
    aguardar: caixa.aguardar,
    porConversa,
    assumir,
    ativo,
  };
}
