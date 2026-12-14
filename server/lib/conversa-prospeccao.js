// Leitura do que o cliente responde depois de uma ligação não atendida (português do Brasil). Funções PURAS: texto entra, dados saem.
// Serve de DUAS formas: (1) é a camada de SEGURANÇA, que vale sempre (quem pede para parar é obedecido por regra fixa, mesmo que a IA
// não perceba); (2) é o plano B quando a IA está desligada, sem chave ou fora do ar: a conversa continua, só que com frases prontas.
// Nada aqui executa o texto, consulta banco ou chama IA.
import { escolherOpcao, lerQuando, normalizar, parteAfirmativa, querHumano as pediuAtendente, simOuNao } from './conversa-remarcar.js';

// ───────── pediu para parar (vale para sempre: nunca mais procuramos este número) ─────────
const PEDIDO_DE_PARAR = [
  /\b(para|pare|parem|chega|basta)\b.{0,20}\b(mandar|enviar|escrever|ligar|chamar|insistir|mensagens?|incomodar|contato|de me)\b/,
  /\bnao\b.{0,12}\b(me )?(mande|manda|mandem|envie|enviem|chame|chamem|ligue|liguem|procure|procurem|escreva|escrevam|incomode|incomodem|perturbe|perturbem)\b/,
  /\b(me )?(tira|tire|tirem|remova|remove|removam|exclua|excluam|apague|apaguem|retire|retirem)\b.{0,30}\b(lista|contato|contatos|cadastro|base|numero|dados)\b/,
  /\bnao (quero|desejo|aceito|preciso) (mais )?(receber|ser (contatad[oa]|procurad[oa]|incomodad[oa]|chamad[oa])|mensagens?|contato|ligacoes?)\b/,
  /\bsai fora\b|\bdeixa (eu|me) em paz\b|\bme deixa em paz\b|^(para|pare|chega|basta)$/,
  /\b(spam|denunci\w*|bloque\w*|procon|lgpd|processo|processar|advogad[oa]|golpe|golpist\w*|crime|policia)\b/,
];
export const querParar = (texto) => {
  const t = normalizar(texto);
  return !!t && PEDIDO_DE_PARAR.some((r) => r.test(t));
};

// ───────── perguntou se é robô / IA / quer uma pessoa (a resposta é SEMPRE honesta) ─────────
const PERGUNTA_DE_IA = /\b((e|eh|sao|voce e|vc e|isso e|esse e|este e) (um |uma |o |a )?(ia|i a|chat ?gpt|chat ?bot|assistente virtual|automatic[oa]|maquina)|chat ?gpt|chat ?bot|assistente virtual|(mensagem|resposta|atendimento) automatic[oa]|inteligencia artificial)\b/;
export const querHumano = (texto) => pediuAtendente(texto) || PERGUNTA_DE_IA.test(normalizar(texto));

// ───────── recusou (uma vez a gente insiste com educação; duas vezes a gente respeita) ─────────
const RECUSA = /\b(nao (tenho|tem|temos|estou|estamos) (interesse|interessad[oa]s?)|sem interesse|nao (me )?interessa|nao quero|nao preciso|nao precisamos|nao e (pra|para) (mim|nos)|dispenso|dispensamos|nao obrigad[oa]|nao,? obrigad[oa]|ja tenho (agencia|site|tudo|quem|empresa)|ja temos (agencia|site|tudo|quem|empresa)|nao faco questao|sem chance|nem pensar|jamais)\b/;
export const recusou = (texto) => RECUSA.test(normalizar(texto));

// ───────── está ocupado / quer mais tarde (sem dizer quando) ─────────
const OCUPADO = /\b(agora nao|nao posso agora|nao da agora|nao consigo agora|nesse momento nao|no momento nao|ocupad[oa]|corrido|corrida|dirigindo|no transito|em reuniao|em atendimento|atendendo|trabalhando|no trabalho|almoc\w+|depois|mais tarde|outra hora|outro momento|outro dia|qualquer hora|semana que vem)\b/;
export const estaOcupado = (texto) => OCUPADO.test(normalizar(texto));

// ───────── está livre agora ─────────
// Só vale quando a pessoa FALA de si ("estou livre", "pode ligar agora", "agora"): "no momento" sozinho aparece em todo atendimento
// automático de empresa ("no momento o nosso atendimento é por aqui") e NUNCA é "estou livre".
const AGORA = /\b(agora|agorinha|neste momento|nesse momento|imediatamente)\b/;
// "livre" sozinho aparece em propaganda ("fique LIVRE das bandeiras tarifárias"): só vale quando a pessoa fala de si.
const LIVRE = /\b((estou|to|ta|fico|sou) (livre|disponivel)|(livre|disponivel) (agora|hoje|para conversar|pra conversar)|pode (me )?(ligar|chamar|falar)|(me )?(liga|ligue|chama|chame)|posso (falar|atender|conversar)|vamos|bora)\b/;
export function querAgora(texto) {
  const t = normalizar(texto);
  if (!t || /\b(agora nao|nao posso|nao da|nao consigo|nao tenho)\b/.test(t)) return false;
  return AGORA.test(t) && (LIVRE.test(t) || t.split(' ').length <= 3);
}

