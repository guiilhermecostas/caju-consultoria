// Lembretes de reunião: 3 h, 1 h e 20 min antes, por e-mail e por WhatsApp (o número conectado na aba Suporte).
// Roda num intervalo curto, em UM processo; a garantia de "nunca avisar duas vezes" está no banco (reservarLembrete), então
// até dois processos juntos não duplicam. Cancelada = não avisa. Passou da janela (shared/lembretes.js) = nunca manda atrasado.
// O WhatsApp desconectado ou no limite por minuto não gasta tentativa de um jeito que perca o aviso: tenta de novo na janela.
import { CANAIS_LEMBRETE, lembreteDevido } from '../../shared/lembretes.js';
import { ErroHttp } from '../lib/erros.js';
import { emailLembrete, mensagemLembreteWhatsapp } from '../mailer/modelos.js';

const ESPERA_ENTRE_TENTATIVAS_MS = 60_000;

export function criarServicoLembretes({ repo, mailer, whatsapp, config, relogio = () => new Date(), log = console }) {
  let timer = null;
  let rodando = false;
  const depois = new Map(); // `${id}|${tipo}|${canal}` → instante (ms) a partir do qual pode tentar de novo
  const avisados = new Set(); // evita repetir a mesma linha de aviso no log a cada tique

  const avisarUmaVez = (chave, texto) => {
    if (avisados.has(chave)) return;
    avisados.add(chave);
    if (avisados.size > 500) avisados.clear();
    log.warn(texto);
  };

  async function enviarCanal(ag, tipo, canal, restanteMin, agora) {
    const chave = `${ag.id}|${tipo}|${canal}`;
    if ((depois.get(chave) ?? 0) > +agora) return false;
    if (canal === 'whatsapp') {
      if (!ag.whatsapp) return false; // reuniões antigas podem não ter o número
      if (whatsapp.estado().estado !== 'conectado') {
        avisarUmaVez(`desc|${chave}`, `[lembretes] WhatsApp desconectado: o lembrete de ${tipo} por WhatsApp espera a conexão (reunião ${ag.id}).`);
        return false; // não reserva: volta a tentar no próximo tique, enquanto a janela estiver aberta
      }
    }
    const reservou = await repo.reservarLembrete({ agendamentoId: ag.id, tipo, canal, agora });
    if (!reservou) return false;

    const cfg = { siteUrl: config.siteUrl, agora };
    let estado = 'enviado';
    try {
      if (canal === 'email') await mailer.enviar({ para: ag.email, ...emailLembrete(ag, cfg, tipo, restanteMin), chaveIdempotencia: `lembrete-${ag.id}-${tipo}` });
      else await whatsapp.iniciarConversa(ag.whatsapp, mensagemLembreteWhatsapp(ag, cfg, tipo, restanteMin), { auto: true });
    } catch (erro) {
      const codigo = erro instanceof ErroHttp ? erro.codigo : 'ERRO';
      estado = codigo === 'SEM_WHATSAPP' || codigo === 'DADOS_INVALIDOS' ? 'ignorado' : 'falhou';
      if (estado === 'falhou') depois.set(chave, +agora + ESPERA_ENTRE_TENTATIVAS_MS); // até MAX_TENTATIVAS_LEMBRETE vezes, uma por minuto, enquanto a janela estiver aberta
      log.error(`[lembretes] ${canal} ${tipo} da reunião ${ag.id} não saiu (${codigo}): ${erro.message}`);
    }
    await repo.concluirLembrete({ agendamentoId: ag.id, tipo, canal, estado, agora: relogio() });
    return estado === 'enviado';
  }

  /** Um passo: olha as próximas reuniões e envia o que está na hora. Devolve quantos avisos saíram. */
  async function tique() {
    if (rodando) return 0;
    rodando = true;
    let enviados = 0;
    try {
      const agora = relogio();
      const proximas = await repo.listarAgendamentos({ filtro: 'proximos', agora, limite: 200 }); // já vem só confirmadas, da mais próxima para a mais distante
      for (const ag of proximas) {
        const restanteMin = (+new Date(ag.inicio) - +agora) / 60_000;
        if (restanteMin > 181) break; // o resto está mais longe ainda
        const l = lembreteDevido(restanteMin);
        if (!l) continue;
        for (const canal of CANAIS_LEMBRETE) if (await enviarCanal(ag, l.id, canal, restanteMin, agora)) enviados += 1;
      }
      for (const [k, t] of depois) if (t <= +agora - 3_600_000) depois.delete(k); // limpeza
    } catch (erro) {
      log.error('[lembretes] falha no ciclo:', erro.message);
    } finally {
      rodando = false;
    }
    return enviados;
  }

  return {
    tique,
    /** Liga o relógio (chamado só pelo servidor de verdade; os testes chamam tique() à mão). */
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
