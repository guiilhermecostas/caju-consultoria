// Horário de funcionamento ("está aberta?"): leitura estrita do que a IA escreve, regras de aberta agora / hoje / sábado / domingo
// (relógio de São Paulo, expediente que passa da meia-noite) e o filtro com "incluir sem horário".
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { abreNoDia, descreverFuncionamento, normalizarDia, normalizarHorarios, passaFuncionamento, relogioSP, resumoDaSemana, statusFuncionamento } from '../shared/funcionamento.js';
import { filtrosPadrao, passaFiltros } from '../shared/sdr.js';

// 2026-12-12 é sábado. 15:00Z = 12:00 em São Paulo.
const SAB_MEIO_DIA = new Date('2026-12-12T15:00:00Z');
const dia = (iso) => new Date(iso);

describe('normalizarDia: aceita o jeito que a web escreve e devolve só o formato estrito', () => {
  test('faixas, fechado e 24 horas', () => {
    for (const [entrada, esperado] of [
      ['09:00-18:00', '09:00-18:00'],
      ['9h às 18h', '09:00-18:00'],
      ['9:30 – 17:45', '09:30-17:45'],
      ['das 8h às 12h e das 14h às 18h30', '08:00-12:00,14:00-18:30'],
      ['08:00-12:00 / 13:30-19:00', '08:00-12:00,13:30-19:00'],
      ['Fechado', 'fechado'],
      ['FECHADO hoje', 'fechado'],
      ['Não abre', 'fechado'],
      ['Aberto 24 horas', '24h'],
      ['24h', '24h'],
      ['00:00-24:00', '24h'],
      ['18:00 - 02:00', '18:00-02:00'],
      ['10:00-24:00', '10:00-24:00'],
    ]) assert.equal(normalizarDia(entrada), esperado, entrada);
    for (const ruim of [null, undefined, '', '   ', 'sob consulta', '25:00-26:00', '09:70-18:00', '09:00-09:00', '<script>alert(1)</script>', 123]) {
      assert.equal(normalizarDia(ruim), null, String(ruim));
    }
  });

  test('no máximo 4 faixas e texto gigante é cortado', () => {
    const muitas = Array.from({ length: 8 }, (_, i) => `${String(i + 6).padStart(2, '0')}:00-${String(i + 6).padStart(2, '0')}:30`).join(' e ');
    assert.equal(normalizarDia(muitas).split(',').length, 4);
    assert.equal(normalizarDia(`${'x'.repeat(5000)} 09:00-18:00`), null, 'só os primeiros 120 caracteres valem');
  });
});

describe('normalizarHorarios', () => {
  test('só as chaves dos dias; valores inválidos viram null; nada entendido = null', () => {
    assert.deepEqual(normalizarHorarios({ seg: '9h às 18h', sab: 'Fechado', dom: 'fechado', foo: '09:00-10:00', ter: { x: 1 }, qua: '??' }), { dom: 'fechado', seg: '09:00-18:00', ter: null, qua: null, qui: null, sex: null, sab: 'fechado' });
    assert.equal(normalizarHorarios({}), null);
    assert.equal(normalizarHorarios({ seg: 'sob consulta' }), null);
    assert.equal(normalizarHorarios(null), null);
    assert.equal(normalizarHorarios('seg 9-18'), null);
    assert.equal(normalizarHorarios(['09:00-18:00']), null);
    assert.equal(normalizarHorarios({ __proto__: { seg: '09:00-18:00' } }), null, 'herança não conta');
  });
});

