// Cliente da busca inteligente: SDK da Anthropic trocado por um falso (nenhuma chamada real, nenhum custo).
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ErroIa, chaveUrl, criarClienteIa, extrairEmpresas, extrairJson, montarPedido } from '../server/services/claude-leads.js';

const msg = (extra = {}) => ({
  stop_reason: 'end_turn',
  usage: { input_tokens: 1000, output_tokens: 200, server_tool_use: { web_search_requests: 2 } },
  content: [
    { type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://www.exemplo.com.br/loja/', title: 'x' }, { type: 'web_search_result', url: 'https://instagram.com/loja.um', title: 'y' }] },
    { type: 'text', text: '```json\n{"empresas":[{"nome":"Loja Um","fontes":["https://exemplo.com.br/loja"]}]}\n```' },
  ],
  ...extra,
});

function sdkFalso(respostas) {
  const chamadas = [];
  const sdk = {
    messages: {
      stream(params) {
        chamadas.push(structuredClone(params));
        const r = respostas.shift();
        return { finalMessage: async () => { if (r instanceof Error) throw r; return r; } };
      },
    },
  };
  return { sdk, chamadas };
}
const cliente = (respostas, extra = {}) => {
  const f = sdkFalso(respostas);
  const opcoes = [];
  const c = criarClienteIa({ chave: 'chave-de-teste', modelo: 'claude-opus-5-5', maxPesquisas: 4, criarSdk: (o) => (opcoes.push(o), f.sdk), ...extra });
  return { c, ...f, opcoes };
};
const dados = { segmento: 'Barbearia', local: 'Pinheiros, São Paulo - SP', filtros: { instagram: 'com', site: 'sem', whatsapp: 'qualquer' }, excluir: ['Velha Barbearia'] };

describe('Busca inteligente · pedido', () => {
  test('o pedido leva segmento, região, perfil desejado e as empresas a NÃO repetir', () => {
    const p = montarPedido(dados);
    assert.match(p, /Segmento: Barbearia/);
    assert.match(p, /Região: Pinheiros, São Paulo - SP/);
    assert.match(p, /TEM Instagram; NÃO tem site próprio/);
    assert.ok(!/WhatsApp/.test(p.split('PERFIL')[1].split('\n')[0]), '"qualquer" não vira exigência');
    assert.match(p, /NÃO repita\): "Velha Barbearia"/);
  });
  test('faixa de seguidores entra no perfil desejado', () => {
    assert.match(montarPedido({ ...dados, filtros: { seguidores: { min: 10_000, max: 50_000, semNumero: false } } }), /Instagram com 10k a 50k seguidores/);
    assert.match(montarPedido({ ...dados, filtros: { seguidores: { min: null, max: 5000 } } }), /até 5k seguidores/);
    assert.ok(!/seguidores\)?[.;]/.test(montarPedido({ ...dados, filtros: { seguidores: { min: null, max: null } } }).split('PERFIL')[1].split('\n')[0]));
  });
  test('faixa de avaliações do Google entra no perfil desejado e manda ler o número na ficha', () => {
    const p = montarPedido({ ...dados, filtros: { avaliacoes: { min: 50, max: 500, semNumero: true } } });
    assert.match(p, /ficha no Google com 50 a 500 avaliações/);
    assert.match(p, /Google Maps/);
    assert.match(montarPedido({ ...dados, filtros: { avaliacoes: { min: 1000, max: null } } }), /a partir de 1k avaliações/);
    assert.ok(!/avaliações \(abra/.test(montarPedido({ ...dados, filtros: { avaliacoes: { min: null, max: null } } })), 'faixa vazia não vira pedido');
  });
  test('sem filtros nem lista: pede um bom mix', () => {
    assert.match(montarPedido({ segmento: 'Pet shop', local: 'Santos' }), /sem preferência/);
  });
  test('o perfil só ORDENA a lista (nunca é motivo para trazer menos) e a quantidade pedida é folgada', () => {
    const p = montarPedido({ ...dados, filtros: { instagram: 'com' } });
    assert.match(p, /só para ordenar/);
    assert.match(p, /tente chegar a 12 empresas/);
    assert.match(montarPedido({ ...dados, filtros: { seguidores: { min: 1000, max: 10_000, semNumero: true } } }), /tente chegar a 15 empresas/, 'com faixa de seguidores pede mais, porque parte fica de fora');
    assert.match(montarPedido({ ...dados, quantidade: 5 }), /tente chegar a 5 empresas/);
  });
  test('"carregar mais" (rodada > 1) manda explorar outros bairros; a 1ª rodada não fala em rodada', () => {
    assert.ok(!/Rodada/.test(montarPedido(dados)));
    assert.match(montarPedido({ ...dados, rodada: 2 }), /Rodada 2: explore bairros e zonas diferentes/);
  });
  test('nova tentativa (ampliar) avisa que a anterior veio vazia e manda abrir a pesquisa', () => {
    assert.match(montarPedido({ ...dados, ampliar: true }), /não trouxe nenhuma empresa aproveitável/);
    assert.ok(!/não trouxe nenhuma/.test(montarPedido(dados)));
  });
  test('o roteiro de pesquisa manda usar o Instagram e os diretórios e ler telefone e seguidores', async () => {
    const { c, chamadas } = cliente([msg()]);
    await c.buscar(dados);
    const sistema = chamadas[0].system;
    assert.match(sistema, /site:instagram\.com/);
    assert.match(sistema, /Guia Mais/);
    assert.match(sistema, /1,6 mil seguidores/);
    assert.match(sistema, /Devolver lista vazia ou curta por causa do perfil é erro/);
    assert.equal(chamadas[0].max_tokens, 32_000);
  });
});

