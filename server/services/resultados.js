// Resultado da reunião: depois que a reunião começa, a equipe diz o que aconteceu.
//  · VENDEU      → registra a venda no CRM (serviço, valor, forma e parcelas), leva o cliente para "Vendido" e para qualquer follow-up;
//  · NÃO VENDEU  → anota, leva o cliente para "Recuperação" e (se marcado) entrega a SDR IA o follow-up automático por WhatsApp
//                  (`followup.js`): ela pergunta o motivo, trata a objeção e leva a um dia para fechar ou a uma nova conversa;
//  · VENDA AGENDADA → o cliente vai fechar num DIA combinado. No dia (a partir das 09:00) a equipe recebe um e-mail e o cliente uma
//                  mensagem; se o dia passa sem a venda, vira "Não vendeu" e o follow-up começa.
// O resultado muda enquanto não houver venda (não vendeu → venda agendada → vendeu); depois de "Vendeu" só o CRM altera (financeiro).
import { formatarTelefone } from '../../shared/ligacao.js';
import { LIMITES_RESULTADO, RESULTADOS, rotuloMotivoCliente } from '../../shared/resultados.js';
import { gerarParcelas, formatarReais } from '../../shared/vendas.js';
import { chaveZap } from '../../shared/zap.js';
import { ErroHttp } from '../lib/erros.js';
import { hojeSP, horaSP, localParaUtc, somarDias } from '../lib/tempo.js';
import { emailAvisoReuniao } from '../mailer/modelos.js';
import { primeiroNomeSeguro } from './atendimento-remarcar.js';

const TIQUE_MS = 60_000;
const HORA_AVISO = 9; // no dia de fechar, o aviso sai a partir das 09:00 (e só até 20:00)
const HORA_FIM_AVISO = 20;
const VENCE_APOS_H = 10; // a venda agendada que não fechou vira "não vendeu" no dia seguinte, às 10:00
const FASES_QUE_VOLTAM = new Set(['primeiro-contato', 'lead-quente', 'recuperacao']);
const fmtData = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

export const resultadoApi = (r) =>
  r
    ? {
        id: r.id,
        agendamentoId: r.agendamento_id,
        leadId: r.lead_id,
        resultado: r.resultado,
        servico: r.servico,
        valorCentavos: r.valor_centavos,
        forma: r.forma,
        parcelas: r.parcelas,
        motivo: r.motivo,
        fechamentoEm: r.fechamento_em,
        vendaId: r.venda_id,
        motivoCliente: r.motivo_cliente,
        followupAuto: r.followup_auto,
        registradoPor: r.registrado_por,
        registradoEm: r.registrado_em,
        atualizadoEm: r.atualizado_em,
      }
    : null;

const followupApi = (f) => (f ? { estado: f.estado, motivoFim: f.motivo_fim, mensagens: f.msgs_bot, ultimaRespostaEm: f.ultima_cliente_em } : null);