// ───────── só cumprimentou ("bom dia, tudo bem?"): isso NÃO é um "sim" à nossa pergunta ─────────
const SAUDACAO_PURA = /^(?:(?:oi+|ola|opa|e ai|bom dia|boa tarde|boa noite|tudo bem|tudo bom|tudo certo|td bem|tudo otimo|como vai|como vai voce|e voce|e com voce|e vc|tudo e voce|tudo e com voce)\b\s*)+$/;
export const soSaudacao = (texto) => SAUDACAO_PURA.test(normalizar(texto));

// ───────── disse que TEM interesse, com as palavras dele ("vale sim, claro", "tenho interesse", "faz sentido") ─────────
// Só para respostas curtas, sem negação e sem pergunta: é o que libera a oferta de horários depois do pitch.
const INTERESSE = /\b(sim|claro|vale|valeria|vale a pena|topo|topamos|bora|quero|queremos|tenho interesse|temos interesse|me interessa|interessante|faz sentido|pode ser|pode marcar|com certeza|vamos|vamos la)\b/;
export function demonstrouInteresse(texto) {
  const t = normalizar(texto);
  if (!t || t.split(' ').length > 12 || /\?/.test(String(texto)) || /\b(nao|nunca|jamais|sem)\b/.test(t) || pareceAtendimentoAutomatico(texto)) return false;
  return INTERESSE.test(t);
}

// ───────── parece o atendimento AUTOMÁTICO da própria empresa (bot, menu, mensagem de ausência) ─────────
// Não é um cliente conversando: a automação nossa NÃO conversa com a automação deles (nem marca nada). Passa para uma pessoa.
// Erra para o lado seguro: na dúvida, uma pessoa da equipe olha.
const AUTOMATICO_FORTE = [
  /\bassistente virtual\b/,
  /\b(atendimento|mensagem|resposta|resposta rapida) automatic[oa]\b/,
  /\bsou (a|o) [a-z]+ (assistente|atendente virtual|secretaria virtual|robo)\b/,
  /\b(digite|selecione|escolha|responda com) (uma d[ae]s? )?(op[cç]\w*|o numero|a opcao|[0-9])\b/,
  /\bmenu (de )?(op[cç]\w*|atendimento)\b/,
  /\b(fora do|nosso) horario de atendimento\b/,
  /\bno momento (o )?(nosso )?(atendimento|estamos (fora|ausentes|indisponiveis|em atendimento))\b/,
  /\b(retornaremos|responderemos|entraremos em contato) (assim que|em breve|o mais breve)\b/,
  /\bobrigad[oa] por entrar em contato\b/,
  /\bseja bem[ -]?vind[oa]\b/,
];
// Mensagem longa, cheia de emojis e com chamada para ação ("ENTRE EM CONTATO AGORA… link da bio"): é a propaganda/resposta pronta do WhatsApp
// Business da empresa, não uma pessoa conversando. Palavras soltas dela ("agora", "livre", "quer") NUNCA podem virar "sim" nem horário.
export function parecePropaganda(texto) {
  const bruto = String(texto ?? '').trim();
  if (bruto.length > 280) return true;
  const linhas = bruto.split(/\n+/).filter((l) => l.trim()).length;
  const emojis = (bruto.match(/\p{Extended_Pictographic}/gu) ?? []).length;
  if (bruto.length > 140 && (linhas >= 4 || emojis >= 6)) return true;
  return bruto.length > 120 && /\b(entre em contato|clique (no|aqui)|link (da|na) bio|fale conosco|chame(-nos)? no whatsapp|solicite (seu|um) orcamento|orcamento sem compromisso|aproveite|promocao|oferta)\b/.test(normalizar(bruto));
}

const AUTOMATICO_FRACO = [/\bcomo (podemos|posso) (te |lhe |vos )?ajudar\b/, /\bem que (podemos|posso) (te |lhe )?ajudar\b/, /\bpode me contar por aqui\b/, /\bpor aqui,? pelo whatsapp\b/, /\bno momento\b/];
export function pareceAtendimentoAutomatico(texto) {
  const t = normalizar(texto);
  if (!t) return false;
  if (parecePropaganda(texto)) return true;
  if (AUTOMATICO_FORTE.some((r) => r.test(t))) return true;
  return AUTOMATICO_FRACO.filter((r) => r.test(t)).length >= 2;
}