describe('statusFuncionamento e descreverFuncionamento (relógio de São Paulo)', () => {
  const comercio = { seg: '09:00-18:00', ter: '09:00-18:00', qua: '09:00-18:00', qui: '09:00-18:00', sex: '09:00-18:00', sab: '09:00-13:00', dom: 'fechado' };

  test('relogioSP: dia e minutos em São Paulo (não no fuso do computador)', () => {
    assert.deepEqual(relogioSP(SAB_MEIO_DIA), { dia: 6, minutos: 720 });
    assert.deepEqual(relogioSP(dia('2026-12-13T02:30:00Z')), { dia: 6, minutos: 23 * 60 + 30 }, '23:30 de sábado em SP já é domingo em UTC');
  });

  test('aberta agora, fecha mais tarde / ainda vai abrir / já fechou / fechada o dia todo', () => {
    let s = statusFuncionamento(comercio, SAB_MEIO_DIA); // sábado 12:00, abre 09–13
    assert.deepEqual([s.agoraAberta, s.hoje, s.fecha], [true, true, '13:00']);
    assert.equal(descreverFuncionamento(comercio, SAB_MEIO_DIA).texto, 'Aberta agora · fecha às 13:00');
    const cedo = dia('2026-12-12T10:00:00Z'); // 07:00
    s = statusFuncionamento(comercio, cedo);
    assert.deepEqual([s.agoraAberta, s.hoje, s.abre], [false, true, '09:00']);
    assert.equal(descreverFuncionamento(comercio, cedo).texto, 'Fechada agora · abre às 09:00');
    const tarde = dia('2026-12-12T20:00:00Z'); // 17:00
    assert.equal(descreverFuncionamento(comercio, tarde).texto, 'Já fechou por hoje');
    const domingo = dia('2026-12-13T15:00:00Z');
    assert.equal(descreverFuncionamento(comercio, domingo).texto, 'Fechada hoje');
    assert.deepEqual([statusFuncionamento(comercio, domingo).agoraAberta, statusFuncionamento(comercio, domingo).hoje], [false, false]);
  });

  test('intervalo de almoço e 24 horas', () => {
    const almoco = { sab: '08:00-12:00,14:00-18:00' };
    assert.equal(statusFuncionamento(almoco, SAB_MEIO_DIA).agoraAberta, false, '12:00 já fechou para o almoço');
    assert.equal(descreverFuncionamento(almoco, SAB_MEIO_DIA).texto, 'Fechada agora · abre às 14:00');
    assert.equal(statusFuncionamento({ sab: '24h' }, SAB_MEIO_DIA).agoraAberta, true);
    assert.equal(descreverFuncionamento({ sab: '24h' }, SAB_MEIO_DIA).texto, 'Aberta agora');
  });

  test('expediente que passa da meia-noite (bar): vale também na madrugada do dia seguinte', () => {
    const bar = { sex: '18:00-02:00', sab: '18:00-02:00', dom: 'fechado' };
    const sabMadrugada = dia('2026-12-12T04:30:00Z'); // sábado 01:30 em SP (ainda vale o expediente de sexta)
    assert.equal(statusFuncionamento(bar, sabMadrugada).agoraAberta, true);
    assert.equal(statusFuncionamento(bar, sabMadrugada).fecha, '02:00');
    const sabNoite = dia('2026-12-12T23:00:00Z'); // 20:00
    assert.equal(statusFuncionamento(bar, sabNoite).agoraAberta, true);
    const domMadrugada = dia('2026-12-13T05:30:00Z'); // domingo 02:30: já fechou
    assert.equal(statusFuncionamento(bar, domMadrugada).agoraAberta, false);
    assert.equal(statusFuncionamento(bar, dia('2026-12-12T18:00:00Z')).agoraAberta, false, 'sábado 15:00: ainda não abriu');
  });

  test('sem informação: desconhecido (nunca chuta aberta nem fechada)', () => {
    assert.deepEqual(statusFuncionamento(null, SAB_MEIO_DIA), { sabe: false, agoraAberta: null, hoje: null, abre: null, fecha: null });
    assert.equal(descreverFuncionamento(null, SAB_MEIO_DIA).texto, 'Horário não encontrado');
    // só a segunda foi achada; hoje é sábado
    const so = { seg: '09:00-18:00' };
    assert.equal(statusFuncionamento(so, SAB_MEIO_DIA).agoraAberta, null);
    assert.equal(statusFuncionamento(so, SAB_MEIO_DIA).hoje, null);
    assert.equal(descreverFuncionamento(so, SAB_MEIO_DIA).tipo, 'desconhecido');
    assert.equal(abreNoDia(so, 'sab'), null);
    assert.equal(abreNoDia(so, 'seg'), true);
    assert.equal(abreNoDia({ dom: 'fechado' }, 'dom'), false);
  });

  test('resumo da semana', () => {
    assert.equal(resumoDaSemana({ seg: '09:00-18:00', sab: '08:00-12:00,14:00-18:00', dom: 'fechado', ter: '24h' }), 'seg 09:00-18:00 · ter 24 horas · sáb 08:00-12:00 e 14:00-18:00 · dom fechado');
    assert.equal(resumoDaSemana(null), '');
  });
});

describe('filtro de funcionamento', () => {
  const abertaSab = { sab: '09:00-13:00', dom: 'fechado' };
  const fechadaSab = { sab: 'fechado', dom: 'fechado' };
  test('agora / hoje / sábado / domingo; sem horário só passa com "incluir sem horário"', () => {
    for (const [horarios, filtro, incluir, esperado] of [
      [abertaSab, 'agora', false, true],
      [abertaSab, 'hoje', false, true],
      [abertaSab, 'sabado', false, true],
      [abertaSab, 'domingo', false, false],
      [fechadaSab, 'agora', false, false],
      [fechadaSab, 'hoje', true, false],
      [fechadaSab, 'sabado', true, false],
      [null, 'agora', false, false],
      [null, 'agora', true, true],
      [{ seg: '09:00-18:00' }, 'sabado', false, false],
      [{ seg: '09:00-18:00' }, 'sabado', true, true],
      [null, 'qualquer', false, true],
      [null, undefined, false, true],
      [null, 'inventado', false, true],
    ]) assert.equal(passaFuncionamento(horarios, filtro, incluir, SAB_MEIO_DIA), esperado, `${JSON.stringify(horarios)} ${filtro} incluir=${incluir}`);
  });

  test('passaFiltros junta com os demais filtros e usa o relógio recebido', () => {
    const e = { instagram: { tem: true, seguidores: 5000 }, site: { tipo: 'nenhum' }, whatsapp: { tem: false }, horarios: abertaSab };
    const f = (extra) => ({ ...filtrosPadrao(), ...extra });
    assert.equal(passaFiltros(e, f({ funcionamento: 'domingo', semHorario: false }), SAB_MEIO_DIA), false);
    assert.equal(passaFiltros(e, f({ funcionamento: 'agora', semHorario: false }), SAB_MEIO_DIA), true);
    assert.equal(passaFiltros(e, f({ funcionamento: 'agora', semHorario: false }), dia('2026-12-12T20:00:00Z')), false, 'às 17:00 já fechou');
    assert.equal(passaFiltros(e, f({ funcionamento: 'agora', instagram: 'sem' }), SAB_MEIO_DIA), false, 'os outros filtros continuam valendo');
    assert.equal(passaFiltros(e, filtrosPadrao(), SAB_MEIO_DIA), true, 'sem filtro de funcionamento, tudo passa');
  });
});
