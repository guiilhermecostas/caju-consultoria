// CRM: as etapas do quadro e a chave que impede o mesmo contato de entrar duas vezes. Usado por front e servidor.

export const ETAPAS = Object.freeze([
  { id: 'primeiro-contato', rotulo: 'Primeiro contato', ajuda: 'Abordado ou ainda sem resposta' },
  { id: 'lead-quente', rotulo: 'Lead quente', ajuda: 'Respondeu e tem interesse' },
  { id: 'reuniao-agendada', rotulo: 'Reunião agendada', ajuda: 'Tem conversa marcada com o Closer' },
  { id: 'vendido', rotulo: 'Vendido', ajuda: 'Fechou' },
  { id: 'recuperacao', rotulo: 'Recuperação', ajuda: 'Esfriou ou perdeu: tentar de novo depois' },
]);
export const IDS_ETAPAS = Object.freeze(ETAPAS.map((e) => e.id));
export const ETAPA_INICIAL = 'primeiro-contato';
export const rotuloEtapa = (id) => ETAPAS.find((e) => e.id === id)?.rotulo ?? id;

/** Cores das etiquetas: nomes fixos (o CSS mapeia cada um). Nunca se aceita cor livre vinda do navegador. */
export const CORES_ETIQUETA = Object.freeze(['laranja', 'amarelo', 'verde', 'azul', 'roxo', 'rosa', 'vermelho', 'cinza']);
export const LIMITES_ETIQUETAS = Object.freeze({ total: 40, porLead: 12, nome: 30 });
/** Sugestões para criar com um toque. */
export const ETIQUETAS_SUGERIDAS = Object.freeze([
  { nome: 'Entregue', cor: 'verde' },
  { nome: 'Aguardando entrega', cor: 'amarelo' },
  { nome: 'Pagamento pendente', cor: 'vermelho' },
  { nome: 'Cliente ativo', cor: 'azul' },
]);

const semAcento = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Identifica um contato: WhatsApp (só dígitos) → Instagram → nome + endereço.
 * Dois cartões com a mesma chave são o mesmo contato.
 */
export function chaveLead({ whatsapp, instagram, nome, endereco }) {
  const zap = String(whatsapp ?? '').replace(/\D/g, '');
  if (zap.length >= 10 && zap.length <= 15) return `wa:${zap}`;
  const ig = String(instagram ?? '').replace(/^@/, '').trim().toLowerCase();
  if (/^[a-z0-9._]{1,30}$/.test(ig)) return `ig:${ig}`;
  return `nm:${semAcento(nome)}|${semAcento(endereco)}`.slice(0, 200);
}

/**
 * Quem combina a videochamada só pelo WhatsApp não tem e-mail no cadastro. A agenda exige um e-mail, então usamos um endereço
 * que NUNCA existe (.invalid é reservado para isso): o servidor reconhece e não tenta enviar e-mail para ele (o link vai pelo WhatsApp).
 */
export const DOMINIO_SEM_EMAIL = 'whatsapp.invalid';
export const emailDoWhatsapp = (numero) => `${String(numero ?? '').replace(/\D/g, '').slice(0, 15)}@${DOMINIO_SEM_EMAIL}`;
export const semEmailReal = (email) => String(email ?? '').toLowerCase().endsWith(`@${DOMINIO_SEM_EMAIL}`);