export function criarServicoResultados({ repo, crm, mailer, whatsapp = null, acoes, config, relogio = () => new Date(), log = console }) {
  let followup = null; // o follow-up automático é criado depois (ele também precisa deste serviço)
  let timer = null;
  let rodando = false;
  const agora = () => relogio().getTime();
  const naoEncontrado = () => new ErroHttp(404, 'NAO_ENCONTRADO', 'Reunião não encontrada.');

  async function reuniaoOuErro(id) {
    const ag = await repo.obterAgendamento(id);
    if (!ag) throw naoEncontrado();
    return ag;
  }

  /** O cliente da reunião no CRM (pelo telefone); se ainda não existe, cria já na etapa "Reunião agendada". */
  async function leadDaReuniao(ator, ag) {
    const achado = ag.whatsapp ? await crm.leadPorTelefone(ag.whatsapp) : null;
    if (achado) return achado.id;
    const { lead } = await crm.criarLead(ator, { nome: String(ag.empresa || ag.nome).slice(0, 120), whatsapp: ag.whatsapp ?? undefined, origem: 'manual', etapa: 'reuniao-agendada' });
    return lead.id;
  }

  async function anotar(leadId, ator, texto) {
    try {
      await crm.anotarPara(leadId, ator.nome, texto);
    } catch (erro) {
      log.error('[resultados] não consegui anotar no CRM:', erro.message);
    }
  }

  /** Mexe na etapa do cliente SEM nunca derrubar o resultado (já salvo): falha só vai ao log. */
  async function moverEtapa(ator, leadId, deEtapas, para) {
    try {
      const lead = await repo.obterLead(leadId);
      if (lead && deEtapas.has(lead.etapa) && lead.etapa !== para) await crm.moverLead(ator, leadId, { etapa: para });
    } catch (erro) {
      log.error('[resultados] não consegui mover o cliente de etapa:', erro.message);
    }
  }

  // ───────── registrar ─────────
  /**
   * @param ator   { email, nome } de quem registra (a sessão; nunca vem do navegador)
   * @param dados  já validado por `esquemaResultadoReuniao`
   * Devolve { resultado, venda?, followup? } — `followup` = { iniciado, motivo } só quando era "Não vendeu".
   */
  async function registrar(ator, agendamentoId, dados) {
    const ag = await reuniaoOuErro(agendamentoId);
    if (ag.status !== 'confirmado') throw new ErroHttp(409, 'REUNIAO_CANCELADA', 'Esta reunião foi cancelada: não há resultado a registrar.');
    if (+new Date(ag.inicio) > agora()) throw new ErroHttp(409, 'REUNIAO_NAO_COMECOU', 'O resultado só pode ser registrado depois que a reunião começar.');
    const atual = await repo.obterResultado(ag.id);
    if (atual?.resultado === 'vendeu') throw new ErroHttp(409, 'JA_VENDEU', 'A venda desta reunião já foi registrada. Para mudar valores ou parcelas, abra o cliente na aba CRM.');
    const hoje = hojeSP(relogio());
    if (dados.resultado === 'venda-agendada' && (dados.fechamentoEm < hoje || dados.fechamentoEm > somarDias(hoje, LIMITES_RESULTADO.diasAteFechar))) {
      throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { fechamentoEm: `Escolha um dia de hoje até ${LIMITES_RESULTADO.diasAteFechar} dias à frente.` });
    }
    if (dados.resultado === 'vendeu' && dados.valorCentavos < dados.parcelas) {
      throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { parcelas: 'O valor é pequeno demais para tantas parcelas.' });
    }

    const leadId = await leadDaReuniao(ator, ag);
    const base = { agendamentoId: ag.id, leadId, resultado: dados.resultado, registradoPor: ator.email };
    let salvo;
    let venda = null;
    let situacaoFollowup = null;

    if (dados.resultado === 'vendeu') {
      const r = await crm.registrarVenda(ator, leadId, { descricao: dados.servico, valorCentavos: dados.valorCentavos, forma: dados.forma, vendidoEm: hoje, parcelas: gerarParcelas(dados.valorCentavos, dados.parcelas, hoje) });
      venda = r.venda;
      try {
        salvo = await repo.salvarResultado({ ...base, servico: dados.servico, valorCentavos: dados.valorCentavos, forma: dados.forma, parcelas: dados.parcelas, motivo: dados.motivo ?? null, vendaId: venda.id, motivoCliente: atual?.motivo_cliente ?? null });
        if (!salvo) throw new Error('reunião não encontrada');
      } catch (erro) {
        await repo.removerVenda(venda.id).catch((e) => log.error('[resultados] não consegui desfazer a venda:', e.message)); // sem resultado salvo, a venda não fica solta (um novo clique não a duplica)
        throw erro;
      }
      await followup?.encerrarDoNumero(ag.whatsapp, 'vendeu');
    } else if (dados.resultado === 'venda-agendada') {
      salvo = await repo.salvarResultado({ ...base, servico: dados.servico ?? null, valorCentavos: dados.valorCentavos ?? null, motivo: dados.motivo ?? null, fechamentoEm: dados.fechamentoEm, motivoCliente: atual?.motivo_cliente ?? null });
      await followup?.encerrarDoNumero(ag.whatsapp, 'venda-agendada');
      await anotar(leadId, ator, `Resultado da reunião: venda agendada para ${fmtData(dados.fechamentoEm)}${dados.servico ? ` (${dados.servico})` : ''}`);
      await moverEtapa(ator, leadId, new Set(['recuperacao', 'primeiro-contato', 'lead-quente']), 'reuniao-agendada');
    } else {
      const motivoCliente = dados.motivoCliente ?? atual?.motivo_cliente ?? null;
      salvo = await repo.salvarResultado({ ...base, motivo: dados.motivo ?? null, motivoCliente, followupAuto: dados.followup });
      await anotar(leadId, ator, `Resultado da reunião: não vendeu${motivoCliente ? ` (${rotuloMotivoCliente(motivoCliente)})` : ''}${dados.motivo ? ` — ${dados.motivo}` : ''}`);
      await moverEtapa(ator, leadId, new Set(['reuniao-agendada', 'lead-quente', 'primeiro-contato']), 'recuperacao');
      const jaTinha = atual?.resultado === 'nao-vendeu' && atual.followup_auto;
      if (dados.followup && !jaTinha) {
        const r = await followup?.iniciar({ agendamento: ag, leadId, responsavel: ator.email });
        situacaoFollowup = { iniciado: !!r?.criado, motivo: r?.motivo ?? (followup ? null : 'desligado') };
      } else if (!dados.followup && atual?.followup_auto) {
        await followup?.encerrarDoNumero(ag.whatsapp, 'resultado-mudou');
      }
    }
    await acoes.registrar(ator, 'resultado-reuniao', { leadId, detalhes: { resultado: dados.resultado } });
    return { resultado: resultadoApi(salvo), ...(venda ? { venda: { id: venda.id } } : {}), ...(situacaoFollowup ? { followup: situacaoFollowup } : {}) };
  }

  /** O cliente combinou, pelo WhatsApp, o dia de fechar (a SDR IA registra). Só vale enquanto a reunião não virou venda. */
  async function agendarVendaPeloCliente({ agendamentoId, fechamentoEm, nome }) {
    const ag = await reuniaoOuErro(agendamentoId);
    const atual = await repo.obterResultado(ag.id);
    if (atual?.resultado === 'vendeu') throw new ErroHttp(409, 'JA_VENDEU', 'A venda desta reunião já foi registrada.');
    const salvo = await repo.salvarResultado({
      agendamentoId: ag.id,
      leadId: atual?.lead_id ?? null,
      resultado: 'venda-agendada',
      servico: atual?.servico ?? null,
      valorCentavos: atual?.valor_centavos ?? null,
      motivo: atual?.motivo ?? null,
      fechamentoEm,
      motivoCliente: atual?.motivo_cliente ?? null,
      registradoPor: atual?.registrado_por ?? 'sdr-ia@caju',
    });
    if (salvo?.lead_id) {
      await anotar(salvo.lead_id, { nome }, `Venda agendada para ${fmtData(fechamentoEm)} (combinado pelo cliente no WhatsApp)`);
      await moverEtapa({ email: salvo.registrado_por, nome }, salvo.lead_id, new Set(['recuperacao', 'primeiro-contato', 'lead-quente']), 'reuniao-agendada'); // quem tem dia para fechar sai da Recuperação
    }
    return { resultado: resultadoApi(salvo) };
  }

  /** O que o cliente disse no follow-up (preço, momento, sócio…). Não muda o resultado, só guarda o motivo. */
  async function registrarMotivoCliente({ agendamentoId, motivo }) {
    await repo.atualizarResultado(agendamentoId, { motivo_cliente: motivo });
  }

  // ───────── o que a tela mostra ─────────
  /** Junta o resultado e o andamento do follow-up a cada reunião da lista (uma consulta para todas). */
  async function anexar(lista) {
    const ids = lista.map((a) => a.id);
    const [resultados, followups] = await Promise.all([repo.listarResultados(ids), repo.listarFollowupsPorAgendamento(ids)]);
    const t = agora();
    return lista.map((a) => ({
      ...a,
      resultado: resultadoApi(resultados.find((r) => r.agendamento_id === a.id)),
      followup: followupApi(followups.find((f) => f.agendamento_id === a.id)),
      podeRegistrarResultado: a.status === 'confirmado' && +new Date(a.inicio) <= t,
    }));
  }

  /** Reuniões que já começaram (últimos 30 dias) e ainda sem resultado: o aviso "marque o que aconteceu". */
  async function pendentes() {
    const lista = await repo.listarReunioesSemResultado({ agora: relogio(), dias: 30, limite: LIMITES_RESULTADO.pendentesNaTela });
    return { pendentes: lista.map((a) => ({ id: a.id, inicio: a.inicio, nome: a.nome, empresa: a.empresa })) };
  }

  /** Vendas agendadas, a mais próxima primeiro, com os dados do cliente. */
  async function vendasAgendadas() {
    const hoje = hojeSP(relogio());
    const lista = await repo.listarVendasAgendadas();
    return {
      hoje,
      vendas: lista
        .filter((r) => r.agendamento)
        .map((r) => ({ ...resultadoApi(r), situacao: r.fechamento_em < hoje ? 'atrasada' : r.fechamento_em === hoje ? 'hoje' : 'futura', cliente: { nome: r.agendamento.nome, empresa: r.agendamento.empresa, whatsapp: r.agendamento.whatsapp, email: r.agendamento.email }, reuniaoEm: r.agendamento.inicio })),
    };
  }

  // ───────── dia de fechar ─────────
  async function avisarFechamento(r, ag) {
    const nome = ag.nome;
    const quem = [r.servico, r.valor_centavos ? formatarReais(r.valor_centavos) : null].filter(Boolean).join(' · ');
    try {
      await mailer.enviar({
        para: r.registrado_por,
        ...emailAvisoReuniao({ titulo: 'Hoje é o dia de fechar uma venda', texto: `${nome} combinou fechar hoje${quem ? ` (${quem})` : ''}. Chame o cliente e registre a venda na aba Reuniões.`, nome, empresa: ag.empresa, numero: ag.whatsapp ? formatarTelefone(String(ag.whatsapp).replace(/^55/, '')) : '' }),
        chaveIdempotencia: `fechamento-${r.agendamento_id}-${r.fechamento_em}`,
      });
    } catch (erro) {
      log.error('[resultados] aviso do dia de fechar não saiu:', erro.message);
    }
    // o cliente também recebe um "bom dia" (só com o WhatsApp conectado, nunca para quem pediu para parar)
    try {
      const numero = /^55\d{2}9\d{8}$/.test(String(ag.whatsapp ?? '')) ? ag.whatsapp : /^\d{2}9\d{8}$/.test(String(ag.whatsapp ?? '')) ? `55${ag.whatsapp}` : null;
      if (!numero || !whatsapp || whatsapp.estado().estado !== 'conectado') return;
      if (await repo.numeroBloqueado(chaveZap(numero), new Date(agora() - 30 * 86_400_000))) return;
      const primeiro = primeiroNomeSeguro(nome);
      await whatsapp.iniciarConversa(numero, `Oi${primeiro ? `, ${primeiro}` : ''}! Hoje é o dia que combinamos para fechar 🙌 Posso te ajudar com alguma coisa para finalizarmos?`, { auto: true });
    } catch (erro) {
      log.error('[resultados] mensagem do dia de fechar não saiu:', erro.message);
    }
  }

  /** Um passo: avisa quem fecha hoje e vira "não vendeu" o que passou do dia sem fechar. Devolve quantas ações fez. */
  async function tique() {
    if (rodando) return 0;
    rodando = true;
    let feitas = 0;
    try {
      const hoje = hojeSP(relogio());
      const h = horaSP(relogio());
      for (const r of await repo.listarVendasAgendadas()) {
        try {
          if (!r.agendamento) continue;
          if (r.fechamento_em === hoje && h >= HORA_AVISO && h < HORA_FIM_AVISO && (await repo.reservarAvisoFechamento(r.agendamento_id))) {
            await avisarFechamento(r, r.agendamento);
            feitas += 1;
          } else if (r.fechamento_em < hoje && agora() >= +localParaUtc(somarDias(r.fechamento_em, 1), `${String(VENCE_APOS_H).padStart(2, '0')}:00`)) {
            await vencer(r);
            feitas += 1;
          }
        } catch (erro) {
          log.error(`[resultados] falha ao tratar a venda agendada ${r.agendamento_id}:`, erro.message);
        }
      }
    } catch (erro) {
      log.error('[resultados] falha no ciclo:', erro.message);
    } finally {
      rodando = false;
    }
    return feitas;
  }

  /** O dia combinado passou e a venda não saiu: vira "não vendeu" e a SDR IA retoma a conversa. */
  async function vencer(r) {
    const ator = { email: r.registrado_por, nome: 'Sistema' };
    const motivo = `A venda agendada para ${fmtData(r.fechamento_em)} não foi fechada no dia combinado.`;
    const salvo = await repo.salvarResultado({ agendamentoId: r.agendamento_id, leadId: r.lead_id, resultado: 'nao-vendeu', motivo, motivoCliente: r.motivo_cliente, followupAuto: true, registradoPor: r.registrado_por });
    if (!salvo) return;
    if (r.lead_id) {
      await anotar(r.lead_id, ator, `Resultado da reunião: ${motivo}`);
      await moverEtapa(ator, r.lead_id, new Set(['reuniao-agendada', 'lead-quente', 'primeiro-contato']), 'recuperacao');
    }
    const inicio = await followup?.iniciar({ agendamento: r.agendamento, leadId: r.lead_id, responsavel: r.registrado_por });
    try {
      await mailer.enviar({
        para: r.registrado_por,
        ...emailAvisoReuniao({ titulo: 'A venda agendada não fechou no dia combinado', texto: `${motivo} ${inicio?.criado ? 'A SDR IA vai fazer o follow-up pelo WhatsApp.' : 'Retome o contato com o cliente.'}`, nome: r.agendamento.nome, empresa: r.agendamento.empresa }),
        chaveIdempotencia: `fechamento-venceu-${r.agendamento_id}-${r.fechamento_em}`,
      });
    } catch (erro) {
      log.error('[resultados] aviso de venda vencida não saiu:', erro.message);
    }
  }

  return {
    ligarFollowup(f) {
      followup = f;
    },
    registrar,
    agendarVendaPeloCliente,
    registrarMotivoCliente,
    anexar,
    pendentes,
    vendasAgendadas,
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
    rotulos: RESULTADOS,
  };
}
