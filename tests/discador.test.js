// Discador em lista: regras puras (fila, desfechos, textos).
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DISCADOR, STATUS_ITEM, aplicarDesfecho, proximoPendente, resumoDaFila, rotuloDoItem } from '../shared/discador.js';

const item = (status = 'pendente', extra = {}) => ({ chave: Math.random().toString(36), leadId: 'x', nome: 'N', status, ...extra });

describe('Discador · fila', () => {
  test('constantes combinam com o pedido: 25 s de toque e 1 s de respiro', () => {
    assert.equal(DISCADOR.toqueSeg, 25);
    assert.equal(DISCADOR.pausaEntreMs, 1000);
    assert.ok(Object.isFrozen(DISCADOR) && Object.isFrozen(STATUS_ITEM));
  });
  test('próximo pendente respeita a ordem; ligando e resolvidos não voltam', () => {
    const a = item('atendeu'); const b = item('ligando'); const c = item('pendente'); const d = item('pendente');
    assert.equal(proximoPendente([a, b, c, d]), c);
    assert.equal(proximoPendente([a, b]), null);
    assert.equal(proximoPendente([]), null);
  });
  test('resumo conta por situação', () => {
    const r = resumoDaFila([item('atendeu'), item('atendeu'), item('sem-resposta'), item('nao-completou'), item('pulada'), item('sem-telefone'), item('cancelada'), item('pendente'), item('ligando')]);
    assert.deepEqual(r, { total: 9, feitas: 7, pendentes: 2, atendeu: 2, semResposta: 2, puladas: 1, semTelefone: 1, naoLigadas: 1 });
  });
  test('rótulos: duração só de quem atendeu; "tocou 25 s" para quem não atendeu', () => {
    assert.equal(rotuloDoItem(item('atendeu', { duracao: 49 })), 'Atendeu · 0:49');
    assert.equal(rotuloDoItem(item('atendeu', { duracao: 0 })), 'Atendeu');
    assert.equal(rotuloDoItem(item('sem-resposta')), 'Não atendeu · tocou 25 s');
    assert.equal(rotuloDoItem(item('pendente')), 'Na fila');
    assert.equal(rotuloDoItem({ status: 'inexistente' }), '');
  });
});

describe('Discador · desfecho de cada ligação', () => {
  test('atendeu / sem resposta / não completou / pulada: anota e segue', () => {
    const a = item('ligando');
    assert.deepEqual(aplicarDesfecho(a, { tipo: 'atendeu', duracao: 61, ligacaoId: 'L1' }), { seguir: true });
    assert.deepEqual([a.status, a.duracao, a.ligacaoId], ['atendeu', 61, 'L1']);
    for (const tipo of ['sem-resposta', 'nao-completou', 'pulada']) {
      const i = item('ligando');
      assert.equal(aplicarDesfecho(i, { tipo }).seguir, true);
      assert.equal(i.status, tipo);
      assert.equal(i.duracao, 0);
    }
  });
  test('erro do CONTATO (telefone inválido, cliente sumiu): marca "sem telefone" e segue', () => {
    const i = item('ligando');
    assert.equal(aplicarDesfecho(i, { tipo: 'erro', codigo: 'NUMERO_INVALIDO', status: 422, mensagem: 'Sem telefone' }).seguir, true);
    assert.equal(i.status, 'sem-telefone');
    const j = item('ligando');
    assert.equal(aplicarDesfecho(j, { tipo: 'erro', status: 404, mensagem: 'x' }).seguir, true);
  });
  test('erro de SISTEMA (microfone, limite do dia, telefonia): o contato volta à fila e a lista pausa com o motivo', () => {
    for (const saida of [{ tipo: 'erro', fatal: true, mensagem: 'Sem microfone' }, { tipo: 'erro', status: 429, codigo: 'LIMITE_LIGACOES', mensagem: 'Limite do dia' }, { tipo: 'erro', status: 503, mensagem: 'Telefonia desligada' }, { tipo: 'erro', status: 500 }]) {
      const i = item('ligando');
      const r = aplicarDesfecho(i, saida);
      assert.equal(r.seguir, false);
      assert.equal(i.status, 'pendente', 'não perde o contato');
      assert.ok(r.motivo.length > 5);
    }
  });
});
