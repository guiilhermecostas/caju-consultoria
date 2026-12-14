// Modo SDR da SDR IA: regras que o front e o servidor compartilham (fonte única, como shared/sdr.js).
// O modo busca empresas sozinho, cria um site pré-pronto a partir do Instagram delas e chama UMA empresa nova a cada 10 minutos.
import { LIMITES_SDR } from './sdr.js';

/** Uma empresa nova a cada tantos minutos (pedido da dona). */
export const INTERVALO_MIN = 10;
/** O que NUNCA se negocia: sem estes três a empresa não é chamada. Só aparecem na tela como regras fixas. */
export const REGRAS_FIXAS = Object.freeze(['Tem Instagram', 'Tem WhatsApp', 'Está aberta no momento do envio']);
export const LIMITES_SDRAUTO = Object.freeze({ segmento: LIMITES_SDR.segmento, local: LIMITES_SDR.local, fila: 60, recentes: 20, tentativasSite: 2, tentativasPreparo: 3, validadeFilaH: 48 });

export const ESTADOS_FILA = Object.freeze(['espera', 'criando', 'site-pronto', 'enviada', 'descartada']);
/** Por que uma empresa saiu da fila (igual ao CHECK do banco; um teste confere). */
export const MOTIVOS_DESCARTE = Object.freeze({
  'no-crm': 'Já é cliente do CRM',
  bloqueado: 'Pediu para não ser procurado',
  'reuniao-marcada': 'Já tem reunião marcada',
  'em-followup': 'Já está em conversa de follow-up',
  'contatada-recentemente': 'Foi procurada há pouco tempo',
  'sem-whatsapp': 'O número não tem WhatsApp',
  'falha-site': 'Não consegui criar o site',
  expirou: 'Ficou muito tempo na fila',
  'busca-mudou': 'Você mudou a busca',
});
export const IDS_MOTIVOS_DESCARTE = Object.freeze(Object.keys(MOTIVOS_DESCARTE));

/** O que a tela mostra para cada empresa (a situação vem do servidor). */
export const ROTULO_SITUACAO = Object.freeze({
  espera: 'Na fila',
  criando: 'Criando o site',
  'site-pronto': 'Site pronto, esperando abrir',
  enviada: 'Mensagem enviada',
  conversando: 'Conversando',
  reuniao: 'Reunião marcada',
  encerrada: 'Conversa encerrada',
  descartada: 'Descartada',
});

/** Endereço do link curto: `<site>/l/<código>`. O código tem 8 letras e números. */
export const CODIGO_LINK = /^[0-9A-Za-z]{6,16}$/;
