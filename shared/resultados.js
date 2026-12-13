// Resultado da reunião: depois que a reunião acontece, a equipe diz se HOUVE VENDA, se NÃO HOUVE ou se a venda está AGENDADA para fechar
// num dia combinado. Se não vendeu, a SDR IA faz o follow-up pelo WhatsApp para entender o motivo e tentar fechar.
// Fonte única para o navegador e o servidor. Nada aqui depende de relógio nem de rede.
import { SERVICOS } from './opcoes.js';

export const RESULTADOS = Object.freeze({
  vendeu: 'Vendeu',
  'nao-vendeu': 'Não vendeu',
  'venda-agendada': 'Venda agendada',
});
export const IDS_RESULTADOS = Object.freeze(Object.keys(RESULTADOS));

/** Serviços que a pessoa escolhe na tela (a lista do site + "Outro", que abre um campo de texto). */
export const SERVICOS_VENDA = Object.freeze([...SERVICOS, 'Outro']);

export const LIMITES_RESULTADO = Object.freeze({
  servico: 120,
  motivo: 500, // anotação da equipe sobre o que aconteceu
  parcelasMax: 24,
  diasAteFechar: 90, // a venda agendada pode ser para até 90 dias à frente
  pendentesNaTela: 100, // reuniões que já passaram e ainda sem resultado
});

/** Por que o cliente não fechou (o que a SDR IA descobre no follow-up; a equipe também pode marcar). */
export const MOTIVOS_CLIENTE = Object.freeze({
  preco: 'Preço / investimento',
  momento: 'Não é o momento',
  socio: 'Precisa falar com o sócio ou outra pessoa',
  concorrente: 'Está avaliando outra opção',
  duvida: 'Ficou com dúvida sobre o serviço',
  'sem-interesse': 'Sem interesse',
  outro: 'Outro motivo',
});
export const IDS_MOTIVOS_CLIENTE = Object.freeze(Object.keys(MOTIVOS_CLIENTE));

/** Follow-up automático da SDR IA depois de "Não vendeu". Mensagens só por iniciativa nossa dentro do horário e com teto. */
export const FOLLOWUP = Object.freeze({
  primeiraEsperaMin: 120, // a 1ª mensagem sai 2 h depois de a equipe registrar o resultado (ou na próxima janela permitida)
  intervalosH: Object.freeze([24, 48, 96]), // espera depois de cada mensagem sem resposta: até 3 lembretes (a conversa para por aí)
  envioInicioH: 8,
  envioFimH: 20,
  vidaMaxDias: 10, // depois de 10 dias a conversa se encerra
  botPorConversa: 16, // teto de mensagens automáticas por conversa
  botPorHora: 10,
  recusaBloqueioDias: 30, // "sem interesse" dito duas vezes: 30 dias sem ser procurado. "Pare" = nunca mais.
  diasParaFechar: 60, // quando o cliente diz um dia para fechar, vale até 60 dias à frente
  retornoInicioH: 9, // retorno combinado pelo follow-up: 09:00 às 17:30
  retornoFimH: 18,
});

export const rotuloResultado = (id) => RESULTADOS[id] ?? id;
export const rotuloMotivoCliente = (id) => MOTIVOS_CLIENTE[id] ?? id;

const ESTADOS_FOLLOWUP = Object.freeze({
  pendente: 'SDR IA vai mandar a 1ª mensagem',
  enviando: 'SDR IA enviando a mensagem',
  aguardando: 'SDR IA esperando o cliente responder',
  conversando: 'SDR IA conversando com o cliente',
});
const FIM_FOLLOWUP = Object.freeze({
  'pediu-parar': 'Cliente pediu para não ser mais procurado',
  recusou: 'Cliente não quer seguir (sem novas tentativas por 30 dias)',
  'sem-resposta': 'Cliente não respondeu ao follow-up',
  expirou: 'Sem desfecho em 10 dias',
  'equipe-assumiu': 'A equipe assumiu a conversa',
  'passou-para-equipe': 'Passou para a equipe continuar',
  'sem-whatsapp': 'Número sem WhatsApp',
  'falha-envio': 'Não foi possível enviar a mensagem',
  vendeu: 'Venda registrada',
  'venda-agendada': 'Cliente combinou o dia de fechar',
  'retorno-marcado': 'Cliente combinou uma nova conversa',
  'reuniao-marcada': 'Cliente marcou uma nova reunião',
  'resultado-mudou': 'O resultado da reunião mudou',
});
/** Texto curto do andamento do follow-up para a lista de reuniões. */
export const rotuloFollowup = (estado, motivoFim) => (estado === 'encerrado' ? `Follow-up encerrado: ${FIM_FOLLOWUP[motivoFim] ?? 'encerrado'}` : (ESTADOS_FOLLOWUP[estado] ?? 'Follow-up em andamento'));
/** Por que o follow-up automático NÃO começou (o que a equipe lê logo depois de marcar "Não vendeu"). */
export const NAO_INICIOU_FOLLOWUP = Object.freeze({
  desligado: 'O follow-up automático está desligado no servidor.',
  'sem-whatsapp': 'O cliente não tem celular com WhatsApp cadastrado.',
  'pediu-parar': 'Este número pediu para não ser procurado.',
  'em-atendimento': 'Este número já está em outro atendimento automático.',
  'reuniao-marcada': 'O cliente já tem outra reunião marcada.',
  teto: 'O limite de conversas automáticas de hoje foi atingido.',
  erro: 'Não foi possível iniciar agora. Tente de novo mais tarde.',
});
