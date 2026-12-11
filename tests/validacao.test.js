import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErroHttp } from '../server/lib/erros.js';
import { esquemaAgendamento, esquemaEntrar, validar } from '../server/lib/validacao.js';
import { reserva } from './ajuda.js';

const campos = (entrada) => {
  try {
    validar(esquemaAgendamento, entrada);
    return null;
  } catch (e) {
    assert.ok(e instanceof ErroHttp && e.status === 422);
    return e.campos;
  }
};

test('entrada válida passa e é normalizada', () => {
  const d = validar(esquemaAgendamento, reserva({ nome: '  Lúcia   Ferreira ', instagram: '@StudioLucia', email: ' LUCIA@Exemplo.COM ', whatsapp: '(11) 98447-3512' }));
  assert.equal(d.nome, 'Lúcia Ferreira');
  assert.equal(d.instagram, 'studiolucia');
  assert.equal(d.email, 'lucia@exemplo.com');
  assert.equal(d.whatsapp, '5511984473512');
});

test('nome precisa de sobrenome', () => {
  assert.ok(campos(reserva({ nome: 'Lúcia' })).nome);
  assert.equal(campos(reserva({ nome: 'Ana Lima' })), null);
});

test('Instagram: aceita @, N/A, e recusa lixo', () => {
  assert.equal(validar(esquemaAgendamento, reserva({ instagram: 'N/A' })).instagram, 'N/A');
  assert.equal(validar(esquemaAgendamento, reserva({ instagram: 'n/a' })).instagram, 'N/A');
  assert.equal(validar(esquemaAgendamento, reserva({ instagram: 'caju.consultoria_1' })).instagram, 'caju.consultoria_1');
  for (const ruim of ['', '@', 'com espaço', '<script>', 'a'.repeat(31), '.começa', 'çedilha', 'https://x.com/a']) {
    assert.ok(campos(reserva({ instagram: ruim }))?.instagram, `deveria recusar "${ruim}"`);
  }
});

test('equipe e faturamento só aceitam as opções da lista', () => {
  for (const v of ['1', '2-5', '6-10', '11-25', '26+']) assert.equal(campos(reserva({ equipe: v })), null);
  for (const v of ['0-5k', '5k-10k', '10k-30k', '30k-50k', '50k-100k', '100k-250k', '250k-500k', '500k-1M', '1M+']) assert.equal(campos(reserva({ faturamento: v })), null);
  assert.ok(campos(reserva({ equipe: '100' })).equipe);
  assert.ok(campos(reserva({ faturamento: '1 bilhão' })).faturamento);
});

test('dor: mínimo 10 e máximo 1000 caracteres, mantém quebras de linha', () => {
  assert.ok(campos(reserva({ dor: 'curto' })).dor);
  assert.ok(campos(reserva({ dor: 'x'.repeat(1001) })).dor);
  assert.equal(campos(reserva({ dor: 'x'.repeat(1000) })), null);
  assert.equal(validar(esquemaAgendamento, reserva({ dor: 'linha um aqui\n\n\n\nlinha dois aqui' })).dor, 'linha um aqui\n\nlinha dois aqui');
});

test('caracteres de controle e de inversão de texto são removidos', () => {
  const d = validar(esquemaAgendamento, reserva({ empresa: 'Studio\u0000 ‮Lúcia​\nLTDA' }));
  assert.equal(d.empresa, 'Studio Lúcia LTDA');
});

test('e-mail e WhatsApp inválidos são recusados; WhatsApp é OBRIGATÓRIO', () => {
  for (const ruim of ['sem-arroba', 'a@b', 'a b@c.com', '']) assert.ok(campos(reserva({ email: ruim })).email, ruim);
  for (const vazio of ['', '   ', '()-', undefined, null]) assert.ok(campos(reserva({ whatsapp: vazio })).whatsapp, `vazio: ${vazio}`);
  const { whatsapp: _, ...semZap } = reserva();
  assert.ok(campos(semZap).whatsapp, 'campo ausente');
  for (const ruim of ['123', '00 0000-0000', '551198447351299']) assert.ok(campos(reserva({ whatsapp: ruim })).whatsapp, ruim);
  assert.equal(validar(esquemaAgendamento, reserva({ whatsapp: '+55 11 98447-3512' })).whatsapp, '5511984473512');
  assert.equal(validar(esquemaAgendamento, reserva({ whatsapp: '1133334444' })).whatsapp, '551133334444');
});

test('campos desconhecidos são rejeitados (nada de status/id forjados) e interesse inválido é descartado', () => {
  assert.ok(campos({ ...reserva(), status: 'confirmado' }));
  assert.ok(campos({ ...reserva(), id: 'x' }));
  assert.equal(validar(esquemaAgendamento, reserva({ interesse: 'qualquer coisa' })).interesse, undefined);
  assert.equal(validar(esquemaAgendamento, reserva({ interesse: 'Site profissional' })).interesse, 'Site profissional');
  assert.equal(validar(esquemaAgendamento, reserva({ interesse: 'Tráfego pago' })).interesse, 'Tráfego pago');
});

test('corpo que não é objeto é rejeitado sem estourar', () => {
  for (const v of [null, undefined, 'texto', 42, [], [reserva()]]) assert.ok(campos(v));
});

test('código do admin precisa de 6 números', () => {
  const t = (codigo) => esquemaEntrar.safeParse({ email: 'a@b.com', codigo }).success;
  assert.ok(t('123456') && t('000000'));
  assert.ok(!t('12345') && !t('1234567') && !t('12345a') && !t(' 12345') && !t(123456));
});
