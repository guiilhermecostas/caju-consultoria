// Interpretador do follow-up depois da reunião (funções puras): o que o cliente quis dizer e, acima de tudo, quando PARAR.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { interpretarFollowup as ler, lerMotivo, querConversar, querFechar } from '../server/lib/conversa-followup.js';

const HOJE = '2026-12-10'; // quinta

describe('follow-up · quem pede para parar é obedecido, em qualquer fase', () => {
  for (const texto of ['para de me mandar mensagem', 'Pare', 'não me procure mais', 'me tira da lista', 'vou denunciar vocês por spam', 'chega, não quero mais receber']) {
    for (const fase of ['motivo', 'proxima', 'fechar', 'retorno']) {
      test(`"${texto}" (${fase})`, () => assert.equal(ler(texto, { hoje: HOJE, fase }).intencao, 'parar'));
    }
  }
  test('perguntar se é robô vira "humano" (resposta honesta)', () => {
    for (const t of ['você é um robô?', 'isso é IA?', 'estou falando com uma pessoa ou com um bot?']) assert.equal(ler(t, { hoje: HOJE }).intencao, 'humano', t);
  });
});

describe('follow-up · o que pesou na decisão', () => {
  const casos = [
    ['achei caro', 'preco'],
    ['ficou fora do meu orçamento', 'preco'],
    ['preciso falar com meu sócio', 'socio'],
    ['vou conversar com a minha esposa', 'socio'],
    ['já fechei com outra agência', 'concorrente'],
    ['estou comparando com outras propostas, cotando ainda', 'concorrente'],
    ['fiquei com dúvida se funciona mesmo', 'duvida'],
    ['não entendi como funciona o prazo', 'duvida'],
    ['agora não é o momento, está muito corrido', 'momento'],
    ['quem sabe mais para frente', 'momento'],
  ];
  for (const [texto, motivo] of casos) {
    test(`"${texto}" → ${motivo}`, () => {
      assert.equal(lerMotivo(texto), motivo);
      const r = ler(texto, { hoje: HOJE, fase: 'motivo' });
      assert.deepEqual([r.intencao, r.motivo], ['motivo', motivo]);
    });
  }
  test('texto sem sentido ou vazio não inventa motivo', () => {
    assert.equal(lerMotivo(''), null);
    assert.equal(lerMotivo('asdfgh'), null);
    assert.equal(lerMotivo(null), null);
    assert.equal(ler('ok', { hoje: HOJE }).motivo, null);
  });
  test('"sem interesse" e "não" puro são recusa', () => {
    for (const t of ['não tenho interesse', 'não quero', 'não']) assert.equal(ler(t, { hoje: HOJE, fase: 'proxima' }).intencao, 'sem-interesse', t);
  });
});

describe('follow-up · fechar e conversar de novo', () => {
  test('"quero fechar" sim; "não vou fechar" não', () => {
    for (const t of ['quero fechar', 'vamos fechar!', 'pode mandar o contrato', 'fechado', 'como eu pago?']) assert.ok(querFechar(t), t);
    for (const t of ['não vou fechar', 'não quero contratar agora', 'ainda não decidi', '']) assert.ok(!querFechar(t), t);
  });
  test('"podemos conversar de novo?" é pedido de nova conversa', () => {
    for (const t of ['podemos conversar de novo?', 'me liga amanhã', 'uma nova reunião', 'marcar uma call']) assert.ok(querConversar(t), t);
    assert.ok(!querConversar('achei caro'));
  });
  test('fase "proxima": só o dia = dia de fechar; dia + hora = nova conversa', () => {
    const a = ler('pode ser sexta', { hoje: HOJE, fase: 'proxima' });
    assert.deepEqual([a.intencao, a.data, a.hora], ['fechar', '2026-12-11', null]);
    const b = ler('amanhã às 15h', { hoje: HOJE, fase: 'proxima' });
    assert.deepEqual([b.intencao, b.data, b.hora], ['conversar', '2026-12-11', '15:00']);
  });
  test('fase "fechar" e "retorno" entendem o dia solto', () => {
    const a = ler('dia 15', { hoje: HOJE, fase: 'fechar' });
    assert.deepEqual([a.intencao, a.data], ['fechar', '2026-12-15']);
    const b = ler('às 14h', { hoje: HOJE, fase: 'retorno' });
    assert.deepEqual([b.intencao, b.hora], ['conversar', '14:00']);
  });
  test('"quero fechar" sem dia pergunta o dia (intenção fechar sem data)', () => {
    const r = ler('quero fechar sim', { hoje: HOJE, fase: 'proxima' });
    assert.deepEqual([r.intencao, r.data], ['fechar', null]);
  });
  test('data que não existe vem marcada como inválida', () => {
    const r = ler('dia 31/02', { hoje: HOJE, fase: 'fechar' });
    assert.deepEqual([r.intencao, r.invalida], ['horario', true]);
  });
  test('"mais tarde" não é horário', () => {
    assert.equal(ler('depois eu vejo mais tarde', { hoje: HOJE, fase: 'motivo' }).hora, null);
  });
});

describe('follow-up · o resto', () => {
  test('agradecimento, pergunta, sim e indefinido', () => {
    assert.equal(ler('obrigado!', { hoje: HOJE }).intencao, 'agradeceu');
    assert.equal(ler('vocês trabalham com quais redes sociais?', { hoje: HOJE }).intencao, 'pergunta');
    assert.equal(ler('sim', { hoje: HOJE, fase: 'proxima' }).intencao, 'sim');
    assert.equal(ler('hmm', { hoje: HOJE }).intencao, 'indefinido');
  });
  test('nunca lança e sempre devolve o mesmo formato, com qualquer entrada', () => {
    for (const t of [undefined, null, '', '   ', 'x'.repeat(10_000), '<script>alert(1)</script>', '\u0000‮', '💥'.repeat(500)]) {
      const r = ler(t, { hoje: HOJE, fase: 'motivo' });
      assert.deepEqual(Object.keys(r).sort(), ['data', 'hora', 'intencao', 'invalida', 'motivo', 'periodo']);
    }
  });
});
