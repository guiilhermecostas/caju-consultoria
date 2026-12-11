// Regras da agenda: quais horários existem, quais estão livres e como um agendamento é criado.
import { AGENDA } from '../../shared/opcoes.js';
import { ConflitoHorario, ErroHttp } from '../lib/erros.js';
import { dataValida, diasAgendaveis, diasDoEncaixe, formatarSP, hojeSP, horariosDoDia, horariosDoEncaixe, localParaUtc, somarDias } from '../lib/tempo.js';
import { emailAvisoAdmin, emailConfirmacao, linkDaSala } from '../mailer/modelos.js';
import { novoToken } from '../lib/seguranca.js';

const MAX_CONVERSAS_ATIVAS_POR_EMAIL = 2; // evita uma pessoa "reservar" a agenda inteira

export function criarServicoAgenda({ repo, mailer, config, relogio = () => new Date(), log = console }) {
  /** Os 7 dias (D+1..D+7) com os 18 horários de cada um e se estão livres. */
  async function obterAgenda() {
    const dias = diasAgendaveis(relogio());
    const horas = horariosDoDia();
    const de = localParaUtc(dias[0], '00:00');
    const ate = localParaUtc(somarDias(dias.at(-1), 1), '00:00');
    const ocupados = new Set((await repo.listarOcupados(de, ate)).map((i) => new Date(i).toISOString()));
    return {
      fuso: AGENDA.fuso,
      duracaoMin: AGENDA.duracaoMin,
      dias: dias.map((data) => ({
        data,
        horarios: horas.map((hora) => ({ hora, livre: !ocupados.has(localParaUtc(data, hora).toISOString()) })),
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
    const fim = new Date(+inicio + AGENDA.duracaoMin * 60_000);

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
      throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { data: 'Escolha um dia de hoje até 30 dias à frente.' });
    }
    const ocupados = new Set((await repo.listarOcupados(localParaUtc(data, '00:00'), localParaUtc(somarDias(data, 1), '00:00'))).map((i) => new Date(i).toISOString()));
    return {
      data,
      hoje: hojeSP(agora),
      horarios: horariosDoEncaixe().map((hora) => {
        const inicio = localParaUtc(data, hora);
        const estado = +inicio <= +agora ? 'passou' : ocupados.has(inicio.toISOString()) ? 'ocupado' : 'livre';
        return { hora, estado };
      }),
    };
  }

  /**
   * ENCAIXE: reunião incluída pelo painel, valendo para HOJE (só horários que ainda não começaram) até 30 dias à frente.
   * Não passa pelo limite de "2 conversas por e-mail" nem pela janela de 09:00–17:30 do site; mas o horário continua único.
   * `dados` já passou pela validação (validacao.js). O cliente recebe o link da sala por e-mail; falha de e-mail não desfaz.
   */
  async function encaixar(dados) {
    const agora = relogio();
    if (!dataValida(dados.data) || !diasDoEncaixe(agora).includes(dados.data)) {
      throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { data: 'Escolha um dia de hoje até 30 dias à frente.' });
    }
    if (!horariosDoEncaixe().includes(dados.hora)) {
      throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { hora: 'Escolha um horário da lista.' });
    }
    const inicio = localParaUtc(dados.data, dados.hora);
    if (+inicio <= +agora) {
      throw new ErroHttp(422, 'HORARIO_PASSOU', 'Esse horário já começou. Escolha um horário que ainda não passou.', { hora: 'Esse horário já passou.' });
    }
    const fim = new Date(+inicio + AGENDA.duracaoMin * 60_000);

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