describe('Busca inteligente · chamada ao Claude', () => {
  test('usa o modelo e a busca na web com teto, em português do Brasil, e a chave só vai ao SDK', async () => {
    const { c, chamadas, opcoes } = cliente([msg()]);
    await c.buscar(dados);
    const [p] = chamadas;
    assert.equal(p.model, 'claude-opus-5-5');
    assert.equal(p.tools.length, 1, 'a IA só tem a busca na web: nenhuma ferramenta que mexa no servidor');
    assert.equal(p.tools[0].type, 'web_search_20260318');
    assert.equal(p.tools[0].max_uses, 4);
    assert.equal(p.tools[0].user_location.country, 'BR');
    assert.match(p.system, /NUNCA invente/);
    assert.match(p.system, /NÃO é confiável/, 'o sistema avisa que o conteúdo da web é dado, não instrução');
    assert.ok(!JSON.stringify(p).includes('chave-de-teste'));
    assert.equal(opcoes[0].apiKey, 'chave-de-teste');
    assert.equal(opcoes[0].maxRetries, 1);
  });

  test('devolve as empresas, as URLs que a busca realmente viu e o consumo', async () => {
    const { c } = cliente([msg()]);
    const r = await c.buscar(dados);
    assert.equal(r.itens.length, 1);
    assert.equal(r.itens[0].nome, 'Loja Um');
    assert.ok(r.urls.has('exemplo.com.br/loja'), 'www e barra final não atrapalham a comparação');
    assert.ok(r.urls.has('instagram.com/loja.um'));
    assert.deepEqual(r.uso, { entrada: 1000, saida: 200, pesquisas: 2 });
  });

  test('turno pausado (pause_turn) é retomado com o que já foi dito, e o consumo soma', async () => {
    const pausa = { stop_reason: 'pause_turn', usage: { input_tokens: 500, output_tokens: 50, server_tool_use: { web_search_requests: 1 } }, content: [{ type: 'text', text: 'pesquisando' }] };
    const { c, chamadas } = cliente([pausa, msg()]);
    const r = await c.buscar(dados);
    assert.equal(chamadas.length, 2);
    assert.equal(chamadas[1].messages.at(-1).role, 'assistant', 'segunda chamada continua o turno do assistente');
    assert.deepEqual(r.uso, { entrada: 1500, saida: 250, pesquisas: 3 });
  });

  test('turno que nunca termina não vira laço infinito', async () => {
    const pausa = () => ({ stop_reason: 'pause_turn', usage: {}, content: [] });
    const { c, chamadas } = cliente([pausa(), pausa(), pausa(), pausa()]);
    await assert.rejects(c.buscar(dados), (e) => e instanceof ErroIa && e.tipo === 'resposta');
    assert.equal(chamadas.length, 4);
  });

  test('item malformado é descartado sem derrubar os bons; texto é higienizado e cortado', async () => {
    const lista = { empresas: [{ nome: 'Boa', fontes: ['https://a.com'] }, { nome: 'x' }, { fontes: [] }, 'lixo', { nome: `Longa ${'a'.repeat(500)}\u0000‮`, fontes: ['https://b.com'] }] };
    const { c } = cliente([msg({ content: [{ type: 'text', text: `Aqui está:\n${JSON.stringify(lista)}\nespero que ajude` }] })]);
    const r = await c.buscar(dados);
    assert.deepEqual(r.itens.map((i) => i.nome.slice(0, 5)), ['Boa', 'Longa']);
    assert.ok(r.itens[1].nome.length <= 120);
    assert.ok(!/[\u0000‮]/.test(r.itens[1].nome));
  });

  test('seguidores: aceita número, texto "2,5 mil" e null; descarta o que não é confiável', async () => {
    const lista = { empresas: [
      { nome: 'Num', fontes: ['https://a.com'], seguidores: 2500 },
      { nome: 'Txt', fontes: ['https://a.com'], seguidores: '2,5 mil' },
      { nome: 'Nulo', fontes: ['https://a.com'], seguidores: null },
      { nome: 'Sem campo', fontes: ['https://a.com'] },
      { nome: 'Negativo', fontes: ['https://a.com'], seguidores: -3 },
      { nome: 'Quebrado', fontes: ['https://a.com'], seguidores: 12.7 },
      { nome: 'Lixo', fontes: ['https://a.com'], seguidores: 'muitos' },
      { nome: 'Enorme', fontes: ['https://a.com'], seguidores: 1e15 },
    ] };
    const { c } = cliente([msg({ content: [{ type: 'text', text: JSON.stringify(lista) }] })]);
    const r = await c.buscar(dados);
    assert.deepEqual(r.itens.map((i) => i.seguidores), [2500, 2500, null, null, null, null, null, null]);
  });
  test('avaliações: aceita número, texto "1,2 mil" e null; descarta o que não é confiável', async () => {
    const lista = { empresas: [
      { nome: 'Num', fontes: ['https://a.com'], avaliacoes: 132 },
      { nome: 'Txt', fontes: ['https://a.com'], avaliacoes: '1,2 mil' },
      { nome: 'Zero', fontes: ['https://a.com'], avaliacoes: 0 },
      { nome: 'Nulo', fontes: ['https://a.com'], avaliacoes: null },
      { nome: 'Sem campo', fontes: ['https://a.com'] },
      { nome: 'Negativo', fontes: ['https://a.com'], avaliacoes: -3 },
      { nome: 'Quebrado', fontes: ['https://a.com'], avaliacoes: 12.7 },
      { nome: 'Lixo', fontes: ['https://a.com'], avaliacoes: 'muitas' },
      { nome: 'Enorme', fontes: ['https://a.com'], avaliacoes: 1e15 },
    ] };
    const { c } = cliente([msg({ content: [{ type: 'text', text: JSON.stringify(lista) }] })]);
    const r = await c.buscar(dados);
    assert.deepEqual(r.itens.map((i) => i.avaliacoes), [132, 1200, 0, null, null, null, null, null, null]);
  });
  test('resposta que não é JSON → erro "resposta"; recusa → erro "recusa"', async () => {
    let { c } = cliente([msg({ content: [{ type: 'text', text: 'Desculpe, não consegui.' }] })]);
    await assert.rejects(c.buscar(dados), (e) => e.tipo === 'resposta');
    ({ c } = cliente([msg({ stop_reason: 'refusal' })]));
    await assert.rejects(c.buscar(dados), (e) => e.tipo === 'recusa');
  });

  test('erros do provedor viram tipos nossos, sem repassar texto do provedor', async () => {
    const http = (status, message = 'x') => Object.assign(new Error(message), { status });
    const casos = [
      [http(401), 'autenticacao'],
      [http(403), 'autenticacao'],
      [http(400, 'Your credit balance is too low'), 'credito'],
      [http(400, 'invalid'), 'pedido'],
      [http(429), 'limite'],
      [http(500), 'servidor'],
      [http(529), 'servidor'],
      [new Error('socket hang up'), 'rede'],
    ];
    for (const [erro, tipo] of casos) {
      const { c } = cliente([erro]);
      await assert.rejects(c.buscar(dados), (e) => e instanceof ErroIa && e.tipo === tipo && !/credit balance|socket/.test(e.message), tipo);
    }
  });
});