// ───────── perguntou quem é / do que se trata / quanto custa ─────────
const PERGUNTA = /\b(quem (e|eh|fala|esta falando|e voce|sao voces|e a caju)|qual (o |e o )?assunto|do que se trata|sobre o que|que empresa|de onde|o que (voces|vcs) (fazem|querem|oferecem|vendem)|que oportunidade|qual (a )?oportunidade|como assim|quanto (custa|e|vai custar|cobra|cobram)|valor|preco|orcamento|que (negocio|servico|proposta)|e (de )?que|do que|pra que|por que)\b|\?$/;
// "pode falar", "pode explicar", "manda": é o "sim" ao pedido de permissão (curto, sem negação, sem pergunta).
const LIBERA_A_FALA = /\b(pode (falar|explicar|mandar|continuar|dizer|contar)|fala( ai)?|diga|manda( ver)?|conta( ai)?|pode ser|quero saber|quero (ouvir|entender|conhecer)|me (explica|conta|fala))\b/;
export function liberouAFala(texto) {
  const t = normalizar(texto);
  return !!t && t.split(' ').length <= 6 && !/\b(nao|nunca|jamais|sem|depois)\b/.test(t) && !/\?/.test(String(texto)) && LIBERA_A_FALA.test(t);
}

export const fezPergunta = (texto) => PERGUNTA.test(normalizar(texto));

const PEDIDO_DE_AGRADECER = /^(obrigad[oa]s?|valeu|vlw|muito obrigad[oa]|agradeco|grat[oa]|obg|brigad[oa])\b/;
export const agradeceu = (texto) => PEDIDO_DE_AGRADECER.test(normalizar(texto));

/**
 * Lê UMA resposta do cliente. `fase`: 'abertura' (respondendo à primeira mensagem), 'quando' (já na conversa de horário),
 * 'escolha' (escolhendo entre horários que oferecemos: `opcoes` = [{data,hora}]) ou 'agendado' (já combinado).
 * Devolve { intencao, data, hora, periodo, indice, invalida }. `intencao`:
 *   parar · humano · escolheu · aceitou · recusa · horario · ocupado · agora · pergunta · agradeceu · indefinido
 */
export function interpretar(texto, { hoje, fase = 'quando', opcoes = [], dataConhecida = false }) {
  const base = { intencao: 'indefinido', data: null, hora: null, periodo: null, indice: -1, invalida: false };
  if (querParar(texto)) return { ...base, intencao: 'parar' };
  if (querHumano(texto)) return { ...base, intencao: 'humano' };
  if (String(texto ?? '').trim().length > 200) return base; // texto comprido não é resposta a uma pergunta de sim/não: nada de "sim", "agora" ou horário tirado de palavras soltas

  if (fase === 'escolha' && opcoes.length) {
    const indice = escolherOpcao(texto, opcoes.map((o) => ({ data: o.data, hora: o.hora })), hoje);
    if (indice >= 0) return { ...base, intencao: 'escolheu', indice };
  }

  // "mais tarde"/"mais cedo" quer dizer "depois", não "período da tarde": sai do texto antes de procurar dia e hora
  const q = lerQuando(parteAfirmativa(texto).replace(/\bmais (tarde|cedo)\b/gi, ' '), hoje, { esperaHora: dataConhecida });
  const temHorario = !!(q.data || q.hora || q.periodo);
  if (q.invalida) return { ...base, intencao: 'horario', invalida: true };

  if (fase === 'agendado' && !temHorario) {
    if (agradeceu(texto) || simOuNao(texto) === 'sim') return { ...base, intencao: 'agradeceu' };
  }
  if (recusou(texto) && !temHorario) return { ...base, intencao: 'recusa' };
  if (temHorario) return { ...base, intencao: 'horario', data: q.data ?? null, hora: q.hora ?? null, periodo: q.periodo ?? null };

  if (querAgora(texto)) return { ...base, intencao: 'agora' }; // "pode ligar agora" começa com "pode", mas não é só um "sim"
  const resposta = simOuNao(texto);
  if (fase === 'abertura') {
    if (resposta === null && liberouAFala(texto)) return { ...base, intencao: 'aceitou' };
    if (resposta === 'nao') return { ...base, intencao: 'recusa' }; // "posso te ligar em outro momento?" → "não"
    if (resposta === 'sim') return { ...base, intencao: 'aceitou' };
  } else if (resposta === 'sim') {
    return { ...base, intencao: 'aceitou' };
  } else if (resposta === 'nao') {
    return { ...base, intencao: 'ocupado' }; // já na conversa de horário, um "não" é "esse horário não dá": pergunta de novo
  }
  if (estaOcupado(texto)) return { ...base, intencao: 'ocupado' };
  if (fezPergunta(texto)) return { ...base, intencao: 'pergunta' };
  return base;
}
