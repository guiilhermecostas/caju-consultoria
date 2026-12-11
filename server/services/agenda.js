// Regras da agenda: quais horários existem, quais estão livres e como um agendamento é criado.
import { AGENDA } from '../../shared/opcoes.js';
import { ConflitoHorario, ErroHttp } from '../lib/erros.js';
import { dataValida, diasAgendaveis, horariosDoDia, localParaUtc, somarDias } from '../lib/tempo.js';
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

  return { obterAgenda, agendar };
}
