// "Colinha" do script de ligação do SDR: o roteiro que a equipe consulta DURANTE a ligação (painel flutuante da ligação).
// Texto da dona do negócio; fica aqui (fonte única) para a tela e o teste usarem o mesmo. Trechos entre [colchetes] são o que a pessoa
// troca na hora (a tela os destaca; só "[nome da empresa]" é preenchido sozinho, com o nome do contato que está sendo chamado).

export const SCRIPT_LIGACAO = [
  {
    id: 'abertura',
    titulo: 'Abertura',
    falas: ['Opa, é da [nome da empresa]?', 'Meu nome é [nome], eu sou aqui do [bairro/cidade].'],
    dica: 'Dizer que é do bairro ou da cidade gera proximidade. Por isso vale prospectar na própria região.',
  },
  {
    id: 'permissao',
    titulo: 'Pedido de permissão',
    falas: ['Vou ser 100% honesto com você: eu tenho uma proposta pra fazer pra empresa. Você quer desligar agora ou topa me dar 30 segundos e aí você decide?'],
    dica: 'Quebra a defesa de "lá vem vendedor" e passa o controle para o lead. Quase todos respondem "pode falar" ou "é sobre o quê?".',
  },
  {
    id: 'pitch',
    titulo: 'Pitch em uma frase, com garantia',
    falas: [
      'Basicamente eu ajudo empresas de [nicho] aqui do [cidade] a conseguir mais clientes sem terem que fazer absolutamente nada. Eu gero leads pra você e entro em contato com eles pra garantir que estão prontos pra fazer orçamento. E se eu não conseguir 30 leads prontos pro orçamento em 30 dias, você não me paga nenhum centavo.',
    ],
  },
  {
    id: 'fechamento',
    titulo: 'Pergunta de fechamento',
    falas: ['Isso valeria a pena ter uma conversa pra você?'],
    dica: 'Pede a reunião, não a venda.',
  },
  {
    id: 'agendamento',
    titulo: 'Agendamento',
    falas: ['A gente faz uma chamada de 15–20 minutos no Google Meet, eu te mostro o sistema e a gente vê se faz sentido. Amanhã às 15h fica bom?'],
    dica: 'Ajusta o horário → pega o nome e o e-mail → "Vou te mandar uma mensagem no WhatsApp pra você ter meu número e te mando um lembrete antes."',
  },
];

/** Quebra o texto em pedaços comuns e pedaços "[entre colchetes]" (os que a pessoa troca), para a tela destacar só estes. */
export function partesDoScript(texto) {
  const partes = [];
  let resto = String(texto ?? '');
  for (;;) {
    const m = /\[[^\][]+\]/.exec(resto);
    if (!m) break;
    if (m.index > 0) partes.push({ texto: resto.slice(0, m.index), campo: false });
    partes.push({ texto: m[0], campo: true });
    resto = resto.slice(m.index + m[0].length);
  }
  if (resto) partes.push({ texto: resto, campo: false });
  return partes;
}
