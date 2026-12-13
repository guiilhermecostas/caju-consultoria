// Ligações pelo painel (aba Suporte → botão "Ligar"), via Twilio. O fluxo:
//  1. o navegador pede `preparar` (só com sessão e acesso a Suporte): o SERVIDOR decide o número (da conversa), confere os limites,
//     registra a ligação e devolve um token de voz de uso curto;
//  2. o navegador disca pelo SDK da Twilio levando só o id da ligação; a Twilio avisa `/api/twilio/voz` e o servidor responde
//     com o TwiML que disca para o número GRAVADO no banco (nunca para um número vindo do navegador), uma única vez;
//  3. no fim a Twilio avisa `/api/twilio/fim` com a duração e o resultado; o servidor anota no CRM do cliente.
// Não há gravação de áudio. A pessoa registra depois como foi (`registrarResultado`).
import { podeGerirEquipe } from '../../shared/acesso.js';
import { LIMITES_LIGACAO, STATUS_DA_TWILIO, STATUS_LIGACAO, formatarDuracao, formatarTelefone, numeroParaLigar, rotuloResultado, telefoneParaLigar } from '../../shared/ligacao.js';
import { ErroHttp } from '../lib/erros.js';
import { hojeSP, localParaUtc } from '../lib/tempo.js';
import { criarTokenVoz, identidadeDe, twimlDiscar, twimlEncerrar, twimlVazio } from '../lib/twilio.js';
import { acoesVazio } from './acoes.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ligação como a API entrega: nada de call_sid nem de e-mail de quem ligou. */
export const ligacaoApi = (l) => ({
  id: l.id,
  numero: l.numero,
  nome: l.nome,
  por: l.membro_nome || l.membro_email,
  status: l.status,
  duracaoSeg: l.duracao_s,
  resultado: l.resultado,
  nota: l.nota,
  criadaEm: l.criado_em,
});

