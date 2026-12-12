// Leitura do que o cliente escreve ao remarcar (funções puras): intenção, dia, hora, escolha entre opções, sim/não.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { escolherOpcao, lerQuando, normalizar, parteAfirmativa, querCancelar, querHumano, querRemarcar, simOuNao } from '../server/lib/conversa-remarcar.js';

const HOJE = '2026-12-12'; // sábado

describe('querRemarcar / querHumano / querCancelar', () => {
  test('pedidos de remarcação, de várias formas', () => {
    for (const t of ['preciso remarcar', 'Oi! Queria remarcar a reunião', 'não vou conseguir ir', 'não consigo nesse horário', 'surgiu um imprevisto', 'tenho um compromisso', 'quero mudar o horário', 'dá pra trocar o dia?', 'pode ser outro dia?', 'podemos marcar outro horário', 'vamos reagendar', 'preciso adiar', 'pode ser amanhã?', 'Eu ia pedir pra remarcar', 'mensagem automática, preciso remarcar', 'NÃO POSSO NESSE DIA']) {
      assert.equal(querRemarcar(t), true, t);
    }
  });
  test('conversa normal, agradecimento e problema de acesso NÃO são pedido de remarcação', () => {
    for (const t of ['ok, obrigado', 'bom dia', 'tudo bem e você?', 'vou chegar mais tarde', 'não consigo entrar no link', 'o áudio não funciona', 'qual o valor?', 'quanto custa o site', '👍', '', 'oi']) assert.equal(querRemarcar(t), false, t);
  });
  test('humano e cancelar são detectados à parte', () => {
    for (const t of ['você é um robô?', 'quero falar com um atendente', 'tem alguém aí de verdade? pessoa real', 'isso é um bot?']) assert.equal(querHumano(t), true, t);
    assert.equal(querHumano('eu ia pedir pra remarcar'), false, '"ia" não é inteligência artificial');
    assert.equal(querHumano('mensagem automática, preciso remarcar'), false);
    for (const t of ['quero cancelar', 'desisti', 'não tenho mais interesse', 'não preciso mais']) assert.equal(querCancelar(t), true, t);
    assert.equal(querCancelar('quero remarcar'), false);
  });
});

describe('lerQuando', () => {
  const q = (texto, opcoes) => lerQuando(texto, HOJE, opcoes);
  test('dias relativos e da semana (sempre no futuro, a partir do relógio recebido)', () => {
    assert.equal(q('amanhã').data, '2026-12-13');
    assert.equal(q('depois de amanhã').data, '2026-12-14');
    assert.equal(q('hoje').data, HOJE);
    assert.equal(q('segunda').data, '2026-12-14');
    assert.equal(q('sábado').data, '2026-12-19', 'hoje é sábado: "sábado" é o próximo');
    assert.equal(q('quarta-feira').data, '2026-12-16');
    assert.equal(q('sexta que vem').data, '2026-12-18');
    assert.equal(q('terça da semana que vem').data, '2026-12-15');
    assert.equal(q('quinta na semana que vem').data, '2026-12-17');
  });
  test('datas: dia N, dd/mm, dd/mm/aaaa; passada vira o próximo mês/ano; inexistente é inválida', () => {
    assert.equal(q('dia 15').data, '2026-12-15');
    assert.equal(q('dia 5').data, '2027-01-05');
    assert.equal(q('15/12').data, '2026-12-15');
    assert.equal(q('10/01').data, '2027-01-10');
    assert.equal(q('15/12/2026').data, '2026-12-15');
    assert.equal(q('15/12/26').data, '2026-12-15');
    for (const t of ['31/02', 'dia 31/04', '40/12', '15/13']) assert.equal(q(t).data, null, t);
    assert.equal(q('31/02').invalida, true);
  });
  test('horas: 14h, 14:30, 9h30, às 3, 3 da tarde, meio-dia, 9 e meia', () => {
    assert.equal(q('14h').hora, '14:00');
    assert.equal(q('14:30').hora, '14:30');
    assert.equal(q('9h30').hora, '09:30');
    assert.equal(q('às 3').hora, '15:00');
    assert.equal(q('às 3 da tarde').hora, '15:00');
    assert.equal(q('3h da tarde').hora, '15:00');
    assert.equal(q('10 da manhã').hora, '10:00');
    assert.equal(q('meio-dia').hora, '12:00');
    assert.equal(q('meio dia').hora, '12:00');
    assert.equal(q('9 e meia').hora, '09:30');
    assert.equal(q('às 16').hora, '16:00');
    assert.equal(q('25h').hora, null, 'hora impossível');
    assert.equal(q('14h75').hora, null);
  });
  test('combinações e ruído: saudação não vira período; data não vira hora', () => {
    assert.deepEqual(q('amanhã às 15h'), { data: '2026-12-13', hora: '15:00', periodo: null, invalida: false });
    assert.deepEqual(q('Boa tarde! Pode ser quarta às 3 da tarde?'), { data: '2026-12-16', hora: '15:00', periodo: null, invalida: false });
    assert.equal(q('Boa tarde').periodo, null);
    assert.equal(q('bom dia').periodo, null);
    assert.equal(q('dia 15 às 14').hora, '14:00');
    assert.equal(q('15/12 às 9h30').hora, '09:30');
    assert.equal(q('segunda de manhã').periodo, 'manha');
    assert.equal(q('amanhã à tarde').periodo, 'tarde');
    assert.equal(q('amanhã à noite').periodo, 'noite');
    assert.equal(q('15/12').hora, null, 'a data não é lida como hora');
  });
  test('número solto só vale quando já se espera a hora', () => {
    assert.equal(q('15').hora, null);
    assert.equal(q('15', { esperaHora: true }).hora, '15:00');
    assert.equal(q('3', { esperaHora: true }).hora, '15:00');
    assert.equal(q('9', { esperaHora: true }).hora, '09:00');
    assert.equal(q('dia 20 às 10').data, '2026-12-20');
  });
  test('texto vazio, enorme ou estranho não quebra nem inventa', () => {
    assert.deepEqual(q(''), { data: null, hora: null, periodo: null, invalida: false });
    assert.deepEqual(q(null), { data: null, hora: null, periodo: null, invalida: false });
    assert.deepEqual(q('😀😀😀'), { data: null, hora: null, periodo: null, invalida: false });
    assert.deepEqual(q('a'.repeat(100_000)), { data: null, hora: null, periodo: null, invalida: false });
    for (const t of ['${process.exit(1)}', '<script>alert(1)</script>', "'; drop table x; --", '__proto__', '../../etc/passwd']) assert.deepEqual(q(t), { data: null, hora: null, periodo: null, invalida: false }, t);
  });
});

