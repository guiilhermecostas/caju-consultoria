import { semEmailReal } from '../../shared/crm.js';
// Três implementações da mesma interface: enviar({ para, assunto, html, texto, anexos, chaveIdempotencia }).
//  · resend   → produção (API do Resend)
//  · memoria  → testes (guarda o que seria enviado)
//  · console  → desenvolvimento sem chave (mostra o e-mail no terminal, inclusive o código do admin)

export function criarMailerResend({ chave, remetente, responderPara }) {
  return {
    nome: 'resend',
    async enviar({ para, assunto, html, texto, anexos, chaveIdempotencia }) {
      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${chave}`,
          'Content-Type': 'application/json',
          ...(chaveIdempotencia ? { 'Idempotency-Key': chaveIdempotencia } : {}),
        },
        body: JSON.stringify({
          from: remetente,
          to: [para],
          subject: assunto,
          html,
          text: texto,
          ...(responderPara ? { reply_to: responderPara } : {}),
          ...(anexos?.length ? { attachments: anexos } : {}),
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!resp.ok) {
        const corpo = await resp.json().catch(() => ({}));
        throw new Error(`resend:${resp.status}:${corpo?.name ?? 'erro'}`);
      }
    },
  };
}

export function criarMailerMemoria() {
  const enviados = [];
  const mailer = {
    nome: 'memoria',
    enviados,
    falhar: false, // testes ligam isto para simular o Resend fora do ar
    async enviar(msg) {
      if (mailer.falhar) throw new Error('resend:500:simulado');
      enviados.push(structuredClone(msg));
    },
  };
  return mailer;
}

export function criarMailerConsole(log = console) {
  return {
    nome: 'console',
    async enviar({ para, assunto, texto }) {
      log.info(`\n[e-mail de desenvolvimento] para: ${para}\nassunto: ${assunto}\n${texto}\n`);
    },
  };
}

/**
 * Envolve o mailer: e-mail para um endereço "sem e-mail" (cliente que combinou só pelo WhatsApp, ver shared/crm.js) é dispensado
 * sem erro. Todos os serviços (agenda, lembretes, remarcação) usam este mailer e não precisam saber disso.
 */
export function semEnderecoFalso(mailer) {
  return new Proxy(mailer, {
    get(alvo, nome) {
      if (nome !== 'enviar') return Reflect.get(alvo, nome);
      return async (mensagem) => (semEmailReal(mensagem?.para) ? { ignorado: true } : alvo.enviar(mensagem));
    },
  });
}