export function criarServicoLigacoes({ repo, crm, prospeccao = null, acoes = acoesVazio, config, relogio = () => new Date(), log = console }) {
  const tw = config.twilio;
  const indisponivel = () => new ErroHttp(503, 'LIGACAO_INDISPONIVEL', 'As ligações ainda não foram ativadas neste sistema. Falta cadastrar a conta da Twilio no servidor.');

  /** Passo 1: autoriza e registra a ligação. `nome` é só o rótulo mostrado (a conversa do WhatsApp ou o cliente do CRM). */
  async function preparar(ator, { numero, nome = '', leadId = null }) {
    if (!tw) throw indisponivel();
    const alvo = numeroParaLigar(numero);
    if (!alvo) throw new ErroHttp(422, 'NUMERO_INVALIDO', 'Este contato não tem um telefone brasileiro que dê para ligar.');
    const agora = relogio();
    const inicioDoDia = localParaUtc(hojeSP(agora), '00:00');
    if ((await repo.contarLigacoesDesde(inicioDoDia.toISOString())) >= tw.porDia) throw new ErroHttp(429, 'LIMITE_LIGACOES', `Limite de ${tw.porDia} ligações por dia atingido. Amanhã libera de novo.`);
    const lead = leadId ? { id: leadId, nome } : await crm.leadPorTelefone(alvo.digitos);
    const rotulo = String(lead?.nome || nome || '').slice(0, 200);
    const l = await repo.criarLigacao({ leadId: lead?.id ?? null, numero: alvo.e164, nome: rotulo, membroEmail: ator.email, membroNome: String(ator.nome ?? '').slice(0, 200) });
    const token = criarTokenVoz(tw, { identidade: identidadeDe(ator.email), agora, validadeSeg: LIMITES_LIGACAO.validadeTokenSeg });
    return { ligacao: ligacaoApi(l), token, expiraEm: new Date(agora.getTime() + LIMITES_LIGACAO.validadeTokenSeg * 1000).toISOString() };
  }

  /**
   * Ligar para um cliente do CRM (cartão do CRM, retornos, SDR depois de salvar). O servidor escolhe o telefone do CADASTRO
   * (WhatsApp primeiro, depois o fixo): o primeiro que for brasileiro e der para discar. O navegador só diz qual cliente.
   */
  async function prepararParaLead(ator, leadId) {
    const c = await crm.contatoDoLead(leadId);
    if (!c) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Cliente não encontrado.');
    const numero = telefoneParaLigar(...c.telefones);
    if (!numero) throw new ErroHttp(422, 'NUMERO_INVALIDO', c.telefones.length ? 'Os telefones deste cliente não são números brasileiros que dê para ligar.' : 'Este cliente não tem telefone cadastrado.');
    return preparar(ator, { numero, nome: c.nome, leadId: c.id });
  }

  /**
   * Passo 2 (aviso da Twilio quando o navegador começa a discar). Devolve o TwiML. Só disca se a ligação existe, ainda não foi
   * usada, é recente e veio da identidade de quem a preparou. Qualquer dúvida: desliga sem discar.
   */
  async function aoDiscar({ ligacao: id, CallSid: callSid, From: de }) {
    try {
      if (typeof id !== 'string' || !UUID.test(id) || typeof callSid !== 'string' || !/^CA[a-f0-9]{32}$/i.test(callSid)) return twimlEncerrar();
      const l = await repo.obterLigacao(id);
      if (!l || l.status !== 'preparada') return twimlEncerrar();
      const agora = relogio();
      if (agora.getTime() - new Date(l.criado_em).getTime() > LIMITES_LIGACAO.preparoSeg * 1000) return twimlEncerrar();
      if (de !== `client:${identidadeDe(l.membro_email)}`) return twimlEncerrar();
      const usada = await repo.iniciarLigacao(id, { callSid, em: agora }); // atômico: um id só disca uma vez
      if (!usada) return twimlEncerrar();
      return twimlDiscar({
        numero: l.numero,
        callerId: tw.numero,
        action: `${config.siteUrl}/api/twilio/fim?ligacao=${encodeURIComponent(id)}`,
        timeoutSeg: LIMITES_LIGACAO.tempoChamandoSeg,
        limiteSeg: LIMITES_LIGACAO.maxSegundos,
      });
    } catch (erro) {
      log.error('[ligacoes] aoDiscar:', erro.message);
      return twimlEncerrar();
    }
  }

  /** Passo 3 (a Twilio avisa que a chamada acabou): grava status e duração e anota no cliente. Repetir o aviso não muda nada. */
  async function aoTerminar(id, { CallSid: callSid, DialCallStatus: situacao, DialCallDuration: duracao }) {
    try {
      if (typeof id !== 'string' || !UUID.test(id)) return twimlVazio();
      const l = await repo.obterLigacao(id);
      if (!l || l.status !== 'chamando' || l.call_sid !== callSid) return twimlVazio(); // desconhecida, já encerrada ou de outra chamada
      const status = STATUS_DA_TWILIO[situacao] ?? 'falhou';
      const segundos = status === 'atendida' ? Math.min(Math.max(parseInt(duracao, 10) || 0, 0), LIMITES_LIGACAO.maxSegundos + 60) : 0;
      const atual = await repo.atualizarLigacao(id, { status, duracao_s: segundos, encerrada_em: relogio().toISOString() });
      if (atual) await crm.anotarPara(atual.lead_id, atual.membro_nome || atual.membro_email, `Ligou pelo painel para ${formatarTelefone(atual.numero.slice(1))}: ${STATUS_LIGACAO[status].toLowerCase()}${segundos ? ` (${formatarDuracao(segundos)})` : ''}`);
      if (atual) await acoes.registrar({ email: atual.membro_email, nome: atual.membro_nome }, 'ligacao', { leadId: atual.lead_id, detalhes: { status, duracaoSeg: segundos } }); // KPI: a ligação é de quem discou, não de quem está logado agora
      if (atual && prospeccao) await prospeccao.aoLigacaoPerdida(atual); // não atendida: o WhatsApp combina o melhor horário de retorno (nunca lança)
    } catch (erro) {
      log.error('[ligacoes] aoTerminar:', erro.message);
    }
    return twimlVazio();
  }

  /** A pessoa conta como foi a ligação. Só quem ligou (ou quem tem acesso total) registra; não vale para ligação que nunca conectou. */
  async function registrarResultado(ator, id, { resultado, nota = '' }) {
    const l = await repo.obterLigacao(id);
    if (!l) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Ligação não encontrada.');
    if (l.membro_email !== ator.email && !podeGerirEquipe(ator)) throw new ErroHttp(403, 'SEM_PERMISSAO', 'Só quem fez a ligação pode registrar o resultado.');
    if (l.status === 'preparada') throw new ErroHttp(409, 'LIGACAO_NAO_ACONTECEU', 'Esta ligação não chegou a ser feita.');
    const atual = await repo.atualizarLigacao(id, { resultado, nota });
    await acoes.registrar({ email: atual.membro_email, nome: atual.membro_nome }, 'resultado-ligacao', { leadId: atual.lead_id, detalhes: { resultado } });
    await crm.anotarPara(atual.lead_id, ator.nome, `Resultado da ligação para ${formatarTelefone(atual.numero.slice(1))}: ${rotuloResultado(resultado).toLowerCase()}${nota ? ` — ${nota.replace(/\s+/g, ' ')}` : ''}`); // no histórico do cliente a nota vai numa linha só
    return { ligacao: ligacaoApi(atual) };
  }

  /** Uma ligação (o painel confere o desfecho logo depois de a chamada terminar). Só quem ligou ou quem tem acesso total. */
  async function obter(ator, id) {
    const l = await repo.obterLigacao(id);
    if (!l) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Ligação não encontrada.');
    if (l.membro_email !== ator.email && !podeGerirEquipe(ator)) throw new ErroHttp(403, 'SEM_PERMISSAO', 'Só quem fez a ligação pode ver isto.');
    return { ligacao: ligacaoApi(l) };
  }

  /** Ligações recentes para um número (as da conversa aberta). */
  async function recentes(numero) {
    const alvo = numeroParaLigar(numero);
    if (!alvo) return [];
    return (await repo.listarLigacoes({ numero: alvo.e164, limite: 8 })).map(ligacaoApi);
  }

  return { configurado: !!tw, preparar, prepararParaLead, aoDiscar, aoTerminar, registrarResultado, obter, recentes };
}