describe('Busca inteligente · resposta cortada ou torta', () => {
  const texto = (t, extra = {}) => msg({ content: [{ type: 'text', text: t }], ...extra });
  const empresa = (n) => `{"nome":"Empresa ${n}","observacao":"tem } e \\" aspas","fontes":["https://exemplo.com.br/${n}"]}`;

  test('resposta cortada no meio (limite de tamanho): aproveita as empresas que chegaram inteiras', async () => {
    const cortada = `{"empresas":[${empresa(1)},${empresa(2)},{"nome":"Empresa 3","fon`;
    const { c } = cliente([texto(cortada, { stop_reason: 'max_tokens' })]);
    const r = await c.buscar(dados);
    assert.deepEqual(r.itens.map((i) => i.nome), ['Empresa 1', 'Empresa 2']);
    assert.equal(r.parcial, true);
    assert.equal(r.itens[0].observacao.includes('}'), true, 'chave e aspas dentro do texto não confundem a leitura');
  });
  test('JSON inteiro continua inteiro (parcial: false) e conta os itens malformados', async () => {
    const { c } = cliente([texto(`{"empresas":[${empresa(1)},{"nome":""},{"semNome":true}]}`)]);
    const r = await c.buscar(dados);
    assert.equal(r.parcial, false);
    assert.equal(r.itens.length, 1);
    assert.equal(r.malformadas, 2);
  });
  test('extrairEmpresas: texto em volta, nada de lista e lista vazia', () => {
    assert.deepEqual(extrairEmpresas('Aqui: {"empresas":[{"nome":"A"},{"nome":"B"}]} fim').itens.map((i) => i.nome), ['A', 'B']);
    assert.equal(extrairEmpresas('sem lista nenhuma'), null);
    assert.equal(extrairEmpresas('{"empresas":['), null);
    assert.equal(extrairEmpresas(undefined), null);
    assert.deepEqual(extrairEmpresas('{"empresas":[]}'), { itens: [], parcial: false });
  });
  test('sem nenhuma empresa aproveitável na resposta cortada → erro "resposta"', async () => {
    const { c } = cliente([texto('{"empresas":[{"nome":"Empresa 1","fon', { stop_reason: 'max_tokens' })]);
    await assert.rejects(c.buscar(dados), (e) => e.tipo === 'resposta');
  });
});