describe('parteAfirmativa: "não posso hoje, pode ser quinta?"', () => {
  test('sem negação vale o texto todo; com negação só o que vem depois de "mas / pode ser / melhor…"', () => {
    assert.equal(parteAfirmativa('amanhã às 15h'), 'amanha as 15h');
    assert.equal(parteAfirmativa('não posso hoje'), '', 'não dá para saber o que a pessoa quer');
    assert.equal(parteAfirmativa('não posso amanhã, pode ser quinta às 10h?'), 'quinta as 10h');
    assert.equal(parteAfirmativa('hoje não dá, mas sexta de manhã eu consigo'), 'sexta de manha eu consigo');
    assert.equal(lerQuando(parteAfirmativa('não vou conseguir ir hoje'), HOJE).data, null, '"hoje" aqui é o que NÃO dá');
    assert.equal(lerQuando(parteAfirmativa('não posso amanhã, pode ser quinta às 10h?'), HOJE).data, '2026-12-17');
  });
});

describe('simOuNao e escolherOpcao', () => {
  test('respostas curtas', () => {
    for (const t of ['sim', 'Sim!', 'pode ser', 'pode confirmar', 'isso mesmo', 'ok', 'beleza', 'combinado', 'perfeito', 'claro']) assert.equal(simOuNao(t), 'sim', t);
    for (const t of ['não', 'nao', 'melhor não', 'negativo']) assert.equal(simOuNao(t), 'nao', t);
    for (const t of ['pode ser outro horário', 'sim, mas só depois das 16h', 'que horas são?', 'talvez', '', 'sim '.repeat(10)]) assert.equal(simOuNao(t), null, t);
  });
  const opcoes = [{ data: '2026-12-14', hora: '13:30' }, { data: '2026-12-14', hora: '15:00' }];
  test('1, 2, "a primeira", "o segundo", "o das 15h", "mais tarde"', () => {
    const e = (t) => escolherOpcao(t, opcoes, HOJE);
    assert.equal(e('1'), 0);
    assert.equal(e('2'), 1, '"2" é a segunda opção, não as 2 da tarde');
    assert.equal(e('opção 2'), 1);
    assert.equal(e('a primeira'), 0);
    assert.equal(e('o segundo'), 1);
    assert.equal(e('a segunda opção'), 1);
    assert.equal(e('o último'), 1);
    assert.equal(e('o das 15h'), 1);
    assert.equal(e('15:00'), 1);
    assert.equal(e('13h30'), 0);
    assert.equal(e('o de antes'), 0);
    assert.equal(e('mais tarde'), 1);
    assert.equal(e('15'), 1);
  });
  test('outra hora, outro dia, "segunda" (dia da semana) e conversa solta NÃO escolhem opção', () => {
    const e = (t) => escolherOpcao(t, opcoes, HOJE);
    assert.equal(e('16h'), -1);
    assert.equal(e('terça às 10'), -1);
    assert.equal(e('segunda'), -1);
    assert.equal(e('amanhã'), -1);
    assert.equal(e('hmm deixa eu ver'), -1);
    assert.equal(e(''), -1);
    assert.equal(escolherOpcao('sim', [opcoes[0]], HOJE), 0, 'com uma opção só, "sim" aceita');
    assert.equal(escolherOpcao('sim', opcoes, HOJE), -1, 'com duas, "sim" não diz qual');
  });
});

describe('normalizar', () => {
  test('tira acento, emoji e pontuação; corta texto gigante', () => {
    assert.equal(normalizar('  Olá!!  Às 15h, tá? 😀 '), 'ola as 15h ta');
    assert.equal(normalizar('A'.repeat(5000)).length, 600);
    assert.equal(normalizar(undefined), '');
  });
});
