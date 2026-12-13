// "Chamar no WhatsApp" do SDR: em vez de abrir o wa.me, o servidor manda pelo WhatsApp conectado a mensagem fixa
// "Olá, bom dia/boa tarde/boa noite! Tudo bem?" (a saudação é escolhida AQUI, no relógio de São Paulo) e põe o contato
// no CRM como "Primeiro contato". O texto não vem do navegador: ninguém consegue usar esta rota para mandar outra coisa.
import { chaveLead } from '../../shared/crm.js';
import { ErroHttp } from '../lib/erros.js';
import { hojeSP, localParaUtc, saudacaoSP } from '../lib/tempo.js';
import { acoesVazio } from './acoes.js';

export const mensagemDeAbertura = (agora) => `Olá ${saudacaoSP(agora)}! Tudo bem?`;

export function criarServicoAbordagem({ repo, whatsapp, crm, acoes = acoesVazio, config, relogio = () => new Date(), log = console }) {
  const emAndamento = new Set(); // chaves sendo abordadas agora: dois cliques seguidos não mandam duas mensagens

  async function abordar(ator, empresa) {
    if (!empresa.whatsapp) throw new ErroHttp(422, 'SEM_WHATSAPP', 'Esta empresa não tem número de WhatsApp para abordar.');
    const chave = chaveLead(empresa);
    if (emAndamento.has(chave)) throw new ErroHttp(409, 'EM_ANDAMENTO', 'Já estamos enviando a mensagem para este contato.');
    emAndamento.add(chave);
    try {
      const existente = await repo.obterLeadPorChave(chave);
      if (existente?.abordado_em) return { enviada: false, jaAbordado: true, abordadoEm: existente.abordado_em, leadId: existente.id };

      const inicioDoDia = localParaUtc(hojeSP(relogio()), '00:00');
      if ((await repo.contarAbordagens(inicioDoDia)) >= config.whatsapp.aberturasPorDia) {
        throw new ErroHttp(429, 'LIMITE_DIARIO', `Limite de ${config.whatsapp.aberturasPorDia} abordagens por dia atingido. Isso protege o número contra bloqueio; continue amanhã.`);
      }

      const texto = mensagemDeAbertura(relogio());
      const { lead } = existente ? { lead: { id: existente.id } } : await crm.criarLead(ator, { ...empresa, origem: 'sdr' });
      await whatsapp.iniciarConversa(empresa.whatsapp, texto, { auto: true }); // falha aqui = nada foi enviado, o contato fica no CRM sem "abordado"

      try {
        const atual = await repo.obterLead(lead.id);
        const historico = [...atual.historico, { em: relogio().toISOString(), por: ator.nome, texto: `Abordou pelo WhatsApp: "${texto}"` }].slice(-100);
        await repo.atualizarLead(lead.id, { abordado_em: relogio(), historico, ...(atual.sdr_email ? {} : { sdr_email: ator.email }) }); // quem abordou fica como SDR do contato (a meta "primeiros contatos" conta por aqui)
      } catch (erro) {
        log.error('[abordagem] mensagem enviada, mas não consegui registrar no CRM:', erro.message);
      }
      await acoes.registrar(ator, 'abordagem-whatsapp', { leadId: lead.id, nicho: empresa.nicho ?? existente?.nicho ?? empresa.categoria, regiao: empresa.regiao ?? existente?.regiao });
      return { enviada: true, jaAbordado: false, texto, leadId: lead.id, chatId: whatsapp.idPorNumero(empresa.whatsapp) };
    } finally {
      emAndamento.delete(chave);
    }
  }

  return { abordar };
}
