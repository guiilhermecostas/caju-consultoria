// Fonte única das opções e regras da agenda. Importada pelo servidor (validação) e pelo site (formulário).
// Mudou aqui, mudou nos dois lados. O banco (supabase/migrations) repete os códigos em CHECKs como defesa extra.

export const EQUIPES = [
  { valor: '1', rotulo: '1 · somente eu' },
  { valor: '2-5', rotulo: '2 a 5 pessoas' },
  { valor: '6-10', rotulo: '6 a 10 pessoas' },
  { valor: '11-25', rotulo: '11 a 25 pessoas' },
  { valor: '26+', rotulo: '26 ou mais pessoas' },
];

export const FATURAMENTOS = [
  { valor: '0-5k', rotulo: 'R$ 0 a 5 mil' },
  { valor: '5k-10k', rotulo: 'R$ 5 a 10 mil' },
  { valor: '10k-30k', rotulo: 'R$ 10 a 30 mil' },
  { valor: '30k-50k', rotulo: 'R$ 30 a 50 mil' },
  { valor: '50k-100k', rotulo: 'R$ 50 a 100 mil' },
  { valor: '100k-250k', rotulo: 'R$ 100 a 250 mil' },
  { valor: '250k-500k', rotulo: 'R$ 250 a 500 mil' },
  { valor: '500k-1M', rotulo: 'R$ 500 mil a 1 milhão' },
  { valor: '1M+', rotulo: 'Mais de R$ 1 milhão' },
];

// "Interesse" vem dos botões "Quero meu site" etc. É opcional e só aceita estes valores.
export const SERVICOS = ['Site profissional', 'Do Instagram ao site', 'Contato e agenda', 'Consultoria com IA', 'Tráfego pago'];

export const AGENDA = Object.freeze({
  fuso: 'America/Sao_Paulo',
  horaInicio: 9, // primeira reunião 09:00
  horaFim: 18, // a última termina às 18:00 (começa 17:30)
  duracaoMin: 30,
  diasAFrente: 7, // D+1 até D+7 (hoje não entra)
});

// Encaixe: reunião incluída pelo painel, em qualquer dia (de hoje até 1 ano à frente) e a QUALQUER hora do dia, até de madrugada.
// A grade mostra de 30 em 30 min (00:00 a 23:30); além dela dá para digitar o minuto exato (ex.: 04:10). O site continua em AGENDA.
/** Remarcar pelo atendimento automático do WhatsApp (o cliente escolhe sozinho, dentro da grade do site). */
export const REMARCAR = Object.freeze({
  diasAFrente: 30, // de hoje até hoje + 30 dias
  antecedenciaMin: 60, // o novo horário precisa começar daqui a pelo menos 1 hora
  maxPorDia: 3, // no máximo 3 remarcações automáticas da mesma reunião a cada 24 h
});

/**
 * Prospecção automática: depois de uma ligação não atendida o WhatsApp manda uma mensagem e conduz a conversa até combinar o
 * melhor dia e horário do RETORNO (um retorno do CRM para quem ligou). Tudo no relógio de São Paulo.
 */
export const PROSPECCAO = Object.freeze({
  antecedenciaMin: 10, // o retorno combinado começa daqui a pelo menos 10 min (dá tempo de abrir o cliente; o aviso sai 5 min antes)
  diasAFrente: 14, // de hoje até hoje + 14 dias, nas janelas de 30 min da agenda (09:00 a 17:30)
  envioInicioH: 8, // mensagens por iniciativa nossa (abertura e lembretes) só entre 08:00 e 20:00
  envioFimH: 20,
  toquesMax: 3, // lembretes depois da abertura, se o cliente não responde (nunca mais que isso)
  lidoEsperaMin: 30, // viu e não respondeu: próximo lembrete 30 min depois de ver
  naoLidoEsperaMin: 180, // não dá para saber se viu (recibo desligado): próximo lembrete em 3 h
  vidaMaxH: 48, // depois de 48 h sem desfecho a conversa se encerra
  novaProspeccaoDias: 3, // não abre outra conversa com o mesmo número antes disto
  recusaBloqueioDias: 30, // quem recusou (duas vezes) não é procurado por 30 dias; quem pediu para parar, nunca mais
  mudancasMax: 3, // o cliente pode mudar o horário combinado até 3 vezes
  botPorProspeccao: 14, // teto de mensagens automáticas por conversa
  botPorHora: 12,
});

export const ENCAIXE = Object.freeze({
  horaInicio: 0, // primeira da grade: 00:00
  horaFim: 24, // a última da grade começa 23:30
  diasAFrente: 365, // de hoje até hoje + 365 dias
});

export const rotuloDe = (lista, valor) => lista.find((o) => o.valor === valor)?.rotulo ?? valor;
