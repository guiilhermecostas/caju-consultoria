// Aviso AUTOMÁTICO ao CLIENTE, pelo WhatsApp, 30 minutos antes do retorno combinado:
// "Olá, tudo bem? Quando estiver faltando cerca de 5 minutos do horário combinado eu já entro em contato, combinado?"
// Regras (todas decididas aqui, no servidor):
//  · só retorno pendente; sai quando faltam entre 10 e 30 min (nunca atrasado: aviso velho só atrapalha);
//  · só das 07:00 às 21:00 (São Paulo) e só com o WhatsApp conectado; sem número de WhatsApp no cadastro, não há o que fazer;
//  · quem pediu para NÃO ser procurado (bloqueio permanente da prospecção automática) não recebe;
//  · a garantia de "uma vez só" está no banco (reservarAvisoClienteRetorno é atômico). Remarcar o retorno zera o aviso (ver crm.editarRetorno).
//  · falha de envio devolve a reserva e tenta de novo no minuto seguinte, no máximo 3 vezes.
// A resposta do cliente cai na aba Suporte como qualquer outra conversa (quem ligou vê e responde).
import { AVISO_CLIENTE_RETORNO, TEXTO_AVISO_CLIENTE_RETORNO } from '../../shared/retornos.js';
import { chaveZap } from '../../shared/zap.js';
import { ErroHttp } from '../lib/erros.js';
import { horaSP } from '../lib/tempo.js';

const MIN = 60_000;
const MAX_TENTATIVAS = 3;
export const JANELA_ENVIO = Object.freeze({ inicioH: 7, fimH: 21 });
const AUTOR = 'Atendimento automático (WhatsApp)';

export function criarServicoAvisoClienteRetornos({ repo, whatsapp, crm, config, relogio = () => new Date(), log = console }) {
  let timer = null;
  let rodando = false;
  const tentativas = new Map(); // `${id}|${quando}` → { n, depois }
  let avisouDesconectado = false;

  async function avisar(r, agora) {
    const chave = `${r.id}|${r.quando}`;
    const t = tentativas.get(chave) ?? { n: 0, depois: 0 };
    if (t.n >= MAX_TENTATIVAS || t.depois > +agora) return false;
    const lead = await repo.obterLead(r.lead_id);
    if (!lead?.whatsapp) return false; // sem número: nada a fazer (e não reserva)
    if (await repo.numeroBloqueado(chaveZap(lead.whatsapp), new Date(+agora + MIN).toISOString())) return false; // pediu para parar: nunca
    if (!(await repo.reservarAvisoClienteRetorno(r.id, agora))) return false; // já avisado, concluído ou apagado
    try {
      await whatsapp.iniciarConversa(lead.whatsapp, TEXTO_AVISO_CLIENTE_RETORNO, { auto: true });
    } catch (erro) {
      const codigo = erro instanceof ErroHttp ? erro.codigo : 'ERRO';
      if (codigo === 'SEM_WHATSAPP' || codigo === 'DADOS_INVALIDOS') {
        log.warn(`[retornos] ${lead.id}: o número não tem WhatsApp; aviso do retorno ${r.id} dispensado.`); // continua reservado: não adianta repetir
        return false;
      }
      tentativas.set(chave, { n: t.n + 1, depois: +agora + MIN });
      await repo.atualizarRetorno(r.id, { cliente_avisado_em: null }); // devolve a reserva: a próxima tentativa pode avisar
      log.error(`[retornos] aviso ao cliente do retorno ${r.id} não saiu (tentativa ${t.n + 1} de ${MAX_TENTATIVAS}): ${erro.message}`);
      return false;
    }
    tentativas.delete(chave);
    try {
      await crm.anotarPara(lead.id, AUTOR, 'Avisou o cliente pelo WhatsApp que o retorno é daqui a pouco (30 min antes do horário combinado)');
    } catch (erro) {
      log.error('[retornos] aviso enviado, mas não anotou no cliente:', erro.message);
    }
    return true;
  }

  /** Um passo: avisa os retornos que entraram na janela. Devolve quantas mensagens saíram. */
  async function tique() {
    if (rodando || !config.retornos.avisoCliente) return 0;
    rodando = true;
    let enviados = 0;
    try {
      const agora = relogio();
      const h = horaSP(agora);
      if (h < JANELA_ENVIO.inicioH || h >= JANELA_ENVIO.fimH) return 0;
      if (whatsapp.estado().estado !== 'conectado') {
        if (!avisouDesconectado) log.warn('[retornos] WhatsApp desconectado: o aviso automático aos clientes espera a conexão.');
        avisouDesconectado = true;
        return 0;
      }
      avisouDesconectado = false;
      const devidos = await repo.listarRetornos({
        feito: false,
        semAvisoCliente: true,
        desde: new Date(+agora + AVISO_CLIENTE_RETORNO.minimoMin * MIN),
        ate: new Date(+agora + AVISO_CLIENTE_RETORNO.antesMin * MIN),
        limite: 200,
      });
      for (const r of devidos) if (await avisar(r, agora)) enviados += 1;
      for (const [k, t] of tentativas) if (t.depois <= +agora - 3_600_000) tentativas.delete(k); // limpeza
    } catch (erro) {
      log.error('[retornos] falha no aviso aos clientes:', erro.message);
    } finally {
      rodando = false;
    }
    return enviados;
  }

  return {
    tique,
    /** Liga o relógio (só o servidor de verdade; os testes chamam tique() à mão). */
    iniciar(intervaloMs = 30_000) {
      if (timer) return;
      timer = setInterval(() => tique(), intervaloMs);
      timer.unref?.();
      tique();
    },
    parar() {
      clearInterval(timer);
      timer = null;
    },
  };
}