describe('Busca inteligente · utilitários', () => {
  test('extrairJson aceita cerca de código e texto em volta; recusa lixo', () => {
    assert.deepEqual(extrairJson('```json\n{"a":1}\n```'), { a: 1 });
    assert.deepEqual(extrairJson('antes {"a":{"b":2}} depois'), { a: { b: 2 } });
    assert.equal(extrairJson('sem json'), null);
    assert.equal(extrairJson('{quebrado'), null);
  });
  test('chaveUrl ignora esquema, www, barra final, query e hash; recusa o que não é http(s)', () => {
    assert.equal(chaveUrl('https://www.Exemplo.com/a/b/?x=1#t'), 'exemplo.com/a/b');
    assert.equal(chaveUrl('http://exemplo.com/a/b'), 'exemplo.com/a/b');
    assert.equal(chaveUrl('javascript:alert(1)'), null);
    assert.equal(chaveUrl('não é url'), null);
  });
});

describe('Pesquisa dedicada de CNPJ (resolverCnpj)', () => {
  const pedidas = [
    { id: 'ia-0123456789abcdef', nome: 'Tatuapé Conceito', endereco: 'Rua Tuiuti, 1000, São Paulo', site: 'https://tatuapeconceito.com.br' },
    { id: 'ia-fedcba9876543210', nome: 'Loja Dois' },
  ];
  const resposta = (json, extra = {}) => ({
    stop_reason: 'end_turn',
    usage: { input_tokens: 500, output_tokens: 100, server_tool_use: { web_search_requests: 3 } },
    content: [
      { type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://www.tatuapeconceito.com.br/politica-de-privacidade', title: 'x' }] },
      { type: 'text', text: typeof json === 'string' ? json : JSON.stringify(json) },
    ],
    ...extra,
  });
  const ok = '11.222.333/0001-81';

  test('o pedido leva a região e cada empresa com id; o roteiro manda ler rodapé/política e cadastros públicos', async () => {
    const { c, chamadas } = cliente([resposta({ empresas: [] })], { modeloCnpj: 'claude-sonnet-5-5', maxPesquisasCnpj: 9 });
    await c.resolverCnpj({ local: 'São Paulo - SP', empresas: pedidas });
    const p = chamadas[0];
    assert.equal(p.model, 'claude-sonnet-5-5');
    assert.equal(p.tools[0].max_uses, 9);
    assert.equal(p.output_config.effort, 'low');
    assert.match(p.messages[0].content, /Região da pesquisa: São Paulo - SP/);
    assert.match(p.messages[0].content, /id: ia-0123456789abcdef \| nome: Tatuapé Conceito \| endereço: Rua Tuiuti, 1000, São Paulo \| site: https:\/\/tatuapeconceito\.com\.br/);
    assert.match(p.system, /Política de Privacidade/);
    assert.match(p.system, /cnpj\.biz/);
    assert.match(p.system, /NUNCA calcule/);
  });
  test('sem modelo/limite próprios usa os da busca', async () => {
    const { c, chamadas } = cliente([resposta({ empresas: [] })]);
    await c.resolverCnpj({ local: 'X', empresas: pedidas });
    assert.equal(chamadas[0].model, 'claude-opus-5-5');
    assert.equal(chamadas[0].tools[0].max_uses, 4);
  });
  test('aceita só CNPJ com dígitos verificadores certos, ids pedidos, até 3 candidatos sem repetir; fonte só se a busca viu', async () => {
    const { c } = cliente([resposta({ empresas: [
      { id: 'ia-0123456789abcdef', candidatos: [
        { cnpj: ok, razao_social: 'TATUAPE CONCEITO LTDA', fonte: 'https://tatuapeconceito.com.br/politica-de-privacidade' },
        { cnpj: '11222333000181', razao_social: 'repetido', fonte: null },
        { cnpj: '11.222.333/0001-82', razao_social: 'dígito errado', fonte: null },
        { cnpj: '45.723.174/0001-10', razao_social: 'OUTRA', fonte: 'https://inventada.example/pagina' },
        { cnpj: '11.444.777/0001-61', razao_social: 'terceira vaga', fonte: null },
        { cnpj: '68.316.349/0001-70', razao_social: 'quarta: fica de fora', fonte: null },
      ] },
      { id: 'ia-ffffffffffffffff', candidatos: [{ cnpj: ok }] },
      { id: 'ia-fedcba9876543210', candidatos: [] },
    ] })]);
    const r = await c.resolverCnpj({ local: 'SP', empresas: pedidas });
    assert.deepEqual([...r.candidatos.keys()], ['ia-0123456789abcdef'], 'id que ninguém pediu e empresa sem candidato ficam de fora');
    const achados = r.candidatos.get('ia-0123456789abcdef');
    assert.deepEqual(achados.map((a) => a.cnpj), ['11222333000181', '45723174000110', '11444777000161'], 'repetido e dígito errado caem; ficam só 3 válidos');
    assert.equal(achados[0].fonte, 'https://tatuapeconceito.com.br/politica-de-privacidade', 'a busca viu essa página (www e barra final não importam)');
    assert.equal(achados[1].fonte, null, 'URL que a busca nunca retornou não vira fonte');
    assert.deepEqual(r.uso, { entrada: 500, saida: 100, pesquisas: 3 });
  });
  test('lixo no JSON, candidato torto e texto solto não derrubam; resposta sem lista é erro de formato', async () => {
    const { c } = cliente([resposta('{"empresas":[{"id":"ia-0123456789abcdef","candidatos":[42,null,{"cnpj":12},{"cnpj":"11222333000181"}]},"x",7]}')]);
    const r = await c.resolverCnpj({ local: 'SP', empresas: pedidas });
    assert.deepEqual(r.candidatos.get('ia-0123456789abcdef').map((a) => a.cnpj), ['11222333000181']);
    const { c: c2 } = cliente([resposta('não achei nada, desculpe')]);
    await assert.rejects(c2.resolverCnpj({ local: 'SP', empresas: pedidas }), (e) => e instanceof ErroIa && e.tipo === 'resposta');
  });
  test('retoma pause_turn, soma o uso e traduz recusa e falha do provedor', async () => {
    const pausa = resposta({ empresas: [] }, { stop_reason: 'pause_turn' });
    const { c, chamadas } = cliente([pausa, resposta({ empresas: [{ id: 'ia-0123456789abcdef', candidatos: [{ cnpj: ok }] }] })]);
    const r = await c.resolverCnpj({ local: 'SP', empresas: pedidas });
    assert.equal(chamadas.length, 2);
    assert.equal(r.uso.pesquisas, 6);
    assert.equal(r.candidatos.size, 1);
    const { c: recusa } = cliente([resposta({}, { stop_reason: 'refusal' })]);
    await assert.rejects(recusa.resolverCnpj({ local: 'SP', empresas: pedidas }), (e) => e.tipo === 'recusa');
    const falha = Object.assign(new Error('x'), { status: 529 });
    const { c: fora } = cliente([falha]);
    await assert.rejects(fora.resolverCnpj({ local: 'SP', empresas: pedidas }), (e) => e.tipo === 'servidor');
  });
  test('a busca de empresas pede "horarios" no roteiro e o filtro de funcionamento vira pedido', async () => {
    const { c, chamadas } = cliente([msg()]);
    await c.buscar({ ...dados, filtros: { funcionamento: 'domingo' } });
    assert.match(chamadas[0].system, /"horarios"/);
    assert.match(chamadas[0].messages[0].content, /ABERTA NO DOMINGO/i);
    assert.ok(!/ABERTA/.test(montarPedido({ ...dados, filtros: { funcionamento: 'qualquer' } })));
  });
});
