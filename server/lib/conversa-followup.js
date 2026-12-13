// Leitura do que o cliente responde ao follow-up depois de uma reunião sem venda (português do Brasil). Funções PURAS: texto entra, dados saem.
// Como na prospecção, serve de DUAS formas: (1) é a camada de SEGURANÇA, que vale sempre (quem pede para parar é obedecido por regra fixa,
// mesmo que a IA não perceba); (2) é o plano B quando a IA está desligada, sem chave ou fora do ar: a conversa segue com frases prontas.
// Nada aqui executa o texto, consulta banco ou chama IA.
import { lerQuando, normalizar, parteAfirmativa, simOuNao } from './conversa-remarcar.js';
import { agradeceu, fezPergunta, querHumano, querParar, recusou } from './conversa-prospeccao.js';

/** O que travou a decisão (a ordem importa: a primeira que casar vence; preço e outra opção são os mais específicos). */
const MOTIVOS = [
  ['preco', /\b(caro|cara|muito caro|preco|precos|valor|valores|investimento|orcamento|custa|custo|dinheiro|grana|caixa|financeiro|apertad[oa]|desconto|parcel\w+|pesou no bolso|fora do (meu )?orcamento|nao tenho (como pagar|condicoes))\b/],
  ['concorrente', /\b(outra (agencia|empresa|proposta|opcao|pessoa)|outro (orcamento|fornecedor|profissional)|concorrente|ja (contratei|fechei|tenho (agencia|alguem|quem))|ja temos (agencia|alguem|quem)|estou (vendo|olhando|comparando|avaliando)|comparando|cotando|cotacao)\b/],
  ['socio', /\b(socio|socia|esposa|marido|mulher|conjuge|diretor|diretora|chefe|gerente|dono|pai|mae|familia|equipe|time|decidir junto|conversar com|falar com (o|a|meu|minha)|preciso (alinhar|consultar|ver com))\b/],
  ['duvida', /\b(duvida|duvidas|nao entendi|nao ficou claro|nao sei se|inseguran?\w*|inseguro|insegura|medo|receio|garantia|resultado|funciona|nao tenho certeza|incerto|incerta|como (funciona|seria|fica)|prazo)\b/],
  ['momento', /\b(momento|agora nao|mais (pra|para) frente|mais tarde|depois|ano que vem|mes que vem|semana que vem|sem tempo|corrido|corrida|nao e a hora|nao e o momento|ainda nao|futuramente|mais adiante|reformando|viajando|ferias|alta temporada|baixa temporada)\b/],
];
export function lerMotivo(texto) {
  const t = normalizar(texto);
  if (!t) return null;
  return MOTIVOS.find(([, regra]) => regra.test(t))?.[0] ?? null;
}

// "quero fechar", "vamos fechar", "pode mandar o contrato"… (negação não vale: "não vou fechar")
const NEGOU_FECHAR = /\bnao\b.{0,18}\b(fechar|fecho|contratar|contrato|comprar|seguir|avancar)\b/;
const QUER_FECHAR = /\b((quero|queremos|vou|vamos|vamo|bora|pode|podemos|vou querer|topo|topamos|aceito|aceitamos) (\w+ )?(fechar|contratar|comprar|seguir|avancar|fecha)|fechado|fechamos|fecho|pode mandar o contrato|manda o contrato|me manda (o )?contrato|onde (eu )?(pago|assino)|como (eu )?(pago|contrato|assino)|vou contratar|decidi (fechar|contratar|seguir))\b/;
export function querFechar(texto) {
  const t = normalizar(texto);
  return !!t && !NEGOU_FECHAR.test(t) && QUER_FECHAR.test(t);
}

// "podemos conversar de novo", "me liga", "uma nova reunião"
const QUER_CONVERSAR = /\b(conversar(?! com (o|a|os|as|meu|minha|meus|minhas|um|uma|ele|ela|eles|elas)\b)|falar (de novo|outra vez|mais|com (voces|alguem|vc|voce))|me liga|ligue|liga (pra|para) mim|me chama|nova (conversa|reuniao|chamada|call)|outra (conversa|reuniao|chamada|call)|marcar (uma )?(conversa|reuniao|chamada|call)|videochamada|call)\b/;
export const querConversar = (texto) => QUER_CONVERSAR.test(normalizar(texto));

/**
 * Lê UMA resposta do cliente. `fase`: 'motivo' (acabamos de perguntar o que pesou), 'proxima' (já falou o motivo e propusemos fechar num dia
 * ou conversar de novo), 'fechar' (esperamos o DIA para fechar) ou 'retorno' (esperamos o dia e a hora de uma nova conversa).
 * Devolve { intencao, motivo, data, hora, periodo, invalida }. `intencao`:
 *   parar · humano · fechar (quer fechar; `data` se disse o dia) · conversar (quer outra conversa; data/hora se disse) · motivo (+ `motivo`) ·
 *   horario (só disse dia/hora) · sem-interesse · pergunta · agradeceu · sim · indefinido
 */
export function interpretarFollowup(texto, { hoje, fase = 'motivo' }) {
  const base = { intencao: 'indefinido', motivo: null, data: null, hora: null, periodo: null, invalida: false };
  if (querParar(texto)) return { ...base, intencao: 'parar' };
  if (querHumano(texto)) return { ...base, intencao: 'humano' };

  const q = lerQuando(parteAfirmativa(texto).replace(/\bmais (tarde|cedo)\b/gi, ' '), hoje, { esperaHora: false });
  const temHorario = !!(q.data || q.hora);
  const horario = { data: q.data ?? null, hora: q.hora ?? null, periodo: q.periodo ?? null };
  if (q.invalida) return { ...base, intencao: 'horario', invalida: true };

  const fecha = querFechar(texto);
  const conversa = querConversar(texto);
  if (fase === 'retorno' && temHorario) return { ...base, intencao: 'conversar', ...horario };
  if (fase === 'fechar' && temHorario) return { ...base, intencao: 'fechar', ...horario };
  if (fecha) return { ...base, intencao: 'fechar', ...horario };
  if (conversa) return { ...base, intencao: 'conversar', ...horario };
  if (fase === 'proxima' && temHorario) return { ...base, intencao: horario.hora ? 'conversar' : 'fechar', ...horario }; // com hora é uma conversa; só o dia é o dia de fechar

  const motivo = lerMotivo(texto);
  if (motivo) return { ...base, intencao: 'motivo', motivo };
  if (recusou(texto)) return { ...base, intencao: 'sem-interesse', motivo: 'sem-interesse' };
  if (temHorario) return { ...base, intencao: 'horario', ...horario };
  if (agradeceu(texto)) return { ...base, intencao: 'agradeceu' };
  const r = simOuNao(texto);
  if (r === 'sim') return { ...base, intencao: 'sim' };
  if (r === 'nao') return { ...base, intencao: 'sem-interesse', motivo: 'sem-interesse' };
  if (fezPergunta(texto) || /\?\s*$/.test(String(texto ?? ''))) return { ...base, intencao: 'pergunta' }; // o "?" some na normalização: confere no texto original
  return base;
}
