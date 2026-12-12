// Som curto ao ligar: sons prontos, validação do arquivo próprio e leitura do que fica guardado no navegador.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ARQUIVO_SOM, CHAVE_SOM, CHAVE_SOM_ARQUIVO, SONS, SOM_ARQUIVO, SOM_PADRAO, conferirArquivoDeSom, conferirDuracaoDoSom, duracaoDoSom, lerArquivoGuardado, lerSom, nomeDoSom, receitaDoSom, somValido, textoArquivoGuardado } from '../shared/som-ligacao.js';

describe('sons prontos', () => {
  test('ids únicos, rótulos preenchidos e o padrão novo existe', () => {
    const ids = SONS.map((s) => s.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(SONS.every((s) => s.rotulo.length > 1));
    assert.ok(ids.includes(SOM_PADRAO));
    assert.ok(ids.includes('padrao') && ids.includes('nenhum'));
  });

  test('cada receita é curta (< 1 s), baixinha e só usa ondas e frequências sensatas', () => {
    for (const s of SONS) {
      assert.ok(duracaoDoSom(s) < 1, `${s.id} dura ${duracaoDoSom(s)} s`);
      for (const p of s.passos) {
        assert.ok(['sine', 'square', 'triangle'].includes(p.onda), `${s.id}: onda ${p.onda}`);
        assert.ok(p.ganho > 0 && p.ganho <= 0.3, `${s.id}: ganho ${p.ganho}`);
        assert.ok(p.freq >= 200 && p.freq <= 4000 && (!p.freqFim || (p.freqFim >= 200 && p.freqFim <= 4000)), `${s.id}: frequência`);
        assert.ok(p.inicio >= 0 && p.duracao > 0.02, `${s.id}: tempos`);
      }
    }
  });

  test('"padrão da Twilio" e "sem som" não geram nota nenhuma', () => {
    assert.equal(receitaDoSom('padrao').passos.length, 0);
    assert.equal(receitaDoSom('nenhum').passos.length, 0);
    assert.equal(duracaoDoSom(null), 0);
    assert.equal(receitaDoSom('inexistente'), null);
  });
});

describe('preferência guardada', () => {
  test('só ids conhecidos valem; o resto volta ao padrão novo', () => {
    for (const s of SONS) assert.equal(lerSom(s.id), s.id);
    assert.equal(lerSom(SOM_ARQUIVO), SOM_ARQUIVO);
    for (const ruim of [null, undefined, '', 'sino ', '<script>', '__proto__', 'constructor', 42, {}, 'SINO']) assert.equal(lerSom(ruim), SOM_PADRAO, String(ruim));
    assert.equal(somValido('moeda'), true);
    assert.equal(somValido('toString'), false);
  });

  test('constantes usadas na tela', () => {
    assert.equal(CHAVE_SOM, 'caju_lig_som');
    assert.equal(CHAVE_SOM_ARQUIVO, 'caju_lig_som_arquivo');
  });
});

describe('arquivo de som da pessoa', () => {
  test('aceita áudio pequeno; recusa outros tipos, vazio e grande demais', () => {
    assert.equal(conferirArquivoDeSom({ tipo: 'audio/mpeg', bytes: 30_000 }).ok, true);
    assert.equal(conferirArquivoDeSom({ tipo: 'audio/wav', bytes: ARQUIVO_SOM.maxBytes }).ok, true);
    for (const ruim of [{ tipo: 'video/mp4', bytes: 10 }, { tipo: 'image/png', bytes: 10 }, { tipo: '', bytes: 10 }, { tipo: undefined, bytes: 10 }, { tipo: 'audio/mpeg', bytes: 0 }, { tipo: 'audio/mpeg', bytes: NaN }, { tipo: 'audio/mpeg', bytes: ARQUIVO_SOM.maxBytes + 1 }]) {
      const r = conferirArquivoDeSom(ruim);
      assert.equal(r.ok, false, JSON.stringify(ruim));
      assert.ok(r.motivo.length > 10);
    }
  });

  test('duração: até 5 s', () => {
    assert.equal(conferirDuracaoDoSom(0.4).ok, true);
    assert.equal(conferirDuracaoDoSom(5).ok, true);
    assert.equal(conferirDuracaoDoSom(5.01).ok, false);
    assert.match(conferirDuracaoDoSom(12.5).motivo, /12,5 s/);
    for (const x of [0, -1, NaN, Infinity, undefined]) assert.equal(conferirDuracaoDoSom(x).ok, false);
  });

  test('nome para mostrar: sem pasta, sem extensão, limpo e curto', () => {
    assert.equal(nomeDoSom('C:\\fakepath\\Meu Sino.mp3'), 'Meu Sino');
    assert.equal(nomeDoSom('/home/x/ping.wav'), 'ping');
    assert.equal(nomeDoSom('  a\u0000b\u202ec  .ogg'), 'abc');
    assert.equal(nomeDoSom(''), 'Meu som');
    assert.equal(nomeDoSom(undefined), 'Meu som');
    assert.equal(nomeDoSom('x'.repeat(200) + '.mp3').length, ARQUIVO_SOM.maxNome);
  });

  test('guardado: ida e volta; lixo, base64 inválido e arquivo grande demais viram null', () => {
    const ok = { nome: 'Meu Sino.mp3', dados: 'AAECAwQFBgc=' };
    assert.deepEqual(lerArquivoGuardado(textoArquivoGuardado(ok)), { nome: 'Meu Sino', dados: 'AAECAwQFBgc=' });
    for (const ruim of [null, '', 'nao e json', '[]', '{}', '{"dados":42}', '{"dados":""}', '{"dados":"não é base64!"}', '{"dados":"<script>"}', `{"dados":"${'A'.repeat(300_000)}"}`]) {
      assert.equal(lerArquivoGuardado(ruim), null, String(ruim).slice(0, 30));
    }
  });
});
