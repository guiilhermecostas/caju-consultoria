// Colinha do script de ligação: a fonte única (shared/script-ligacao.js) e o destaque dos trechos que a pessoa troca.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { SCRIPT_LIGACAO, partesDoScript } from '../shared/script-ligacao.js';

describe('colinha do script de ligação', () => {
  test('tem os 5 passos do roteiro, na ordem, cada um com fala e título', () => {
    assert.deepEqual(SCRIPT_LIGACAO.map((p) => p.id), ['abertura', 'permissao', 'pitch', 'fechamento', 'agendamento']);
    for (const p of SCRIPT_LIGACAO) {
      assert.ok(p.titulo.length > 3);
      assert.ok(p.falas.length >= 1 && p.falas.every((f) => typeof f === 'string' && f.length > 10), p.id);
    }
    assert.match(SCRIPT_LIGACAO[0].falas[0], /^Opa, é da \[nome da empresa\]\?$/);
    assert.match(SCRIPT_LIGACAO[1].falas[0], /Vou ser 100% honesto/);
    assert.match(SCRIPT_LIGACAO[3].falas[0], /Isso valeria a pena ter uma conversa/);
  });

  test('partesDoScript separa o que se troca ([entre colchetes]) do resto, sem perder nem repetir texto', () => {
    for (const passo of SCRIPT_LIGACAO) {
      for (const fala of passo.falas) assert.equal(partesDoScript(fala).map((x) => x.texto).join(''), fala, passo.id);
    }
    assert.deepEqual(partesDoScript('Meu nome é [nome], eu sou aqui do [bairro/cidade].'), [
      { texto: 'Meu nome é ', campo: false },
      { texto: '[nome]', campo: true },
      { texto: ', eu sou aqui do ', campo: false },
      { texto: '[bairro/cidade]', campo: true },
      { texto: '.', campo: false },
    ]);
    assert.deepEqual(partesDoScript('sem campos'), [{ texto: 'sem campos', campo: false }]);
    assert.deepEqual(partesDoScript(''), []);
    assert.deepEqual(partesDoScript(null), []);
    assert.deepEqual(partesDoScript('colchete [aberto sem fechar'), [{ texto: 'colchete [aberto sem fechar', campo: false }]);
  });

  test('os campos do roteiro são só os que a equipe preenche', () => {
    const campos = new Set(SCRIPT_LIGACAO.flatMap((p) => p.falas.flatMap((f) => partesDoScript(f).filter((x) => x.campo).map((x) => x.texto))));
    assert.deepEqual([...campos].sort(), ['[bairro/cidade]', '[cidade]', '[nicho]', '[nome da empresa]', '[nome]']);
  });
});
