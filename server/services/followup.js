// Follow-up automático da SDR IA depois de uma reunião SEM venda ("Não vendeu" no painel). Por WhatsApp, a SDR IA:
//  1. pergunta, com franqueza, o que ficou pesando na decisão (e já se apresenta como assistente virtual);
//  2. responde a objeção (preço, momento, sócio, outra opção, dúvida) com empatia e leva a UM próximo passo:
//     um DIA PARA FECHAR (vira "venda agendada" no painel) ou uma NOVA CONVERSA com a equipe (vira retorno no CRM);
//  3. guarda o que o cliente disse (`motivo_cliente`) para a equipe ver na aba Reuniões.
//
// Quem decide o quê (igual à prospecção):
//  · A IA (Claude) só LÊ a resposta e ESCREVE o trecho persuasivo. Registrar o dia de fechar, marcar o retorno e decidir parar é este código.
//  · Sem IA (sem chave, teto do dia, fora do ar) a conversa segue com frases prontas e as regras de `conversa-followup.js`.
//  · "Pare", "não me mande mais", ameaça de denúncia: obedecidos por REGRA FIXA, mesmo que a IA não perceba; o número fica bloqueado para
//    sempre (`numeroBloqueado` lê esta tabela também: vale para toda prospecção). Quem diz "sem interesse" é abordado UMA vez de novo;
//    a segunda vez encerra por 30 dias.
//  · Quando perguntam se é robô, a resposta é honesta; o texto nunca diz que é uma pessoa.
//
// Limites (de propósito, para não virar assédio nem derrubar o número): 1ª mensagem 2 h depois do resultado e só entre 08:00 e 20:00;
// no máximo 3 lembretes, espaçados (24 h, 48 h, 96 h); a conversa acaba em 10 dias; teto de conversas novas por dia; a equipe pode assumir
// (para o automático na hora); nunca com quem tem reunião marcada (o atendimento de remarcação cuida) nem com quem pediu para parar.
import { formatarTelefone } from '../../shared/ligacao.js';
import { FOLLOWUP, rotuloMotivoCliente } from '../../shared/resultados.js';
import { chaveZap } from '../../shared/zap.js';
import { criarCaixaDeEntrada } from '../lib/caixa-de-entrada.js';
import { interpretarFollowup } from '../lib/conversa-followup.js';
import { ErroHttp } from '../lib/erros.js';
import { dataValida, formatarSP, hojeSP, horaSP, localParaUtc, somarDias } from '../lib/tempo.js';
import { emailAvisoProspeccao } from '../mailer/modelos.js';
import { diaFalado, horaFalada, primeiroNomeSeguro } from './atendimento-remarcar.js';
import { textoSeguro } from './prospeccao-ia.js';

const AUTOR = 'Follow-up automático (WhatsApp)';
const TIQUE_MS = 15_000;
const ESPACO_ENTRE_ABERTURAS_MS = 30_000;
const ATRASO_JITTER_MS = 600_000; // a 1ª mensagem sai com até 10 min de folga (nunca todas na mesma hora)
const HUMANO_JANELA = 2_000;
const MAX_ENVIO_TENTATIVAS = 4;
const ESPERA_FINAL_H = 48; // depois do último lembrete, espera mais isto e encerra
const RETORNO_DIAS = 14;
const RETORNO_ANTECEDENCIA_MIN = 30;
const SEM_WHATSAPP = 'SEM_WHATSAPP';

const minutos = (n) => n * 60_000;
const horas = (n) => n * 3_600_000;
const frase = (texto) => (/[.!…]$/.test(texto) ? texto : `${texto}.`);

