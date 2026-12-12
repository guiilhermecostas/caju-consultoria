// SDR · escolha do CNPJ certo entre candidatos (função pura, sem rede).
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { cidadeCombina, escolherRegistro, nomeCombina } from '../server/services/sdr-registro.js';
import { paginasParaCnpj } from '../server/services/sdr-analise.js';

const receita = (extra = {}) => ({ cnpj: '11222333000181', razaoSocial: 'TATUAPE CONCEITO COMERCIO DE ROUPAS LTDA', nomeFantasia: 'TATUAPE CONCEITO', situacao: 'ATIVA', municipio: 'SAO PAULO', matriz: true, ...extra });
const empresa = { nome: 'Tatuapé Conceito', endereco: 'Rua Tuiuti, 1000 - Tatuapé, São Paulo - SP' };

describe('SDR · nome e cidade', () => {
  test('nome combina por palavras, por nome colado e ignora termos genéricos', () => {
    assert.equal(nomeCombina('Tatuapé Conceito', 'TATUAPE CONCEITO LTDA'), true);
    assert.equal(nomeCombina('TatuapeConceito', 'TATUAPE CONCEITO COMERCIO LTDA'), true, 'instagram/site escrevem sem espaço');
    assert.equal(nomeCombina('Barbearia Alfa', 'DELTA BARBEARIA LTDA'), false, '"barbearia" sozinha não prova nada');
    assert.equal(nomeCombina('Loja do Zé', 'COMERCIO DE ROUPAS JOSE LTDA'), false);
    assert.equal(nomeCombina('ab', 'abc ltda'), false, 'nome curto demais não vale por inclusão');
  });
  test('cidade do CNPJ aparece no endereço ou na região pesquisada (sem acento, sem caixa)', () => {
    assert.equal(cidadeCombina('SAO PAULO', 'Rua X, São Paulo - SP'), true);
    assert.equal(cidadeCombina('SANTOS', null, 'Pinheiros, São Paulo'), false);
    assert.equal(cidadeCombina(null, 'São Paulo'), false);
    assert.equal(cidadeCombina('SP', 'São Paulo'), false, 'sigla curta não prova cidade');
  });
});

describe('SDR · escolherRegistro', () => {
  test('sem candidato, ou só CNPJ que não existe na Receita → null', () => {
    assert.equal(escolherRegistro(empresa, []), null);
    assert.equal(escolherRegistro(empresa, [{ cnpj: '11222333000181', origens: ['busca'], receita: null }]), null);
  });
  test('candidato achado só pela IA e com nome de outra empresa é descartado', () => {
    const r = escolherRegistro(empresa, [{ cnpj: '2', origens: ['ia'], receita: receita({ razaoSocial: 'JOAO SILVA LTDA', nomeFantasia: null }) }]);
    assert.equal(r, null);
  });
  test('CNPJ do site da empresa vale mesmo com razão social de pessoa, mas com confiança "média" (nome não confere)', () => {
    const r = escolherRegistro(empresa, [{ cnpj: '2', origens: ['site'], receita: receita({ razaoSocial: 'MARIA SOUZA', nomeFantasia: null, municipio: 'CAMPINAS' }) }], { local: 'São Paulo' });
    assert.equal(r.receita.razaoSocial, 'MARIA SOUZA');
    assert.equal(r.confianca, 'media');
  });
  test('entre matriz e filial, vence quem está na cidade da empresa; mais fontes concordando soma pontos', () => {
    const filial = { cnpj: '4', origens: ['busca'], receita: receita({ cnpj: '4', municipio: 'CAMPINAS', matriz: false }) };
    const daCidade = { cnpj: '5', origens: ['busca'], receita: receita({ cnpj: '5', municipio: 'SAO PAULO', matriz: false }) };
    assert.equal(escolherRegistro(empresa, [filial, daCidade], { local: 'São Paulo' }).receita.cnpj, '5');
    const concordam = { cnpj: '6', origens: ['ia', 'busca', 'site'], receita: receita({ cnpj: '6' }) };
    const um = { cnpj: '7', origens: ['busca'], receita: receita({ cnpj: '7' }) };
    const r = escolherRegistro(empresa, [um, concordam], { local: 'São Paulo' });
    assert.equal(r.receita.cnpj, '6');
    assert.equal(r.concorrentes, 1);
    assert.equal(r.confianca, 'alta');
  });
  test('nome bate mas cidade e fonte única diferentes → "média" (a tela avisa para conferir)', () => {
    const r = escolherRegistro(empresa, [{ cnpj: '8', origens: ['busca'], receita: receita({ cnpj: '8', municipio: 'CURITIBA' }) }], { local: 'São Paulo' });
    assert.equal(r.confianca, 'media');
  });
  test('empresa baixada perde para a ativa de mesmo nome', () => {
    const baixada = { cnpj: '9', origens: ['busca'], receita: receita({ cnpj: '9', situacao: 'BAIXADA' }) };
    const ativa = { cnpj: '10', origens: ['busca'], receita: receita({ cnpj: '10' }) };
    assert.equal(escolherRegistro(empresa, [baixada, ativa], { local: 'São Paulo' }).receita.cnpj, '10');
  });
});

describe('SDR · páginas do site onde o CNPJ costuma estar', () => {
  const html = `
    <a href="/politica-de-privacidade">Privacidade</a>
    <a href="/contato">Fale</a>
    <a href="https://www.loja.com.br/termos-de-uso#topo">Termos</a>
    <a href="https://outro-site.com/privacidade">de outro site</a>
    <a href="/catalogo.pdf">Catálogo de contato</a>
    <a href="javascript:void(0)">contato</a>
    <a href="mailto:a@b.com">contato</a>
    <a href="/produtos">Produtos</a>
    <a href="/quem-somos">Sobre</a>
    <a href="/contato">Contato de novo</a>`;
  test('só links do MESMO site, sem arquivos, sem repetir, no máximo 3 e na ordem do HTML', () => {
    assert.deepEqual(paginasParaCnpj(html, 'https://loja.com.br/'), ['https://loja.com.br/politica-de-privacidade', 'https://loja.com.br/contato', 'https://www.loja.com.br/termos-de-uso']);
    assert.deepEqual(paginasParaCnpj(html, 'https://loja.com.br/', 1), ['https://loja.com.br/politica-de-privacidade']);
  });
  test('base inválida, HTML vazio e a própria página não geram nada', () => {
    assert.deepEqual(paginasParaCnpj(html, 'isso não é url'), []);
    assert.deepEqual(paginasParaCnpj('', 'https://loja.com.br'), []);
    assert.deepEqual(paginasParaCnpj('<a href="/contato">contato</a>', 'https://loja.com.br/contato'), []);
  });
  test('endereço com usuário e senha ou outro protocolo é ignorado', () => {
    assert.deepEqual(paginasParaCnpj('<a href="https://u:p@loja.com.br/contato">contato</a><a href="ftp://loja.com.br/contato">contato</a>', 'https://loja.com.br'), []);
  });
});
