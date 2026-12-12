// Discador em lista: regras que não dependem da tela (fila, estados e textos). A tela está em src/admin/discador.js.
// Cada item é um cliente do CRM. Quem decide o telefone e confere os limites é o servidor, uma ligação por vez; aqui só se
// organiza a ORDEM e se anota o que aconteceu com cada contato.
import { formatarDuracao } from './ligacao.js';

export const DISCADOR = Object.freeze({
  toqueSeg: 25, // quanto o telefone do cliente pode tocar antes de desligar e passar para o próximo
  pausaEntreMs: 1000, // respiro entre o fim de uma ligação e o começo da próxima
  maxItens: 100, // uma lista nunca passa disso (o teto diário de ligações é outro, do servidor)
  esperaLimiteMs: 20_000, // se o servidor pedir calma (muitas ligações no minuto), espera isto e tenta de novo
  tentativasLimite: 3,
});

/** `final`: o contato já foi resolvido (não volta para a fila sozinho). `tom` só escolhe a cor na tela. */
export const STATUS_ITEM = Object.freeze({
  pendente: { rotulo: 'Na fila', final: false, tom: 'neutro' },
  ligando: { rotulo: 'Chamando…', final: false, tom: 'laranja' },
  'em-ligacao': { rotulo: 'Em ligação', final: false, tom: 'verde' },
  atendeu: { rotulo: 'Atendeu', final: true, tom: 'verde' },
  'sem-resposta': { rotulo: 'Não atendeu', final: true, tom: 'amarelo' },
  'nao-completou': { rotulo: 'Não completou', final: true, tom: 'amarelo' },
  pulada: { rotulo: 'Pulada', final: true, tom: 'cinza' },
  'sem-telefone': { rotulo: 'Sem telefone válido', final: true, tom: 'vermelho' },
  cancelada: { rotulo: 'Não ligada', final: true, tom: 'cinza' },
});

export const proximoPendente = (itens) => itens.find((i) => i.status === 'pendente') ?? null;

/** Contagens para a barra de progresso e o resumo final. */
export function resumoDaFila(itens) {
  const conta = (...ids) => itens.filter((i) => ids.includes(i.status)).length;
  const feitas = itens.filter((i) => STATUS_ITEM[i.status]?.final).length;
  return {
    total: itens.length,
    feitas,
    pendentes: conta('pendente', 'ligando', 'em-ligacao'),
    atendeu: conta('atendeu'),
    semResposta: conta('sem-resposta', 'nao-completou'),
    puladas: conta('pulada'),
    semTelefone: conta('sem-telefone'),
    naoLigadas: conta('cancelada'),
  };
}

/** "Atendeu · 0:49", "Não atendeu · tocou 25 s", "Sem telefone válido". */
export function rotuloDoItem(item) {
  const base = STATUS_ITEM[item.status]?.rotulo ?? '';
  if (item.status === 'atendeu' && item.duracao > 0) return `${base} · ${formatarDuracao(item.duracao)}`;
  if (item.status === 'sem-resposta') return `${base} · tocou ${DISCADOR.toqueSeg} s`;
  return base;
}

/** O que a ligação automática devolveu → estado do item e se a lista pode seguir sozinha. */
export function aplicarDesfecho(item, saida) {
  switch (saida.tipo) {
    case 'atendeu':
      return Object.assign(item, { status: 'atendeu', duracao: saida.duracao ?? 0, ligacaoId: saida.ligacaoId ?? null, msg: '' }), { seguir: true };
    case 'sem-resposta':
    case 'nao-completou':
    case 'pulada':
      return Object.assign(item, { status: saida.tipo, duracao: 0, ligacaoId: saida.ligacaoId ?? null, msg: '' }), { seguir: true };
    default: {
      // Erro. Só segue sozinho o que é problema DESTE contato (telefone que não dá para discar / cliente que sumiu do CRM).
      const doContato = saida.codigo === 'NUMERO_INVALIDO' || saida.status === 404;
      if (doContato) return Object.assign(item, { status: 'sem-telefone', msg: saida.mensagem ?? '' }), { seguir: true };
      // Qualquer outro (microfone, telefonia fora do ar, limite do dia, sessão): o contato volta à fila e a lista PAUSA com o motivo.
      return Object.assign(item, { status: 'pendente', msg: '' }), { seguir: false, motivo: saida.mensagem ?? 'Não foi possível ligar agora.' };
    }
  }
}
