// Aviso automático dos retornos do CRM ("ligar de novo ao cliente neste dia e horário"): 5 minutos antes do horário, um e-mail
// para quem ficou de ligar. Roda num intervalo curto em UM processo; a garantia de "nunca avisar duas vezes" está no banco
// (reservarAvisoRetorno é atômico), então até dois processos juntos não duplicam. Concluído/cancelado = não avisa. Passou de 30 min
// do horário = nunca manda atrasado (o painel mostra os atrasados). Remarcar ou trocar quem liga zera o aviso (ver crm.editarRetorno).
// Falha de e-mail devolve a reserva e tenta de novo no minuto seguinte, no máximo 3 vezes.
import { AVISO_RETORNO } from '../../shared/retornos.js';
import { formatarTelefone, numeroParaLigar, telefoneParaLigar } from '../../shared/ligacao.js';
import { emailRetorno } from '../mailer/modelos.js';

const MIN = 60_000;
const MAX_TENTATIVAS = 3;

export function criarServicoAvisoRetornos({ repo, equipe, mailer, config, relogio = () => new Date(), log = console }) {
  let timer = null;
  let rodando = false;
  const tentativas = new Map(); // `${id}|${quando}` → { n, depois }

  const telefoneDoCliente = (lead) => {
    const t = telefoneParaLigar(lead.whatsapp, lead.telefone);
    return t ? formatarTelefone(numeroParaLigar(t).digitos) : (lead.telefone ?? '');
  };

  async function avisar(r, agora) {
    const chave = `${r.id}|${r.quando}`;
    const t = tentativas.get(chave) ?? { n: 0, depois: 0 };
    if (t.n >= MAX_TENTATIVAS || t.depois > +agora) return false;
    const reservado = await repo.reservarAvisoRetorno(r.id, agora);
    if (!reservado) return false; // já avisado, concluído ou apagado
    const lead = await repo.obterLead(r.lead_id);
    if (!lead) return false;
    const pessoa = (await equipe.pessoas()).find((p) => p.email === r.responsavel_email);
    try {
      await mailer.enviar({
        para: r.responsavel_email,
        ...emailRetorno({ nome: pessoa?.nome ?? r.responsavel_email.split('@')[0], cliente: lead.nome, quando: r.quando, nota: r.nota, telefone: telefoneDoCliente(lead), url: `${config.siteUrl}/admin#crm` }),
        chaveIdempotencia: `retorno-${r.id}-${Date.parse(r.quando)}`,
      });
      tentativas.delete(chave);
      return true;
    } catch (erro) {
      tentativas.set(chave, { n: t.n + 1, depois: +agora + MIN });
      await repo.atualizarRetorno(r.id, { avisado_em: null }); // devolve a reserva: a próxima tentativa pode avisar
      log.error(`[retornos] e-mail do retorno ${r.id} não saiu (tentativa ${t.n + 1} de ${MAX_TENTATIVAS}): ${erro.message}`);
      return false;
    }
  }

  /** Um passo: avisa os retornos que entraram na janela. Devolve quantos e-mails saíram. */
  async function tique() {
    if (rodando) return 0;
    rodando = true;
    let enviados = 0;
    try {
      const agora = relogio();
      const devidos = await repo.listarRetornos({
        feito: false,
        semAviso: true,
        ate: new Date(+agora + AVISO_RETORNO.antesMin * MIN),
        desde: new Date(+agora - AVISO_RETORNO.atrasoMaxMin * MIN),
        limite: 200,
      });
      for (const r of devidos) if (await avisar(r, agora)) enviados += 1;
      for (const [k, t] of tentativas) if (t.depois <= +agora - 3_600_000) tentativas.delete(k); // limpeza
    } catch (erro) {
      log.error('[retornos] falha no ciclo:', erro.message);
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
