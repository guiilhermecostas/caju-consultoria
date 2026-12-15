// Microfone e alto-falante da ligação: regras puras de lista e de preferência guardada.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { CHAVE_AUDIO, ROTULO_PADRAO, idDisponivel, lerPreferencia, separarCameras, separarDispositivos, textoPreferencia } from '../shared/audio-dispositivos.js';

const info = (kind, deviceId, label = '') => ({ kind, deviceId, label, groupId: 'g' });

describe('separarDispositivos', () => {
  test('separa microfones e saídas; tira "default"/"communications"; mantém a ordem', () => {
    const r = separarDispositivos([
      info('audioinput', 'default', 'Padrão - Mic'),
      info('audioinput', 'communications', 'Comunicações - Mic'),
      info('audioinput', 'a1', 'MacBook Pro Microphone'),
      info('audioinput', 'a2', 'Headset'),
      info('audiooutput', 'default', 'Padrão - Alto-falante'),
      info('audiooutput', 'b1', 'MacBook Pro Speakers'),
      info('videoinput', 'v1', 'Câmera'),
    ]);
    assert.deepEqual(r.entradas, [{ id: 'a1', rotulo: 'MacBook Pro Microphone' }, { id: 'a2', rotulo: 'Headset' }]);
    assert.deepEqual(r.saidas, [{ id: 'b1', rotulo: 'MacBook Pro Speakers' }]);
  });

  test('antes da permissão os nomes vêm vazios: ganham "Microfone N" / "Alto-falante N"', () => {
    const r = separarDispositivos([info('audioinput', 'a1'), info('audioinput', 'a2', '   '), info('audiooutput', 'b1')]);
    assert.deepEqual(r.entradas.map((d) => d.rotulo), ['Microfone 1', 'Microfone 2']);
    assert.deepEqual(r.saidas.map((d) => d.rotulo), ['Alto-falante 1']);
  });

  test('repetidos, ids estranhos e lixo são ignorados; rótulo é limpo e cortado', () => {
    const r = separarDispositivos([
      info('audioinput', 'a1', 'Um'),
      info('audioinput', 'a1', 'Repetido'),
      info('audioinput', '', 'sem id'),
      info('audioinput', '../../x', 'caminho'),
      info('audioinput', '<script>', 'tag'),
      info('audioinput', 'a'.repeat(300), 'longo demais'),
      info('audioinput', 'a2', `Fone\u0000‮${'x'.repeat(200)}`),
      null,
      undefined,
      { kind: 'audioinput' },
      42,
    ]);
    assert.deepEqual(r.entradas.map((d) => d.id), ['a1', 'a2']);
    assert.equal(r.entradas[1].rotulo.length, 80);
    assert.ok(!/[\u0000‮]/.test(r.entradas[1].rotulo));
    assert.deepEqual(separarDispositivos(null), { entradas: [], saidas: [] });
    assert.deepEqual(separarDispositivos('texto'), { entradas: [], saidas: [] });
  });

  test('o mesmo id pode existir como microfone e como saída (headset)', () => {
    const r = separarDispositivos([info('audioinput', 'h1', 'Headset'), info('audiooutput', 'h1', 'Headset')]);
    assert.equal(r.entradas.length, 1);
    assert.equal(r.saidas.length, 1);
  });
});

describe('preferência guardada', () => {
  const lista = [{ id: 'a1', rotulo: 'A' }, { id: 'a2', rotulo: 'B' }];

  test('idDisponivel: só vale se o aparelho ainda existe', () => {
    assert.equal(idDisponivel('a2', lista), 'a2');
    assert.equal(idDisponivel('sumiu', lista), '');
    assert.equal(idDisponivel('', lista), '');
    assert.equal(idDisponivel(null, lista), '');
    assert.equal(idDisponivel(42, lista), '');
    assert.equal(idDisponivel('a1', []), '');
  });

  test('ida e volta; qualquer coisa fora do formato vira "padrão"', () => {
    assert.deepEqual(lerPreferencia(textoPreferencia({ entrada: 'abc123', saida: 'x+y/z=' })), { entrada: 'abc123', saida: 'x+y/z=' });
    assert.deepEqual(lerPreferencia(textoPreferencia({ entrada: '', saida: undefined })), { entrada: '', saida: '' });
    const vazio = { entrada: '', saida: '' };
    for (const ruim of [null, undefined, '', 'não é json {', '[]', '"texto"', '42', 'null', '{"entrada":42,"saida":{}}', '{"entrada":"<script>alert(1)</script>"}', `{"entrada":"${'a'.repeat(300)}"}`, '{"entrada":"a b"}']) {
      assert.deepEqual(lerPreferencia(ruim), vazio, String(ruim));
    }
  });

  test('constantes usadas na tela', () => {
    assert.equal(CHAVE_AUDIO, 'caju_lig_audio');
    assert.equal(ROTULO_PADRAO, 'Padrão do sistema');
  });
});

describe('separarCameras', () => {
  test('só câmeras, sem repetidas nem ids estranhos; sem nome vira "Câmera N"', () => {
    const r = separarCameras([
      info('videoinput', 'cam-1', 'Câmera do MacBook'),
      info('videoinput', 'cam-1', 'repetida'),
      info('videoinput', 'cam-2', ''),
      info('videoinput', '../etc', 'id com sequência de caminho'),
      info('videoinput', '', 'sem id'),
      info('audioinput', 'mic-1', 'microfone não entra'),
    ]);
    assert.deepEqual(r, [{ id: 'cam-1', rotulo: 'Câmera do MacBook' }, { id: 'cam-2', rotulo: 'Câmera 2' }]);
  });
  test('lixo no lugar da lista vira lista vazia e o rótulo perde caracteres de controle', () => {
    assert.deepEqual(separarCameras(null), []);
    assert.deepEqual(separarCameras([info('videoinput', 'c', 'Webcam\u202E\u0007 HD')]), [{ id: 'c', rotulo: 'Webcam HD' }]);
  });
});
