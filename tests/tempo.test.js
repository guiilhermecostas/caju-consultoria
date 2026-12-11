import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dataValida, diasAgendaveis, hojeSP, horariosDoDia, localParaUtc, somarDias } from '../server/lib/tempo.js';

test('horários: 18 janelas de 30 min, das 09:00 às 17:30 (a última termina às 18:00)', () => {
  const h = horariosDoDia();
  assert.equal(h.length, 18);
  assert.equal(h[0], '09:00');
  assert.equal(h[1], '09:30');
  assert.equal(h.at(-1), '17:30');
  assert.ok(!h.includes('18:00') && !h.includes('08:30'));
  assert.ok(h.every((x) => /^\d{2}:(00|30)$/.test(x)));
});

test('dias: dia 10 → 11 a 17 (hoje não entra, são 7 dias)', () => {
  const d = diasAgendaveis(new Date('2026-12-10T15:00:00Z'));
  assert.deepEqual(d, ['2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17']);
});

test('dias: vira o mês e o ano corretamente', () => {
  assert.deepEqual(diasAgendaveis(new Date('2026-12-28T15:00:00Z')), ['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04']);
  assert.equal(somarDias('2028-02-28', 1), '2028-02-29'); // bissexto
  assert.equal(somarDias('2027-02-28', 1), '2027-03-01');
});

test('"hoje" é sempre o de São Paulo, não o do servidor (UTC)', () => {
  // 02:00 UTC do dia 10 = 23:00 do dia 9 em SP
  assert.equal(hojeSP(new Date('2026-12-10T02:00:00Z')), '2026-12-09');
  assert.deepEqual(diasAgendaveis(new Date('2026-12-10T02:00:00Z'))[0], '2026-12-10');
  // 03:00 UTC = 00:00 em SP, já é dia 10
  assert.equal(hojeSP(new Date('2026-12-10T03:00:00Z')), '2026-12-10');
});

test('conversão SP → UTC (UTC-3)', () => {
  assert.equal(localParaUtc('2026-12-11', '09:00').toISOString(), '2026-12-11T12:00:00.000Z');
  assert.equal(localParaUtc('2026-12-11', '17:30').toISOString(), '2026-12-11T20:30:00.000Z');
  assert.equal(localParaUtc('2026-12-11', '00:00').toISOString(), '2026-12-11T03:00:00.000Z');
});

test('dataValida recusa datas impossíveis e formatos errados', () => {
  assert.ok(dataValida('2026-12-11'));
  assert.ok(!dataValida('2026-02-31'));
  assert.ok(!dataValida('2026-13-01'));
  assert.ok(!dataValida('11/12/2026'));
  assert.ok(!dataValida("2026-12-11'; drop table"));
});
