// Regras da agenda: quais horários existem, quais estão livres e como um agendamento é criado.
import { AGENDA, ENCAIXE } from '../../shared/opcoes.js';
import { ConflitoHorario, ErroHttp } from '../lib/erros.js';
import { dataValida, diasAgendaveis, diasDoEncaixe, formatarSP, hojeSP, horaDoInstante, horaExataValida, horariosDoDia, horariosDoEncaixe, localParaUtc, somarDias } from '../lib/tempo.js';
import { emailAvisoAdmin, emailConfirmacao, linkDaSala } from '../mailer/modelos.js';
import { novoToken } from '../lib/seguranca.js';

const MAX_CONVERSAS_ATIVAS_POR_EMAIL = 2; // evita uma pessoa "reservar" a agenda inteira

const DURACAO_MS = AGENDA.duracaoMin * 60_000;
const MSG_DIA_ENCAIXE = `Escolha um dia de hoje até ${ENCAIXE.diasAFrente} dias à frente.`;

export function criarServicoAgenda({ repo, mailer, config, relogio = () => new Date(), log = console }) {
  /** Começos (ms) das reuniões confirmadas que encostam em [de, ate): olha `duração` para trás, porque uma que começou antes ainda ocupa a vaga. */
  async function comecosOcupados(de, ate) {
    return (await repo.listarOcupados(new Date(+de - DURACAO_MS), new Date(+ate + DURACAO_MS))).map((i) => +new Date(i));
  }
  /** Reunião que começa em `inicio` bateria com alguma já marcada? (duas de 30 min se sobrepõem quando os começos distam menos de 30 min) */
  const sobrepoe = (inicio, comecos) => comecos.some((c) => Math.abs(c - +inicio) < DURACAO_MS);

  /** Os 7 dias (D+1..D+7) com os 18 horários de cada um e se estão livres. */
  async function obterAgenda() {
    const dias = diasAgendaveis(relogio());
    const horas = horariosDoDia();
    const de = localParaUtc(dias[0], '00:00');
    const ate = localParaUtc(somarDias(dias.at(-1), 1), '00:00');
    const ocupados = await comecosOcupados(de, ate);
    return {
      fuso: AGENDA.fuso,
      duracaoMin: AGENDA.duracaoMin,
      dias: dias.map((data) => ({
        data,
        horarios: horas.map((hora) => ({ hora, livre: !sobrepoe(localParaUtc(data, hora), ocupados) })),
      })),
    };
  }

  /** `dados` já foi validado por validacao.js. Aqui valem as regras de negócio. */
  async function agendar(dados) {
    const agora = relogio();

    if (!dataValida(dados.data) || !diasAgendaveis(agora).includes(dados.data)) {
      throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { data: 'Escolha um dos dias disponíveis.' });
    }
    if (!horariosDoDia().includes(dados.hora)) {
      throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { hora: 'Escolha um horário da lista.' });
    }

    if ((await repo.contarFuturosPorEmail(dados.email, agora)) >= MAX_CONVERSAS_ATIVAS_POR_EMAIL) {
      throw new ErroHttp(429, 'LIMITE_AGENDAMENTOS', 'Esse e-mail já tem conversas marcadas. Para mudar, responda o e-mail de confirmação.');
    }

    const inicio = localParaUtc(dados.data, dados.hora);
    const fim = new Date(+inicio + DURACAO_MS);
    // Um encaixe do painel pode cair em minuto "quebrado" (ex.: 09:15): o horário do site que encostaria nele também fica ocupado.
    if (sobrepoe(inicio, await comecosOcupados(inicio, inicio))) throw new ErroHttp(409, 'HORARIO_INDISPONIVEL', 'Esse horário acabou de ser ocupado. Escolha outro.');

    let ag;
    try {
      ag = await repo.criarAgendamento({
        inicio: inicio.toISOString(),
        fim: fim.toISOString(),
        nome: dados.nome,
        empresa: dados.empresa,
        instagram: dados.instagram,
        equipe: dados.equipe,
        faturamento: dados.faturamento,
        dor: dados.dor,
        email: dados.email,
        whatsapp: dados.whatsapp ?? null,
        interesse: dados.interesse ?? null,
        sala: novoToken(), // link secreto da sala de reunião
      });
    } catch (erro) {
      if (erro instanceof ConflitoHorario) throw new ErroHttp(409, 'HORARIO_INDISPONIVEL', 'Esse horário acabou de ser ocupado. Escolha outro.');
      throw erro;
    }

    // O agendamento já está salvo: falha de e-mail NUNCA desfaz a reserva, só é registrada e informada.
    const cfg = { siteUrl: config.siteUrl };
    const [cliente, aviso] = await Promise.allSettled([
      mailer.enviar({ para: ag.email, ...emailConfirmacao(ag, cfg), chaveIdempotencia: `confirmacao-${ag.id}` }),
      mailer.enviar({ para: config.adminEmail, ...emailAvisoAdmin(ag, cfg), chaveIdempotencia: `aviso-${ag.id}` }),
    ]);
    if (cliente.status === 'rejected') log.error('[agenda] falha no e-mail de confirmação:', cliente.reason?.message);
    if (aviso.status === 'rejected') log.error('[agenda] falha no aviso ao admin:', aviso.reason?.message);

    const emailEnviado = cliente.status === 'fulfilled';
    if (emailEnviado) await repo.marcarEmail(ag.id, true).catch((e) => log.error('[agenda] não marcou e-mail enviado:', e.message));

    return { data: dados.data, hora: dados.hora, emailEnviado, link: linkDaSala(cfg, ag) };
  }

  /** Dia do encaixe visto pelo painel: cada horário diz se está livre, se já passou ou se está ocupado. O relógio é o do servidor. */
  async function horariosDoEncaixeNoDia(data) {
    const agora = relogio();
    if (!dataValida(data) || !diasDoEncaixe(agora).includes(data)) {
      throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { data: MSG_DIA_ENCAIXE });
    }
    const de = localParaUtc(data, '00:00');
    const ate = localParaUtc(somarDias(data, 1), '00:00');
    const ocupados = await comecosOcupados(de, ate);
    return {
      data,
      hoje: hojeSP(agora),
      horarios: horariosDoEncaixe().map((hora) => {
        const inicio = localParaUtc(data, hora);
        const estado = +inicio <= +agora ? 'passou' : sobrepoe(inicio, ocupados) ? 'ocupado' : 'livre';
        return { hora, estado };
      }),
      // reuniões que COMEÇAM neste dia (a tela avisa quando o minuto digitado esbarra em uma)
      reunioes: ocupados.filter((c) => c >= +de && c < +ate).sort((a, b) => a - b).map((c) => horaDoInstante(c)),
    };
  }

  /**
   * ENCAIXE: reunião incluída pelo painel, valendo para HOJE (só horários que ainda não começaram) até 1 ano à frente, a QUALQUER hora
   * (00:00–23:59, minuto exato). Não passa pelo limite de "2 conversas por e-mail" nem pela janela de 09:00–17:30 do site;
   * mas o horário continua único e nunca se sobrepõe a outra reunião (30 min cada).
   * `dados` já passou pela validação (validacao.js). O cliente recebe o link da sala por e-mail; falha de e-mail não desfaz.
   */
  async function encaixar(dados) {
    const agora = relogio();
    if (!dataValida(dados.data) || !diasDoEncaixe(agora).includes(dados.data)) {
      throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { data: MSG_DIA_ENCAIXE });
    }
    if (!horaExataValida(dados.hora)) {
      throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { hora: 'Informe um horário válido, de 00:00 a 23:59.' });
    }
    const inicio = localParaUtc(dados.data, dados.hora);
    if (+inicio <= +agora) {
      throw new ErroHttp(422, 'HORARIO_PASSOU', 'Esse horário já começou. Escolha um horário que ainda não passou.', { hora: 'Esse horário já passou.' });
    }
    const fim = new Date(+inicio + DURACAO_MS);
    if (sobrepoe(inicio, await comecosOcupados(inicio, inicio))) {
      throw new ErroHttp(409, 'HORARIO_INDISPONIVEL', 'Esse horário esbarra em outra reunião (cada uma dura 30 minutos). Escolha outro.');
    }

    let ag;
    try {
      ag = await repo.criarAgendamento({
        inicio: inicio.toISOString(),
        fim: fim.toISOString(),
        nome: dados.nome,
        empresa: dados.empresa ?? 'Não informada',
        instagram: null,
        equipe: null,
        faturamento: null,
        dor: dados.observacao ?? null,
        email: dados.email,
        whatsapp: dados.whatsapp,
        interesse: null,
        sala: novoToken(),
        origem: 'encaixe',
      });
    } catch (erro) {
      if (erro instanceof ConflitoHorario) throw new ErroHttp(409, 'HORARIO_INDISPONIVEL', 'Esse horário já tem uma reunião. Escolha outro.');
      throw erro;
    }

    const cfg = { siteUrl: config.siteUrl };
    let emailEnviado = false;
    try {
      await mailer.enviar({ para: ag.email, ...emailConfirmacao(ag, cfg), chaveIdempotencia: `confirmacao-${ag.id}` });
      emailEnviado = true;
      await repo.marcarEmail(ag.id, true).catch((e) => log.error('[agenda] não marcou e-mail enviado:', e.message));
    } catch (erro) {
      log.error('[agenda] falha no e-mail do encaixe:', erro.message);
    }
    return { agendamento: { ...ag, email_enviado: emailEnviado }, emailEnviado, link: linkDaSala(cfg, ag), quando: formatarSP(ag.inicio, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) };
  }

  return { obterAgenda, agendar, horariosDoEncaixeNoDia, encaixar };
}
