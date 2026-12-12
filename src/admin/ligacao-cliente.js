// Ligar para um CLIENTE DO CRM (cartão do cliente, lista de retornos e resultados do SDR). Quem escolhe o telefone é o servidor
// (WhatsApp primeiro, depois o fixo); aqui só se decide se vale mostrar o botão e o que explicar quando não dá para ligar.
import { numeroParaLigar, telefoneParaLigar } from '../../shared/ligacao.js';
import { avisar } from './ui.js';

/** Por que não dá para ligar para este cliente (null = dá). */
export function motivoSemLigacaoDoCliente(c) {
  if (telefoneParaLigar(c?.whatsapp, c?.telefone)) return null;
  if (c?.whatsapp || c?.telefone) return 'Só dá para ligar para telefones do Brasil (celular ou fixo com DDD). Confira o número no cartão do cliente.';
  return 'Este cliente ainda não tem telefone cadastrado.';
}

/**
 * Cria o botão "Ligar". `cliente()` devolve os dados atuais (id, nome, whatsapp, telefone), `preparar()` devolve o id do cliente no CRM
 * (no SDR isso salva o contato antes). Sem telefone brasileiro o botão continua clicável e explica o motivo (um botão mudo parece quebrado).
 */
export function ligarParaCliente({ ligacao, cliente, aoFim, antes }) {
  return async () => {
    const c = cliente();
    const motivo = motivoSemLigacaoDoCliente(c);
    if (motivo) {
      avisar(motivo, 'erro');
      return;
    }
    if (ligacao.ocupada()) {
      avisar('Já existe uma ligação em andamento. Termine ela antes de começar outra.', 'erro');
      return;
    }
    const id = antes ? await antes(c) : c.id;
    if (!id) return;
    const alvo = numeroParaLigar(telefoneParaLigar(c.whatsapp, c.telefone));
    ligacao.ligar({ lead: id, nome: c.nome, telefone: alvo?.digitos ?? '', aoFim });
  };
}