export const PERGUNTA_MOTIVO = 'Pode falar com sinceridade: o que ficou pesando para você ainda não seguir com a gente?';
export const PERGUNTA_PROXIMA = 'Qual dia fica bom para a gente fechar? Se preferir conversar mais uma vez com a equipe antes, me diga o dia e o horário.';
const MENSAGENS = {
  abertura: (nome) => `Oi${nome ? `, ${nome}` : ''}! Aqui é o assistente virtual da Caju 🙂 Foi um prazer a nossa conversa de hoje. ${PERGUNTA_MOTIVO} Isso me ajuda a ver como posso te ajudar.`,
  lembretes: [
    (nome) => `Oi${nome ? `, ${nome}` : ''}! Passando para saber se ficou alguma dúvida sobre a nossa conversa. Me conta o que está pesando na decisão que eu vejo como te ajudar.`,
    (nome) => `${nome ? `${nome}, s` : 'S'}ei que a rotina é corrida! Se preferir, me diz só uma palavra sobre o que te travou (preço, momento, dúvida…) e eu vejo como posso ajudar.`,
    () => 'Essa é a minha última mensagem por aqui, não quero incomodar! Se quiser retomar a conversa, é só me chamar. Se preferir que eu não escreva mais, é só avisar.',
  ],
  parar: 'Entendido! Peço desculpas pelo incômodo e não vou mais te procurar por aqui. Desejo muito sucesso no seu negócio! 🙏',
  despedida: 'Tudo bem, respeito a sua decisão! Se mudar de ideia, é só me chamar por aqui. Muito sucesso para você! 🙏',
  honesta: 'Sou o assistente virtual da Caju: cuido do acompanhamento depois das reuniões 🙂 Quem conversou com você e cuida da sua proposta é uma pessoa da nossa equipe, e eu já avisei que você quer falar com ela.',
  equipe: 'Vou pedir para alguém da nossa equipe te chamar por aqui, tudo bem? Obrigado pela paciência! 🙂',
  explicacao: 'Somos a Caju Consultoria: ajudamos pequenos negócios a vender mais, com estratégia personalizada, inteligência artificial no dia a dia e uma estrutura própria de tráfego pago. A nossa equipe pode detalhar qualquer ponto que ficou em aberto.',
  naoEntendi: 'Desculpa, não entendi direito 😅 Pode me contar, com outras palavras, o que está pesando na decisão?',
  porMotivo: {
    preco: 'Entendo, e faz sentido olhar o investimento com cuidado! O objetivo é que a solução ajude o seu negócio a vender mais, e dá para conversar com a nossa equipe para achar o formato que faça mais sentido para você.',
    momento: 'Faz sentido, cada negócio tem o seu momento! Se quiser, a gente deixa combinado um dia para retomar, sem pressa e sem compromisso.',
    socio: 'Claro, uma decisão assim é melhor tomada em conjunto! Se ajudar, a nossa equipe pode conversar com todos os envolvidos para tirar qualquer dúvida.',
    concorrente: 'Que bom que você está avaliando com cuidado! Vale comparar o que cada proposta entrega de verdade para o seu negócio, e a nossa equipe fica à disposição para esclarecer o que precisar.',
    duvida: 'Obrigado por contar! Ficar com dúvida é normal, e a nossa equipe esclarece tudo com calma para você decidir com segurança.',
    outro: 'Obrigado por me contar, isso ajuda muito!',
  },
};

