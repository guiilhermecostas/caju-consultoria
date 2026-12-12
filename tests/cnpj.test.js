// Consulta de CNPJ (BrasilAPI) com fetch falso: nenhuma chamada real.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ErroCnpj, criarClienteCnpj, resumirCnpj } from '../server/services/cnpj.js';

const resposta = (status, corpo) => ({ ok: status >= 200 && status < 300, status, json: async () => { if (corpo === undefined) throw new Error('sem corpo'); return corpo; } });
const cliente = (fn) => {
  const chamadas = [];
  return { c: criarClienteCnpj({ baseUrl: 'https://api.exemplo.test', fetchFn: async (url, op) => (chamadas.push({ url, op }), fn(url, op)) }), chamadas };
};
const bruto = {
  razao_social: 'ALFA SERVICOS DE BELEZA LTDA', nome_fantasia: 'Barbearia Alfa', descricao_situacao_cadastral: 'ATIVA', data_inicio_atividade: '2019-03-04',
  cnae_fiscal_descricao: 'Atividades de barbearia', municipio: 'SAO PAULO', uf: 'SP', bairro: 'TATUAPE', cep: '03071000', identificador_matriz_filial: 1, cpf: '12345678900', ddd_telefone_1: '1133334444',
  qsa: [{ nome_socio: 'MARIA DA SILVA', qualificacao_socio: 'Sócio-Administrador', cnpj_cpf_do_socio: '***123456**' }, { nome_socio: 'JOAO SOUZA', qualificacao_socio: 'Sócio' }],
};

describe('Consulta de CNPJ', () => {
  test('resume só o que a tela usa (sem CPF, telefone nem documentos dos sócios)', async () => {
    const { c, chamadas } = cliente(() => resposta(200, bruto));
    const r = await c.consultar('11.222.333/0001-81');
    assert.equal(chamadas[0].url, 'https://api.exemplo.test/api/cnpj/v1/11222333000181');
    assert.equal(chamadas[0].op.redirect, 'error', 'não segue redirecionamento');
    assert.deepEqual(r, {
      cnpj: '11222333000181', razaoSocial: 'ALFA SERVICOS DE BELEZA LTDA', nomeFantasia: 'Barbearia Alfa', situacao: 'ATIVA', abertura: '2019-03-04', atividade: 'Atividades de barbearia', municipio: 'SAO PAULO', uf: 'SP', bairro: 'TATUAPE', cep: '03071000', matriz: true,
      socios: [{ nome: 'MARIA DA SILVA', qualificacao: 'Sócio-Administrador' }, { nome: 'JOAO SOUZA', qualificacao: 'Sócio' }],
    });
    assert.ok(!JSON.stringify(r).includes('12345678900') && !JSON.stringify(r).includes('***'));
  });
  test('CNPJ inválido nem sai da máquina; 404/400 = não existe na Receita (null)', async () => {
    const { c, chamadas } = cliente(() => resposta(404, {}));
    assert.equal(await c.consultar('11222333000182'), null);
    assert.equal(chamadas.length, 0);
    assert.equal(await c.consultar('11222333000181'), null);
  });
  test('limite, erro do servidor, rede caída e resposta torta viram ErroCnpj (a busca segue sem o registro)', async () => {
    const casos = [[() => resposta(429, {}), 'limite'], [() => resposta(500, {}), 'servidor'], [() => { throw new Error('ECONNRESET'); }, 'rede'], [() => resposta(200, undefined), 'servidor']];
    for (const [fn, tipo] of casos) {
      const { c } = cliente(fn);
      await assert.rejects(c.consultar('11222333000181'), (e) => e instanceof ErroCnpj && e.tipo === tipo, tipo);
    }
  });
  test('BrasilAPI fora do ar (rede, limite ou servidor): tenta a Minha Receita, que responde no mesmo formato', async () => {
    for (const falha of [() => resposta(500, {}), () => resposta(429, {}), () => { throw new Error('ECONNRESET'); }]) {
      const chamadas = [];
      const c = criarClienteCnpj({ baseUrl: 'https://principal.test', reservaUrl: 'https://reserva.test', fetchFn: async (url) => (chamadas.push(url), url.startsWith('https://principal.test') ? falha() : resposta(200, bruto)) });
      const r = await c.consultar('11222333000181');
      assert.equal(r.razaoSocial, 'ALFA SERVICOS DE BELEZA LTDA');
      assert.deepEqual(chamadas, ['https://principal.test/api/cnpj/v1/11222333000181', 'https://reserva.test/11222333000181']);
    }
  });
  test('404 da BrasilAPI = não existe (não pergunta à reserva); as duas fontes fora do ar → ErroCnpj', async () => {
    const chamadas = [];
    const naoExiste = criarClienteCnpj({ baseUrl: 'https://principal.test', reservaUrl: 'https://reserva.test', fetchFn: async (url) => (chamadas.push(url), resposta(404, {})) });
    assert.equal(await naoExiste.consultar('11222333000181'), null);
    assert.equal(chamadas.length, 1);
    const fora = criarClienteCnpj({ baseUrl: 'https://principal.test', reservaUrl: 'https://reserva.test', fetchFn: async () => resposta(503, {}) });
    await assert.rejects(fora.consultar('11222333000181'), (e) => e instanceof ErroCnpj && e.tipo === 'servidor');
    const semReserva = criarClienteCnpj({ baseUrl: 'https://principal.test', fetchFn: async () => resposta(503, {}) });
    await assert.rejects(semReserva.consultar('11222333000181'), ErroCnpj);
  });
  test('higieniza texto, limita sócios e descarta datas/UF estranhas', () => {
    const r = resumirCnpj({ razao_social: `<b>X</b>\u0000${'a'.repeat(400)}`, uf: 'sp', data_inicio_atividade: 'ontem', qsa: Array.from({ length: 20 }, (_, i) => ({ nome_socio: `Sócio ${i}` })).concat([{ nome_socio: '' }]) }, '11222333000181');
    assert.ok(r.razaoSocial.length <= 150 && !r.razaoSocial.includes('\u0000'));
    assert.equal(r.uf, null);
    assert.equal(r.abertura, null);
    assert.equal(r.socios.length, 8);
    assert.equal(r.socios[0].qualificacao, null);
  });
});
