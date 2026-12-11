// chaveZap: o mesmo cliente do CRM (55 + DDD + número) e a conversa do WhatsApp precisam dar a mesma chave.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { chaveZap } from '../shared/zap.js';

describe('chaveZap', () => {
  test('celular com e sem o 9 depois do DDD dá a mesma chave', () => {
    assert.equal(chaveZap('5511988887777'), '5511988887777');
    assert.equal(chaveZap('551188887777'), '5511988887777');
    assert.equal(chaveZap('(11) 98888-7777'), '5511988887777');
    assert.equal(chaveZap('1188887777'), '5511988887777');
  });
  test('fixo e número de fora não são alterados; lixo vira vazio', () => {
    assert.equal(chaveZap('551133334444'), '551133334444', 'fixo (começa com 3) não ganha 9');
    assert.equal(chaveZap('351912345678'), '351912345678');
    for (const ruim of [null, undefined, '', 'abc', '123', '1'.repeat(16)]) assert.equal(chaveZap(ruim), '', String(ruim));
  });
});