export function criarFollowup({ repo, whatsapp, crm, mailer, config, relogio = () => new Date(), log = console, ia = null, conhecimento = null, resultados, agendar = (fn, ms) => setTimeout(fn, ms).unref?.() ?? 0, sortear = Math.random }) {
  const cfg = config.followup ?? { ativo: false, iaPorDia: 0, conversasPorDia: 30 };
  const ativo = cfg.ativo !== false;
  const indice = new Map(); // chave → { id, estado } (o que a caixa de entrada consulta, de forma síncrona)
  const respostas = new Map(); // chatId → instantes das respostas da última hora
  const iaDoDia = { dia: '', n: 0 };
  let ultimaAberturaMs = 0;
  let timer = null;
  let rodando = false;

  const agora = () => relogio().getTime();
  const sorteio = (min, max) => min + Math.floor(sortear() * (max - min + 1));
  const horaAgora = () => formatarSP(relogio(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const lembrar = (f) => indice.set(f.chave, { id: f.id, estado: f.estado });
  const bloqueioDesde = () => new Date(agora() - FOLLOWUP.recusaBloqueioDias * 86_400_000);
  const conhecimentoDaIa = async () => {
    try {
      return (await conhecimento?.paraPrompt?.()) ?? '';
    } catch (erro) {
      log.error('[followup] não consegui ler o conhecimento da IA:', erro.message);
      return '';
    }
  };

  async function gravar(f, campos) {
    const novo = await repo.atualizarFollowup(f.id, campos);
    if (novo) lembrar(novo);
    return novo ?? f;
  }

  async function anotar(f, texto) {
    if (!f.lead_id) return;
    try {
      await crm.anotarPara(f.lead_id, AUTOR, texto);
    } catch (erro) {
      log.error('[followup] não consegui anotar no CRM:', erro.message);
    }
  }

  async function avisarEquipe(f, titulo, texto) {
    try {
      await mailer.enviar({ para: f.responsavel_email, ...emailAvisoProspeccao({ titulo, texto, nome: f.nome, numero: formatarTelefone(f.numero.slice(2)) }), chaveIdempotencia: `followup-${f.id}-${titulo.replace(/\W+/g, '').slice(0, 24)}-${Math.floor(agora() / 60_000)}` });
    } catch (erro) {
      log.error('[followup] não consegui avisar por e-mail:', erro.message);
    }
  }

  async function encerrar(f, motivo, { nota = null } = {}) {
    const novo = await gravar(f, { estado: 'encerrado', motivo_fim: motivo, proximo_em: null });
    if (nota) await anotar(f, nota);
    return novo;
  }

  const temReuniaoFutura = async (chave) => (await repo.listarAgendamentos({ filtro: 'proximos', agora: relogio(), limite: 500 })).some((a) => chaveZap(a.whatsapp) === chave);

  const dentroDoHorarioDeEnvio = (d = relogio()) => horaSP(d) >= FOLLOWUP.envioInicioH && horaSP(d) < FOLLOWUP.envioFimH;
  /** Primeiro instante em que podemos escrever por iniciativa nossa: o próprio `ms`, ou 08:00 (com folga) do próximo período permitido. */
  function proximoEnvioPermitido(ms) {
    const d = new Date(ms);
    if (dentroDoHorarioDeEnvio(d)) return ms;
    const dia = horaSP(d) < FOLLOWUP.envioInicioH ? hojeSP(d) : somarDias(hojeSP(d), 1);
    return +localParaUtc(dia, `${String(FOLLOWUP.envioInicioH).padStart(2, '0')}:00`) + sorteio(0, ATRASO_JITTER_MS);
  }

  function iaDisponivel() {
    if (!ia?.followup || cfg.iaPorDia <= 0) return false;
    const dia = hojeSP(relogio());
    if (iaDoDia.dia !== dia) Object.assign(iaDoDia, { dia, n: 0 });
    return iaDoDia.n < cfg.iaPorDia;
  }

  /** Número que o WhatsApp recebe (55 + DDD + 9 + 8 dígitos) ou null: telefone fixo não tem WhatsApp. */
  function numeroDoCliente(whatsappDoCliente) {
    const d = String(whatsappDoCliente ?? '').replace(/\D/g, '');
    const completo = /^\d{2}9\d{8}$/.test(d) ? `55${d}` : d;
    return /^55\d{2}9\d{8}$/.test(completo) ? completo : null;
  }

  // ───────── 1. começar (quando a equipe diz "Não vendeu") ─────────
  /**
   * Põe o follow-up na fila. Devolve { criado, motivo }: `motivo` explica por que NÃO começou (a tela mostra para a equipe). Nunca lança.
   * `agendamento` = a reunião ({ id, nome, empresa, whatsapp }).
   */
  async function iniciar({ agendamento, leadId = null, responsavel }) {
    try {
      if (!ativo) return { criado: false, motivo: 'desligado' };
      const numero = numeroDoCliente(agendamento.whatsapp);
      if (!numero) return { criado: false, motivo: 'sem-whatsapp' };
      const chave = chaveZap(numero);
      if (await repo.numeroBloqueado(chave, bloqueioDesde())) return { criado: false, motivo: 'pediu-parar' };
      if ((await repo.prospeccaoAtiva(chave)) || (await repo.followupAtivo(chave))) return { criado: false, motivo: 'em-atendimento' };
      if (await temReuniaoFutura(chave)) return { criado: false, motivo: 'reuniao-marcada' };
      const hoje0 = new Date(+localParaUtc(hojeSP(relogio()), '00:00'));
      if ((await repo.contarFollowupsDesde(hoje0)) >= cfg.conversasPorDia) return { criado: false, motivo: 'teto' };
      const f = await repo.criarFollowup({
        chave,
        numero,
        agendamentoId: agendamento.id,
        leadId,
        nome: String(agendamento.nome ?? '').slice(0, 120),
        responsavel,
        proximoEm: proximoEnvioPermitido(agora() + minutos(FOLLOWUP.primeiraEsperaMin) + sorteio(0, ATRASO_JITTER_MS)),
        contexto: { fase: 'motivo', recusas: 0 },
      });
      if (!f) return { criado: false, motivo: 'em-atendimento' };
      lembrar(f);
      await anotar(f, 'Reunião sem venda: a SDR IA vai fazer o follow-up pelo WhatsApp para entender o motivo e retomar a conversa');
      return { criado: true, motivo: null };
    } catch (erro) {
      log.error('[followup] iniciar:', erro.message);
      return { criado: false, motivo: 'erro' };
    }
  }

  /** O resultado da reunião mudou (vendeu, venda agendada…) ou o cliente fechou por outro caminho: o follow-up para na hora. */
  async function encerrarDoNumero(whatsappDoCliente, motivo) {
    try {
      const numero = numeroDoCliente(whatsappDoCliente);
      const f = numero ? await repo.followupAtivo(chaveZap(numero)) : null;
      if (f) await encerrar(f, motivo);
    } catch (erro) {
      log.error('[followup] encerrarDoNumero:', erro.message);
    }
  }

  // ───────── 2. primeira mensagem ─────────
  async function abrir(f0) {
    if (agora() - ultimaAberturaMs < ESPACO_ENTRE_ABERTURAS_MS) return; // uma de cada vez, com folga (protege o número contra bloqueio)
    const f = await repo.reservarFollowup(f0.id, ['pendente'], 'enviando');
    if (!f) return;
    const voltar = (ms, campos = {}) => gravar(f, { estado: 'pendente', proximo_em: new Date(agora() + ms).toISOString(), ...campos });
    if (!dentroDoHorarioDeEnvio()) return void (await voltar(Math.max(60_000, proximoEnvioPermitido(agora()) - agora())));
    if (await repo.numeroBloqueado(f.chave, bloqueioDesde())) return void (await encerrar(f, 'pediu-parar'));
    if (await temReuniaoFutura(f.chave)) return void (await encerrar(f, 'reuniao-marcada'));
    if (whatsapp.estado().estado !== 'conectado') {
      if (f.tentativas_envio + 1 >= MAX_ENVIO_TENTATIVAS) await encerrar(f, 'falha-envio', { nota: 'Não consegui mandar o follow-up: o WhatsApp estava desconectado' });
      else await voltar(minutos(5), { tentativas_envio: f.tentativas_envio + 1 });
      return;
    }
    try {
      ultimaAberturaMs = agora();
      const r = await whatsapp.iniciarConversa(f.numero, MENSAGENS.abertura(primeiroNomeSeguro(f.nome)), { auto: true });
      await gravar(f, {
        estado: 'aguardando',
        msgs_bot: 1,
        ultima_nossa_msg: r.msgId,
        ultima_nossa_em: new Date(agora()).toISOString(),
        proximo_em: new Date(proximoEnvioPermitido(agora() + horas(FOLLOWUP.intervalosH[0]))).toISOString(),
        contexto: { ...f.contexto, chatId: r.chatId, fase: 'motivo' },
      });
      await anotar(f, 'Mandou o follow-up pelo WhatsApp: perguntou o que pesou na decisão');
    } catch (erro) {
      if (erro instanceof ErroHttp && erro.codigo === SEM_WHATSAPP) await encerrar(f, 'sem-whatsapp', { nota: 'Este número não tem WhatsApp: o follow-up não foi enviado' });
      else if (f.tentativas_envio + 1 >= MAX_ENVIO_TENTATIVAS) await encerrar(f, 'falha-envio', { nota: 'Não consegui mandar o follow-up pelo WhatsApp' });
      else await voltar(erro instanceof ErroHttp && erro.status === 429 ? 60_000 : minutos(3), { tentativas_envio: f.tentativas_envio + 1 });
      log.error(`[followup] abertura não saiu (${erro.codigo ?? 'erro'}): ${erro.message}`);
    }
  }

  // ───────── 3. lembretes ─────────
  /** A equipe escreveu na conversa depois da nossa última mensagem? Então ela assumiu: o automático para. */
  function equipeAssumiu(f, conv) {
    const i = conv.mensagens.findIndex((m) => m.id === f.ultima_nossa_msg);
    const depois = i >= 0 ? conv.mensagens.slice(i + 1) : conv.mensagens.filter((m) => m.em > new Date(f.ultima_nossa_em ?? 0).getTime() + HUMANO_JANELA);
    return depois.some((m) => m.deMim && !m.auto);
  }
  const conversaDe = (chatId) => {
    try {
      return chatId ? whatsapp.conversa(chatId) : null;
    } catch {
      return null;
    }
  };
  const enviarNossa = async (f, chatId, texto) => (chatId ? await whatsapp.responder(chatId, texto) : await whatsapp.iniciarConversa(f.numero, texto, { auto: true })).msgId;

  async function lembrarCliente(f0) {
    const anterior = f0.estado;
    const f = await repo.reservarFollowup(f0.id, ['aguardando', 'conversando'], 'enviando');
    if (!f) return;
    // Devolve ao estado de antes SÓ se ainda está "enviando": se o cliente respondeu no meio e a conversa andou, isso vale mais.
    const voltar = async (campos) => {
      await repo.reservarFollowup(f.id, ['enviando'], anterior);
      return gravar(f, campos);
    };
    const chatId = f.contexto?.chatId ?? null;
    if (chatId && caixa.pendente(chatId)) return void (await voltar({ proximo_em: new Date(agora() + 20_000).toISOString() })); // o cliente acabou de escrever: a resposta dele vem primeiro
    const clienteMs = f.ultima_cliente_em ? new Date(f.ultima_cliente_em).getTime() : 0;
    if (clienteMs > (f.ultima_nossa_em ? new Date(f.ultima_nossa_em).getTime() : 0)) return void (await voltar({ proximo_em: null }));
    if (agora() - new Date(f.criado_em).getTime() > FOLLOWUP.vidaMaxDias * 86_400_000) return void (await encerrar(f, 'expirou', { nota: 'Sem desfecho em 10 dias: o follow-up automático parou' }));
    if (f.toques >= FOLLOWUP.intervalosH.length) return void (await encerrar(f, 'sem-resposta', { nota: 'O cliente não respondeu ao follow-up: a SDR IA parou (a equipe pode retomar pelo Suporte)' }));
    if (!dentroDoHorarioDeEnvio()) return void (await voltar({ proximo_em: new Date(proximoEnvioPermitido(agora())).toISOString() }));
    if (whatsapp.estado().estado !== 'conectado') return void (await voltar({ proximo_em: new Date(agora() + minutos(5)).toISOString() }));
    const conv = conversaDe(chatId);
    if (conv && equipeAssumiu(f, conv)) return void (await encerrar(f, 'equipe-assumiu'));
    if ((await repo.numeroBloqueado(f.chave, bloqueioDesde())) || (await temReuniaoFutura(f.chave))) return void (await encerrar(f, 'reuniao-marcada'));

    const toque = f.toques + 1;
    const nome = primeiroNomeSeguro(f.nome);
    try {
      const msgId = await enviarNossa(f, chatId, MENSAGENS.lembretes[Math.min(toque, MENSAGENS.lembretes.length) - 1](nome));
      const espera = FOLLOWUP.intervalosH[toque] ?? ESPERA_FINAL_H;
      await voltar({ toques: toque, msgs_bot: f.msgs_bot + 1, ultima_nossa_msg: msgId, ultima_nossa_em: new Date(agora()).toISOString(), proximo_em: new Date(proximoEnvioPermitido(agora() + horas(espera))).toISOString() });
      await anotar(f, `Lembrete ${toque} de ${FOLLOWUP.intervalosH.length} do follow-up enviado pelo WhatsApp (o cliente ainda não respondeu)`);
    } catch (erro) {
      log.error('[followup] lembrete não saiu:', erro.message);
      await voltar({ tentativas_envio: f.tentativas_envio + 1, proximo_em: new Date(agora() + minutos(5)).toISOString() });
    }
  }

  // ───────── 4. o cliente respondeu ─────────
  const aceita = ({ numero }) => {
    if (!ativo) return false;
    const e = indice.get(chaveZap(numero));
    return !!e && e.estado !== 'encerrado' && e.estado !== 'pendente';
  };

  async function enviarResposta(f, chatId, texto, campos) {
    const msgId = await enviarNossa(f, chatId, texto);
    respostas.set(chatId, [...(respostas.get(chatId) ?? []).filter((x) => x > agora() - horas(1)), agora()]);
    return gravar(f, { ...campos, msgs_bot: f.msgs_bot + 1, ultima_nossa_msg: msgId, ultima_nossa_em: new Date(agora()).toISOString() });
  }
  /** Depois de cada resposta nossa o cliente tem a espera normal para responder antes do próximo lembrete. */
  const proximoLembrete = () => new Date(proximoEnvioPermitido(agora() + horas(FOLLOWUP.intervalosH[0]))).toISOString();
  const perguntar = (f, chatId, texto, contexto) => enviarResposta(f, chatId, texto, { estado: 'conversando', proximo_em: proximoLembrete(), contexto: { ...f.contexto, chatId, ...contexto } });

  async function passarParaEquipe(f, chatId, razao, { falar = true } = {}) {
    if (falar) {
      try {
        await enviarNossa(f, chatId, MENSAGENS.equipe);
      } catch (erro) {
        log.error('[followup] aviso ao cliente não saiu:', erro.message);
      }
    }
    await encerrar(f, 'passou-para-equipe', { nota: razao });
    await avisarEquipe(f, 'Cliente do follow-up precisa de você', razao);
  }

  /** O cliente disse o dia em que fecha: vira "venda agendada" (a equipe é avisada no dia). */
  async function fecharComData(f, chatId, data, hoje) {
    if (data < hoje || data > somarDias(hoje, FOLLOWUP.diasParaFechar)) {
      return void (await perguntar(f, chatId, 'Consigo deixar combinado para os próximos dois meses 🙂 Qual dia fica bom para fecharmos?', { fase: 'fechar' }));
    }
    try {
      if (!f.agendamento_id) throw new Error('reunião não encontrada');
      await resultados.agendarVendaPeloCliente({ agendamentoId: f.agendamento_id, fechamentoEm: data, nome: AUTOR });
    } catch (erro) {
      log.error('[followup] não consegui agendar a venda:', erro.message);
      return void (await passarParaEquipe(f, chatId, `O cliente quer fechar ${diaFalado(data, hoje)}, mas o sistema não conseguiu registrar sozinho (${erro.message}). Registre a venda agendada manualmente.`));
    }
    const quando = diaFalado(data, hoje);
    await enviarResposta(f, chatId, `Perfeito! Deixei combinado: vamos fechar ${quando} ✅ Nesse dia eu te chamo por aqui para finalizar tudo. Se precisar mudar, é só me avisar!`, {});
    await encerrar(f, 'venda-agendada', { nota: `O cliente combinou fechar ${quando}: venda agendada` });
    await avisarEquipe(f, 'Cliente combinou o dia de fechar', `${f.nome || 'O cliente'} combinou fechar ${quando}. Ele já aparece em "Vendas agendadas" na aba Reuniões.`);
  }

  /** O cliente quer falar de novo: marca o retorno no CRM para quem registrou a reunião. */
  async function marcarConversa(f, chatId, data, hora, hoje) {
    const instante = +localParaUtc(data, hora);
    const hh = Number(hora.slice(0, 2));
    if (hh < FOLLOWUP.retornoInicioH || hh >= FOLLOWUP.retornoFimH || data > somarDias(hoje, RETORNO_DIAS) || instante < agora() + minutos(RETORNO_ANTECEDENCIA_MIN)) {
      return void (await perguntar(f, chatId, `Esse horário não consigo 😅 Atendemos das 9h às 18h, nos próximos dias. Qual dia e horário ficam bons?`, { fase: 'retorno', data: null, hora: null }));
    }
    try {
      if (!f.lead_id) throw new Error('cliente não encontrado no CRM');
      await crm.marcarRetorno({ email: f.responsavel_email, nome: AUTOR, automatico: true }, f.lead_id, { data, hora, nota: 'Nova conversa combinada pelo WhatsApp no follow-up depois da reunião' });
    } catch (erro) {
      log.error('[followup] não consegui marcar o retorno:', erro.message);
      return void (await passarParaEquipe(f, chatId, `O cliente quer conversar de novo ${diaFalado(data, hoje)} às ${horaFalada(hora)}, mas o sistema não conseguiu marcar sozinho (${erro.message}). Marque o retorno manualmente.`));
    }
    const quando = `${diaFalado(data, hoje)} às ${horaFalada(hora)}`;
    await enviarResposta(f, chatId, `Fechado! Alguém da nossa equipe vai falar com você ${quando} ✅ Qualquer imprevisto, me chama por aqui!`, {});
    await encerrar(f, 'retorno-marcado', { nota: `O cliente combinou uma nova conversa ${quando}: retorno marcado no CRM` });
    await avisarEquipe(f, 'Nova conversa combinada pelo WhatsApp', `${f.nome || 'O cliente'} combinou uma nova conversa ${quando}. O retorno já está no CRM.`);
  }

  async function registrarMotivo(f, motivo) {
    if (!f.agendamento_id || !motivo) return;
    try {
      await resultados.registrarMotivoCliente({ agendamentoId: f.agendamento_id, motivo });
    } catch (erro) {
      log.error('[followup] não consegui guardar o motivo do cliente:', erro.message);
    }
  }

  /** Uma rodada completa (já na fila da conversa, depois da espera de 3 a 5 s). */
  async function atender(chatId, numero, texto) {
    const chave = chaveZap(numero);
    let f = await repo.followupAtivo(chave);
    if (!f || f.estado === 'pendente') return;
    const t = agora();
    if (await temReuniaoFutura(chave)) return void (await encerrar(f, 'reuniao-marcada')); // daqui em diante é o atendimento de remarcação (ele responde sozinho)
    const conv = conversaDe(chatId);
    if (!conv) return;
    if (equipeAssumiu(f, conv)) return void (await encerrar(f, 'equipe-assumiu', { nota: 'Uma pessoa da equipe assumiu a conversa: o follow-up automático parou' }));
    f = await gravar(f, { estado: 'conversando', ultima_cliente_em: new Date(t).toISOString(), toques: 0, proximo_em: proximoLembrete(), contexto: { ...f.contexto, chatId } });
    if ((respostas.get(chatId) ?? []).filter((x) => x > t - horas(1)).length >= FOLLOWUP.botPorHora || f.msgs_bot >= FOLLOWUP.botPorConversa) {
      return void (await passarParaEquipe(f, chatId, 'A conversa passou do limite de mensagens automáticas: uma pessoa precisa continuar.', { falar: false }));
    }

    const ctx = f.contexto ?? {};
    const hoje = hojeSP(relogio());
    const fase = ctx.fase ?? 'motivo';
    let r = interpretarFollowup(texto, { hoje, fase });
    let textoIa = null;
    if (iaDisponivel() && r.intencao !== 'parar') {
      try {
        iaDoDia.n += 1;
        const x = await ia.followup({ hoje, hora: horaAgora(), empresa: '', fase, historico: historicoAteAqui(conv), mensagem: texto, conhecimento: await conhecimentoDaIa() });
        textoIa = textoSeguro(x.texto);
        if (x.intencao === 'parar') r = { ...r, intencao: 'parar' }; // na dúvida, obedece
        else if (x.intencao !== 'indefinido' && r.intencao !== 'humano') {
          // as regras só mandam quando entenderam o dia (e a hora, numa conversa); no resto a IA lê melhor ("depois de amanhã de manhã")
          const regrasCompletas = (r.intencao === 'fechar' && r.data) || (r.intencao === 'conversar' && r.data && r.hora);
          if (!regrasCompletas) {
            const dataIa = x.data && dataValida(x.data) && x.data >= hoje ? x.data : null;
            r = { ...r, intencao: x.intencao, motivo: x.motivo ?? r.motivo, data: dataIa ?? r.data, hora: x.hora ?? r.hora, periodo: x.periodo ?? r.periodo };
          }
        }
      } catch (erro) {
        log.error('[followup] IA fora do ar, seguindo com as regras fixas:', erro.message);
      }
       // o cliente escreveu mais (ou está digitando/gravando) enquanto a IA pensava: nada foi feito ainda; tudo sai junto, numa resposta só
      if (caixa.cederSeEscrevendo(chatId, numero, texto)) return;
    }

    switch (r.intencao) {
      case 'parar':
        await enviarResposta(f, chatId, MENSAGENS.parar, {});
        await encerrar(f, 'pediu-parar', { nota: 'O cliente pediu para não ser mais procurado pelo WhatsApp: não contatar' });
        return;
      case 'humano':
        await perguntar(f, chatId, `${MENSAGENS.honesta} ${fase === 'motivo' ? PERGUNTA_MOTIVO : PERGUNTA_PROXIMA}`, {});
        await avisarEquipe(f, 'O cliente perguntou se é um robô', 'O follow-up automático respondeu com a verdade (assistente virtual) e segue a conversa. Entre pelo Suporte se preferir assumir.');
        return;
      case 'sem-interesse': {
        if ((ctx.recusas ?? 0) >= 1) {
          await registrarMotivo(f, 'sem-interesse');
          await enviarResposta(f, chatId, MENSAGENS.despedida, {});
          await encerrar(f, 'recusou', { nota: 'O cliente não quer seguir: sem novas tentativas por 30 dias' });
          return;
        }
        await perguntar(f, chatId, `${textoIa ? frase(textoIa) : 'Entendo, e agradeço a sinceridade!'} Só para eu aprender e poder ajudar melhor: o que pesou mais na decisão?`, { fase: 'motivo', recusas: (ctx.recusas ?? 0) + 1 });
        return;
      }
      case 'motivo': {
        const motivo = r.motivo ?? 'outro';
        await registrarMotivo(f, motivo);
        await anotar(f, `O cliente contou o que pesou: ${rotuloMotivoCliente(motivo)}`);
        await perguntar(f, chatId, `${frase(textoIa ?? MENSAGENS.porMotivo[motivo] ?? MENSAGENS.porMotivo.outro)} ${PERGUNTA_PROXIMA}`, { fase: 'proxima', motivo });
        return;
      }
      case 'fechar':
        if (r.data) return void (await fecharComData(f, chatId, r.data, hoje));
        await perguntar(f, chatId, `${textoIa ? `${frase(textoIa)} ` : 'Que ótimo! '}Qual dia fica bom para a gente fechar?`, { fase: 'fechar' });
        return;
      case 'conversar': {
        if (r.data && r.hora) return void (await marcarConversa(f, chatId, r.data, r.hora, hoje));
        if (r.data) return void (await perguntar(f, chatId, `Certo, ${diaFalado(r.data, hoje)}! Que horas ficam melhores? Atendemos das 9h às 18h.`, { fase: 'retorno', data: r.data, hora: null }));
        if (r.hora) return void (await perguntar(f, chatId, `Certo, às ${horaFalada(r.hora)}! Para qual dia seria?`, { fase: 'retorno', data: ctx.data ?? null, hora: r.hora }));
        await perguntar(f, chatId, 'Combinado! Qual dia e horário ficam melhores para a nova conversa? Atendemos das 9h às 18h.', { fase: 'retorno', data: null, hora: null });
        return;
      }
      case 'horario': {
        if (r.invalida) return void (await perguntar(f, chatId, 'Hmm, essa data não existe 🤔 Pode me dizer de novo o dia?', {}));
        if (fase === 'retorno') {
          const data = r.data ?? ctx.data ?? null;
          const hora = r.hora ?? ctx.hora ?? null;
          if (data && hora) return void (await marcarConversa(f, chatId, data, hora, hoje));
        }
        break;
      }
      case 'sim':
        if (fase === 'proxima') return void (await perguntar(f, chatId, 'Que ótimo! Qual dia fica bom para a gente fechar?', { fase: 'fechar' }));
        break;
      case 'pergunta':
        await perguntar(f, chatId, `${textoIa ? frase(textoIa) : MENSAGENS.explicacao} ${fase === 'motivo' ? PERGUNTA_MOTIVO : PERGUNTA_PROXIMA}`, {});
        return;
      case 'agradeceu':
        if (ctx.agradecido) return;
        await enviarResposta(f, chatId, 'Imagina! Qualquer coisa é só chamar por aqui 😊', { contexto: { ...ctx, chatId, agradecido: true } });
        return;
      default:
        break;
    }

    // não entendi (ou a IA só puxou conversa): tenta de novo e, se continuar, passa para uma pessoa
    const erros = (ctx.erros ?? 0) + 1;
    if (erros >= 3 || (erros >= 2 && !textoIa)) return void (await passarParaEquipe(f, chatId, 'O follow-up automático não entendeu o que o cliente quis dizer.'));
    const pergunta = fase === 'fechar' ? 'Qual dia fica bom para a gente fechar?' : fase === 'retorno' ? 'Qual dia e horário ficam melhores para a nova conversa?' : fase === 'proxima' ? PERGUNTA_PROXIMA : PERGUNTA_MOTIVO;
    await perguntar(f, chatId, textoIa ? `${frase(textoIa)} ${pergunta}` : fase === 'motivo' ? MENSAGENS.naoEntendi : `Desculpa, não entendi direito 😅 ${pergunta}`, { erros });
  }

  /** O que já foi dito, SEM as mensagens do cliente que ainda não foram respondidas (elas vão à parte, como a mensagem a interpretar). */
  function historicoAteAqui(conv) {
    const lista = [...conv.mensagens];
    while (lista.length && !lista.at(-1).deMim) lista.pop();
    return lista.slice(-12).map((m) => ({ de: m.deMim ? 'nos' : 'cliente', texto: m.texto }));
  }

  const caixa = criarCaixaDeEntrada({ nome: 'followup', whatsapp, processar: atender, aceita, agora, agendar, sortear, log });

  // ───────── 5. ciclo em segundo plano ─────────
  async function recarregarIndice() {
    for (const f of await repo.listarFollowupsDesde(new Date(agora() - 72 * 3_600_000))) lembrar(f);
  }

  /** Um passo: abre conversas, manda lembretes e encerra o que travou. Devolve quantas ações fez. */
  async function tique() {
    if (rodando || !ativo) return 0;
    rodando = true;
    let feitas = 0;
    try {
      await recarregarIndice();
      for (const f of await repo.listarFollowupsDevidos({ agora: relogio(), limite: 20 })) {
        try {
          if (f.estado === 'enviando') await encerrar(f, 'falha-envio', { nota: 'O envio da mensagem travou: o follow-up automático parou' });
          else if (f.estado === 'pendente') await abrir(f);
          else await lembrarCliente(f);
          feitas += 1;
        } catch (erro) {
          log.error(`[followup] falha ao tratar ${f.id}:`, erro.message);
        }
      }
    } catch (erro) {
      log.error('[followup] falha no ciclo:', erro.message);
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
  const ROTULOS = { pendente: 'Vai mandar o follow-up da reunião', enviando: 'Enviando', aguardando: 'Esperando o cliente responder ao follow-up', conversando: 'Conversando sobre o que pesou na decisão' };

  /** O que o cabeçalho da conversa mostra: está em follow-up automático? (nada sensível: só o estado) */
  async function porConversa(chatId) {
    const e = indice.get(chaveDoChat(chatId));
    if (!e || e.estado === 'encerrado') return null;
    return { estado: e.estado, rotulo: ROTULOS[e.estado] ?? 'Em andamento' };
  }

  /** "Assumir": a pessoa da equipe para o automático nesta conversa. Devolve false se não era um follow-up. */
  async function assumir(ator, chatId) {
    const chave = chaveDoChat(chatId);
    const f = chave ? await repo.followupAtivo(chave) : null;
    if (!f) return false;
    await encerrar(f, 'equipe-assumiu', { nota: `${ator.nome} assumiu a conversa: o follow-up automático parou` });
    return true;
  }

  return {
    ligar() {
      whatsapp.aoReceber(caixa.receber);
    },
    iniciarCiclo(intervaloMs = TIQUE_MS) {
      if (timer || !ativo) return;
      recarregarIndice().catch((e) => log.error('[followup] não consegui carregar as conversas:', e.message));
      timer = setInterval(() => tique(), intervaloMs);
      timer.unref?.();
    },
    parar() {
      if (timer) clearInterval(timer);
      timer = null;
    },
    iniciar,
    encerrarDoNumero,
    tique,
    recarregarIndice,
    receber: caixa.receber,
    aguardar: caixa.aguardar,
    porConversa,
    assumir,
    ativo,
  };
}
