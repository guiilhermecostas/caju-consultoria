// SDR · Google Maps pelo Apify: regras puras (horário, ficha, fusão), cliente HTTP (token só no cabeçalho, erros, limite de tamanho)
// e a busca de ponta a ponta com as duas fontes (só uma, só a outra, as duas juntas, uma falhando). Nada de rede nem de dinheiro de verdade.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { carregarConfig } from '../server/config.js';
import { ErroIa, chaveUrl } from '../server/services/claude-leads.js';
import { ATOR_VALIDO, ErroMaps, criarClienteMaps, traduzirErroMaps } from '../server/services/maps-apify.js';
import { horariosDoMaps, mesclarEmpresas, mesmaEmpresa, montarEmpresaIa, montarEmpresaMaps, motivoDeDescarteMaps } from '../server/services/sdr-analise.js';
import { entrarComo, subir } from './ajuda.js';

const TOKEN = 'apify_api_TOKEN-SECRETO-QUE-NUNCA-PODE-VAZAR-123456';
const CHAVE_IA = 'sk-ant-chave-secreta-de-teste-que-nunca-pode-vazar';

/** Um lugar do jeito que o ator do Apify devolve. */
const lugar = (nome, extra = {}) => ({
  title: nome,
  categoryName: 'Barbearia',
  address: `Rua ${nome}, 100 - Tatuapé, São Paulo - SP`,
  phone: '+55 11 96987-5816',
  phoneUnformatted: '+5511969875816',
  website: null,
  totalScore: 4.8,
  reviewsCount: 132,
  placeId: `place-${nome}`,
  url: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(nome)}&query_place_id=place-${encodeURIComponent(nome)}`,
  permanentlyClosed: false,
  temporarilyClosed: false,
  isAdvertisement: false,
  openingHours: [
    { day: 'segunda-feira', hours: 'Fechado' },
    { day: 'terça-feira', hours: '10:00 to 20:00' },
    { day: 'quarta-feira', hours: '10:00 to 20:00' },
    { day: 'quinta-feira', hours: '10:00 to 20:00' },
    { day: 'sexta-feira', hours: '10:00 to 20:00' },
    { day: 'sábado', hours: '09:00 to 19:00' },
    { day: 'domingo', hours: 'Fechado' },
  ],
  ...extra,
});

describe('Maps · horário de funcionamento', () => {
  test('português, inglês com AM/PM, 24 horas, fechado e vários turnos viram o formato estrito', () => {
    const h = horariosDoMaps([
      { day: 'segunda-feira', hours: 'Fechado' },
      { day: 'terça-feira', hours: '10:00 to 20:00' },
      { day: 'Wednesday', hours: '9 AM to 6 PM' },
      { day: 'Thursday', hours: '9:30 AM to 12 PM, 2 to 6 PM' },
      { day: 'sexta-feira', hours: 'Aberto 24 horas' },
      { day: 'sábado', hours: '8 AM to 12 AM' },
      { day: 'domingo', hours: 'Closed' },
    ]);
    assert.deepEqual(h, { dom: 'fechado', seg: 'fechado', ter: '10:00-20:00', qua: '09:00-18:00', qui: '09:30-12:00,14:00-18:00', sex: '24h', sab: '08:00-24:00' });
  });

  test('formato que não conhecemos vira "não sei" (null), nunca um palpite; sem nada reconhecível, a semana toda é null', () => {
    const h = horariosDoMaps([
      { day: 'terça-feira', hours: 'Atende com hora marcada' },
      { day: 'quarta-feira', hours: '10:00 to 20:00' },
      { day: 'dia-inexistente', hours: '10:00 to 20:00' },
    ]);
    assert.equal(h.ter, null);
    assert.equal(h.qua, '10:00-20:00');
    assert.equal(horariosDoMaps(null), null);
    assert.equal(horariosDoMaps([{ day: 'terça-feira', hours: '???' }]), null);
    assert.equal(horariosDoMaps('segunda'), null);
  });
});

describe('Maps · ficha da empresa', () => {
  test('lugar do Maps vira a mesma ficha da busca do Claude (telefone em formato brasileiro, nota, avaliações, ficha ON, horário)', () => {
    const e = montarEmpresaMaps(lugar('London Barbearia'));
    assert.match(e.id, /^maps-[0-9a-f]{16}$/);
    assert.equal(e.origem, 'maps');
    assert.equal(e.nome, 'London Barbearia');
    assert.equal(e.categoria, 'Barbearia');
    assert.deepEqual(e.telefone, { texto: '(11) 96987-5816', digitos: '5511969875816', celular: true });
    assert.equal(e.whatsapp.nivel, 'provavel');
    assert.equal(e.whatsapp.link, 'https://wa.me/5511969875816');
    assert.equal(e.nota, 4.8);
    assert.equal(e.avaliacoes, 132);
    assert.equal(e.google.status, 'on');
    assert.match(e.google.url, /^https:\/\/www\.google\.com\/maps/);
    assert.equal(e.horarios.ter, '10:00-20:00');
    assert.equal(e.horarios.seg, 'fechado');
    assert.deepEqual(e.site, { tipo: 'nenhum', url: null });
    assert.equal(e.instagram.tem, false);
    assert.equal(e.verificacao, 'completa');
    assert.equal(e.registro, null);
  });

  test('o campo "site" é classificado: Instagram vira perfil, Linktree é agregador, Trinks é de terceiro, site da empresa fica para ser aberto', () => {
    const ig = montarEmpresaMaps(lugar('A', { website: 'https://www.instagram.com/barbearia.a/?hl=pt' }));
    assert.equal(ig.instagram.usuario, 'barbearia.a');
    assert.equal(ig.instagram.fonte, 'maps');
    assert.equal(ig.site.tipo, 'rede-social');
    assert.equal(montarEmpresaMaps(lugar('B', { website: 'https://linktr.ee/b' })).site.tipo, 'agregador');
    assert.equal(montarEmpresaMaps(lugar('C', { website: 'https://www.trinks.com/barbearia-c?utm_source=google' })).site.tipo, 'terceiro');
    const proprio = montarEmpresaMaps(lugar('D', { website: 'https://barbeariad.com.br/' }));
    assert.equal(proprio.site.tipo, 'proprio');
    assert.equal(proprio.verificacao, 'pendente');
    const zap = montarEmpresaMaps(lugar('E', { website: 'https://wa.me/5511955554444' }));
    assert.equal(zap.whatsapp.nivel, 'confirmado');
  });

  test('telefone fixo não vira WhatsApp; sem telefone fica null; texto de terceiros é limpo e limitado; nome vazio descarta o lugar', () => {
    const fixo = montarEmpresaMaps(lugar('F', { phone: '(11) 3333-4444', phoneUnformatted: '+551133334444' }));
    assert.equal(fixo.telefone.celular, false);
    assert.equal(fixo.whatsapp.nivel, 'nenhum');
    const sem = montarEmpresaMaps(lugar('G', { phone: null, phoneUnformatted: null }));
    assert.equal(sem.telefone, null);
    const sujo = montarEmpresaMaps(lugar('<b>H</b>'.repeat(60), { address: 'x'.repeat(900), totalScore: 99, reviewsCount: -4 }));
    assert.ok(sujo.nome.length <= 120);
    assert.ok(sujo.endereco.length <= 200);
    assert.equal(sujo.nota, null, 'nota fora de 0–5 é ignorada');
    assert.equal(sujo.avaliacoes, null);
    assert.equal(montarEmpresaMaps(lugar('   ', { title: '   ' })), null);
    assert.equal(montarEmpresaMaps({ phone: '+5511999998888' }), null);
  });

  test('fechada (definitiva ou temporária) e anúncio não servem para prospectar', () => {
    assert.equal(motivoDeDescarteMaps(lugar('X', { permanentlyClosed: true })), 'fechada');
    assert.equal(motivoDeDescarteMaps(lugar('X', { temporarilyClosed: true })), 'fechada');
    assert.equal(motivoDeDescarteMaps(lugar('X', { isAdvertisement: true })), 'anuncio');
    assert.equal(motivoDeDescarteMaps(lugar('X')), null);
  });
});

describe('Maps + Claude · fusão das fichas', () => {
  const iaItem = (nome, extra = {}) => ({ nome, categoria: 'Barbearia', endereco: `Rua ${nome}`, telefone: null, site: null, instagram: null, whatsapp: null, fontes: ['https://fonte.com/x'], observacao: 'Visto na web', ...extra });

  test('é a mesma empresa por telefone, por Instagram ou por nome igual (sem acento nem pontuação); parecida demais NÃO junta', () => {
    const m = montarEmpresaMaps(lugar('Barbearia Zé', { website: 'https://instagram.com/barbearia.ze' }));
    assert.equal(mesmaEmpresa(m, montarEmpresaIa(iaItem('Outro Nome', { telefone: '(11) 96987-5816', instagram: null }))), true, 'mesmo telefone');
    assert.equal(mesmaEmpresa(m, montarEmpresaIa(iaItem('Outro Nome', { instagram: '@Barbearia.Ze' }))), true, 'mesmo Instagram');
    assert.equal(mesmaEmpresa(m, montarEmpresaIa(iaItem('BARBEARIA ZE'))), true, 'mesmo nome sem acento');
    assert.equal(mesmaEmpresa(m, montarEmpresaIa(iaItem('Barbearia Zé Filial Santana', { telefone: '(11) 95555-0000' }))), false, 'nome parecido, outra unidade');
    const semDados = montarEmpresaMaps(lugar('Zé', { phone: null, phoneUnformatted: null }));
    assert.equal(mesmaEmpresa(semDados, montarEmpresaIa(iaItem('Zé'))), false, 'nome curtinho demais não basta');
  });

  test('a ficha final tem o melhor de cada fonte: telefone/nota/horário do Maps, Instagram/seguidores/WhatsApp confirmado do Claude', () => {
    const maps = montarEmpresaMaps(lugar('London Barbearia'));
    const claude = montarEmpresaIa(
      iaItem('London Barbearia', {
        instagram: '@london.barbearia',
        seguidores: 3200,
        whatsapp: 'https://wa.me/5511969875816',
        site: 'https://londonbarbearia.com.br',
        observacao: 'Perfil ativo',
        horarios: { seg: '09:00-18:00' },
        fontes: ['https://instagram.com/london.barbearia'],
      }),
      { urlVista: () => true },
    );
    const f = mesclarEmpresas(maps, claude);
    assert.equal(f.origem, 'ia+maps');
    assert.equal(f.id, maps.id, 'o id é o da ficha do Maps');
    assert.deepEqual(f.telefone, maps.telefone);
    assert.equal(f.nota, 4.8);
    assert.equal(f.avaliacoes, 132);
    assert.equal(f.horarios.seg, 'fechado', 'o horário estruturado do Maps ganha do lido na web');
    assert.equal(f.instagram.usuario, 'london.barbearia');
    assert.equal(f.instagram.seguidores, 3200);
    assert.equal(f.whatsapp.nivel, 'confirmado', 'o WhatsApp divulgado vale mais que o "provável" do celular');
    assert.equal(f.site.tipo, 'proprio');
    assert.equal(f.verificacao, 'pendente', 'o site próprio ainda vai ser aberto');
    assert.equal(f.observacao, 'Perfil ativo');
    assert.equal(f.google.status, 'on');
    assert.equal(f.evidencias.length, 2);
    assert.equal(maps.origem, 'maps', 'as fichas de origem não são alteradas');
  });

  test('quando o Maps não tem o dado, completa com o do Claude (telefone, horário, nota)', () => {
    const maps = montarEmpresaMaps(lugar('Sem Dados Barbearia', { phone: null, phoneUnformatted: null, totalScore: null, reviewsCount: null, openingHours: null }));
    const claude = montarEmpresaIa(iaItem('Sem Dados Barbearia', { telefone: '(11) 95555-1111', horarios: { seg: '09:00-18:00' }, google_perfil: true, google_url: 'https://www.google.com/maps/place/x', nota: 4.1, avaliacoes: 22 }), { urlVista: () => true });
    const f = mesclarEmpresas(maps, claude);
    assert.equal(f.telefone.digitos, '5511955551111');
    assert.equal(f.horarios.seg, '09:00-18:00');
    assert.equal(f.nota, 4.1);
    assert.equal(f.avaliacoes, 22);
  });
});

describe('Maps · cliente do Apify (fetch falso)', () => {
  const resposta = (corpo, init = {}) => new Response(typeof corpo === 'string' ? corpo : JSON.stringify(corpo), { status: 201, headers: { 'content-type': 'application/json' }, ...init });

  test('o token vai SÓ no cabeçalho Authorization para api.apify.com; o pedido leva segmento, região e o limite; o gasto tem teto', async () => {
    const chamadas = [];
    const cli = criarClienteMaps({ token: TOKEN, fetchFn: async (url, init) => (chamadas.push({ url: String(url), init }), resposta([lugar('A')])) });
    const lugares = await cli.buscar({ segmento: 'barbearia', local: 'Tatuapé, São Paulo', limite: 20 });
    assert.equal(lugares.length, 1);
    const { url, init } = chamadas[0];
    const u = new URL(url);
    assert.equal(u.origin, 'https://api.apify.com');
    assert.equal(u.pathname, '/v2/acts/compass~crawler-google-places/run-sync-get-dataset-items');
    assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
    assert.ok(!url.includes(TOKEN) && !init.body.includes(TOKEN), 'o token não aparece na URL nem no corpo');
    assert.ok(Number(u.searchParams.get('maxTotalChargeUsd')) >= 0.5, 'tem teto de gasto por busca');
    const corpo = JSON.parse(init.body);
    assert.deepEqual(corpo.searchStringsArray, ['barbearia']);
    assert.equal(corpo.locationQuery, 'Tatuapé, São Paulo, Brasil');
    assert.equal(corpo.maxCrawledPlacesPerSearch, 20);
    assert.equal(corpo.countryCode, 'br');
    assert.equal(corpo.skipClosedPlaces, true);
    assert.equal(corpo.scrapeContacts, false, 'não paga o extra de contatos: o site da empresa é aberto por nós');
    assert.equal(init.redirect, 'error', 'o token não segue redirecionamento');
  });

  test('o endereço do ator é validado (vai na URL) e o token é obrigatório', () => {
    assert.throws(() => criarClienteMaps({ token: '' }), /token/i);
    assert.throws(() => criarClienteMaps({ token: TOKEN, ator: '../../etc/passwd' }), /ator/i);
    assert.throws(() => criarClienteMaps({ token: TOKEN, ator: 'a~b?x=1' }), /ator/i);
    assert.equal(ATOR_VALIDO.test('compass~crawler-google-places'), true);
    assert.equal(ATOR_VALIDO.test('compass/crawler-google-places'), true);
  });

  test('cada erro do Apify vira um tipo e uma mensagem nossa, sem o texto dele e sem o token', async () => {
    const casos = [[401, 'autenticacao', 'MAPS_RECUSOU_CHAVE'], [402, 'credito', 'MAPS_SEM_CREDITO'], [403, 'credito', 'MAPS_SEM_CREDITO'], [408, 'tempo', 'MAPS_DEMOROU'], [429, 'limite', 'MAPS_LIMITE'], [500, 'servidor', 'MAPS_INDISPONIVEL'], [503, 'servidor', 'MAPS_INDISPONIVEL'], [400, 'pedido', 'MAPS_INDISPONIVEL']];
    for (const [status, tipo, codigo] of casos) {
      const cli = criarClienteMaps({ token: TOKEN, fetchFn: async () => resposta({ error: { message: `segredo ${TOKEN} do provedor` } }, { status }) });
      const erro = await cli.buscar({ segmento: 'x', local: 'y', limite: 5 }).catch((e) => e);
      assert.ok(erro instanceof ErroMaps, `status ${status}`);
      assert.equal(erro.tipo, tipo, `status ${status}`);
      assert.ok(!erro.message.includes(TOKEN) && !erro.message.includes('provedor'), 'a mensagem do Apify não é repetida');
      const http = traduzirErroMaps(erro);
      assert.equal(http.codigo, codigo);
      assert.ok(!http.message.includes(TOKEN));
    }
  });

  test('falha de rede, demora, resposta que não é JSON, que não é lista ou grande demais viram erro tratado', async () => {
    const rede = await criarClienteMaps({ token: TOKEN, fetchFn: async () => { throw new TypeError(`fetch failed ${TOKEN}`); } }).buscar({ segmento: 'x', local: 'y', limite: 5 }).catch((e) => e);
    assert.equal(rede.tipo, 'rede');
    assert.ok(!rede.message.includes(TOKEN));
    const demora = await criarClienteMaps({ token: TOKEN, fetchFn: async () => { throw Object.assign(new Error('x'), { name: 'TimeoutError' }); } }).buscar({ segmento: 'x', local: 'y', limite: 5 }).catch((e) => e);
    assert.equal(demora.tipo, 'tempo');
    const naoJson = await criarClienteMaps({ token: TOKEN, fetchFn: async () => resposta('<html>') }).buscar({ segmento: 'x', local: 'y', limite: 5 }).catch((e) => e);
    assert.equal(naoJson.tipo, 'resposta');
    const objeto = await criarClienteMaps({ token: TOKEN, fetchFn: async () => resposta({ itens: [] }) }).buscar({ segmento: 'x', local: 'y', limite: 5 }).catch((e) => e);
    assert.equal(objeto.tipo, 'resposta');
    const enorme = await criarClienteMaps({ token: TOKEN, fetchFn: async () => resposta(`[${'"a",'.repeat(4_000_000)}"a"]`) }).buscar({ segmento: 'x', local: 'y', limite: 5 }).catch((e) => e);
    assert.equal(enorme.tipo, 'resposta', 'resposta de mais de 12 MB é recusada');
    assert.equal(traduzirErroMaps(demora).status, 504);
    const comum = new Error('bug');
    assert.equal(traduzirErroMaps(comum), comum, 'erro que não é do Apify passa direto');
  });

  test('só lugares (objetos) passam, e nunca mais do que o dobro do pedido', async () => {
    const lista = [lugar('A'), null, 'texto', 7, [1], ...Array.from({ length: 40 }, (_, i) => lugar(`L${i}`))];
    const r = await criarClienteMaps({ token: TOKEN, fetchFn: async () => resposta(lista) }).buscar({ segmento: 'x', local: 'y', limite: 10 });
    assert.equal(r.length, 20);
    assert.ok(r.every((x) => x && typeof x === 'object' && !Array.isArray(x)));
  });
});

describe('Maps · configuração', () => {
  const base = { NODE_ENV: 'test', ADMIN_EMAIL: 'admin@exemplo.com', SESSION_SECRET: 'segredo-de-teste-com-mais-de-32-caracteres!!' };
  test('padrões, limites e validação do que vai para a URL', () => {
    const c = carregarConfig(base).sdr;
    assert.equal(c.apifyToken, '');
    assert.equal(c.mapsAtor, 'compass~crawler-google-places');
    assert.equal(c.mapsBuscasPorDia, 500);
    assert.equal(c.mapsPorBusca, 20);
    const c2 = carregarConfig({ ...base, APIFY_API_TOKEN: TOKEN, SDR_MAPS_BUSCAS_POR_DIA: '5', SDR_MAPS_POR_BUSCA: '40' }).sdr;
    assert.equal(c2.apifyToken, TOKEN);
    assert.equal(c2.mapsBuscasPorDia, 5);
    assert.equal(c2.mapsPorBusca, 40);
    assert.throws(() => carregarConfig({ ...base, SDR_MAPS_ATOR: '../x?y=1' }), /SDR_MAPS_ATOR/);
    assert.throws(() => carregarConfig({ ...base, SDR_MAPS_POR_BUSCA: '2' }), /SDR_MAPS_POR_BUSCA/);
    assert.throws(() => carregarConfig({ ...base, SDR_MAPS_POR_BUSCA: '500' }), /SDR_MAPS_POR_BUSCA/);
    assert.throws(() => carregarConfig({ ...base, SDR_MAPS_BUSCAS_POR_DIA: '0' }), /SDR_MAPS_BUSCAS_POR_DIA/);
  });
});

/* ───────── ponta a ponta: HTTP real, sessão real, Claude e Apify falsos ───────── */

const iaItem = (nome, extra = {}) => ({ nome, categoria: 'Barbearia', endereco: `Rua ${nome}, Tatuapé`, telefone: null, site: null, instagram: null, whatsapp: null, fontes: [`https://fonte.com/${encodeURIComponent(nome)}`], observacao: 'Visto na web', ...extra });
const respostaIa = (itens) => ({ itens, urls: new Set(itens.flatMap((i) => i.fontes).map(chaveUrl)), uso: { entrada: 100, saida: 50, pesquisas: 2 } });
const busca = (extra = {}) => ({ segmento: 'Barbearia', local: 'Tatuapé, São Paulo - SP', verificarSites: false, ...extra });

describe('SDR · fontes (Claude, Google Maps ou as duas)', () => {
  let s;
  let c;
  const ia = { pedidos: [], resposta: () => respostaIa([]) };
  const mapsFalso = { pedidos: [], resposta: () => [] };
  before(async () => {
    ia.buscar = async (p) => {
      ia.pedidos.push(structuredClone(p));
      const r = ia.resposta();
      if (r instanceof Error) throw r;
      return r;
    };
    mapsFalso.buscar = async (p) => {
      mapsFalso.pedidos.push({ ...p });
      const r = mapsFalso.resposta();
      if (r instanceof Error) throw r;
      return r;
    };
    s = await subir({
      configExtra: { ANTHROPIC_API_KEY: CHAVE_IA, SDR_IA_BUSCAS_POR_DIA: '40', SDR_MAPS_BUSCAS_POR_DIA: '60', SDR_MAPS_POR_BUSCA: '10' },
      sdrDeps: { clienteIa: ia, clienteMaps: mapsFalso, baixarHtml: async () => ({ status: 200, html: '' }) },
    });
    c = await entrarComo(s);
  });
  after(() => s.fechar());
  const reiniciar = () => {
    ia.pedidos.length = 0;
    mapsFalso.pedidos.length = 0;
    ia.resposta = () => respostaIa([]);
    mapsFalso.resposta = () => [];
  };

  test('estado mostra as duas fontes, com o uso de cada uma', async () => {
    const e = (await c.get('/api/admin/sdr/estado')).json;
    assert.equal(e.ia.configurado, true);
    assert.deepEqual(e.maps, { configurado: true, uso: { hoje: 0, limite: 60 }, porBusca: 10 });
  });

  test('só o Google Maps: o Claude não é chamado; telefone, nota e horário vêm do Maps; fechada e anúncio ficam de fora', async () => {
    reiniciar();
    mapsFalso.resposta = () => [lugar('London Barbearia'), lugar('Fechada Barbearia', { permanentlyClosed: true }), lugar('Anuncio Barbearia', { isAdvertisement: true }), lugar('Sem Zap Barbearia', { phone: '(11) 3333-4444', phoneUnformatted: '+551133334444' })];
    const r = await c.post('/api/admin/sdr/buscar', busca({ fontes: ['maps'] }));
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(ia.pedidos.length, 0, 'o Claude não foi chamado (nem cobrado)');
    assert.equal(mapsFalso.pedidos.length, 1);
    assert.deepEqual(mapsFalso.pedidos[0], { segmento: 'Barbearia', local: 'Tatuapé, São Paulo - SP', limite: 10 });
    assert.deepEqual(r.json.fontes, ['maps']);
    assert.equal(r.json.fonte, 'maps');
    assert.deepEqual(r.json.empresas.map((e) => e.nome), ['London Barbearia', 'Sem Zap Barbearia']);
    const [london] = r.json.empresas;
    assert.equal(london.origem, 'maps');
    assert.equal(london.nota, 4.8);
    assert.equal(london.avaliacoes, 132);
    assert.equal(london.whatsapp.nivel, 'provavel');
    assert.equal(london.registro.status, 'sem-registro');
    assert.deepEqual({ fechadas: r.json.diagnostico.maps.fechadas, anuncios: r.json.diagnostico.maps.anuncios, encontradas: r.json.diagnostico.maps.encontradas }, { fechadas: 1, anuncios: 1, encontradas: 4 });
    assert.deepEqual(r.json.falhas, []);
    assert.equal(r.json.usoMaps.hoje, 1);
    assert.equal(r.json.uso.hoje, (await c.get('/api/admin/sdr/estado')).json.ia.uso.hoje, 'o uso do Claude não mexeu');
  });

  test('sem "fontes" (ou com o antigo "fonte":"ia") vale só o Claude: nada muda para quem já usava', async () => {
    reiniciar();
    ia.resposta = () => respostaIa([iaItem('Só Claude Barbearia', { whatsapp: 'https://wa.me/5511933332222' })]);
    const a = await c.post('/api/admin/sdr/buscar', busca());
    assert.equal(a.status, 200, JSON.stringify(a.json));
    assert.deepEqual(a.json.fontes, ['ia']);
    assert.equal(mapsFalso.pedidos.length, 0, 'o Maps não foi chamado');
    assert.equal(a.json.diagnostico.maps, undefined);
    const b = await c.post('/api/admin/sdr/buscar', busca({ fonte: 'ia' }));
    assert.equal(b.status, 200);
    assert.deepEqual(b.json.fontes, ['ia']);
  });

  test('as duas juntas: a mesma empresa vira UMA ficha com o melhor de cada fonte; as exclusivas continuam; as achadas pelas duas vêm primeiro', async () => {
    reiniciar();
    mapsFalso.resposta = () => [lugar('Só Maps Barbearia', { phone: '(11) 3333-1111', phoneUnformatted: '+551133331111' }), lugar('London Barbearia')];
    ia.resposta = () =>
      respostaIa([
        iaItem('Só Claude Barbearia', { instagram: '@so.claude', whatsapp: 'https://wa.me/5511933332222' }),
        iaItem('London Barbearia', { telefone: '(11) 96987-5816', instagram: '@london.barbearia', seguidores: 3200, whatsapp: 'https://wa.me/5511969875816' }),
      ]);
    const r = await c.post('/api/admin/sdr/buscar', busca({ fontes: ['ia', 'maps'] }));
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.fontes, ['ia', 'maps']);
    assert.equal(r.json.fonte, 'ia+maps');
    assert.deepEqual(r.json.empresas.map((e) => e.nome), ['London Barbearia', 'Só Claude Barbearia', 'Só Maps Barbearia']);
    const london = r.json.empresas[0];
    assert.equal(london.origem, 'ia+maps');
    assert.equal(london.nota, 4.8, 'nota do Maps');
    assert.equal(london.avaliacoes, 132);
    assert.equal(london.instagram.usuario, 'london.barbearia', 'Instagram do Claude');
    assert.equal(london.instagram.seguidores, 3200);
    assert.equal(london.whatsapp.nivel, 'confirmado');
    assert.equal(london.horarios.ter, '10:00-20:00', 'horário do Maps');
    assert.equal(r.json.empresas.filter((e) => /London/.test(e.nome)).length, 1, 'sem repetição');
    assert.equal(r.json.diagnostico.mescladas, 1);
    assert.equal(r.json.diagnostico.maps.encontradas, 2);
    assert.equal(ia.pedidos.length, 1);
    assert.equal(mapsFalso.pedidos.length, 1);
  });

  test('o filtro do CRM vale para as duas fontes: quem já é cliente não aparece (nem gasta abertura de site)', async () => {
    reiniciar();
    await c.post('/api/admin/crm/leads', { nome: 'Cliente Antigo', whatsapp: '5511988887777' });
    mapsFalso.resposta = () => [lugar('Cliente Antigo Barbearia', { phone: '(11) 98888-7777', phoneUnformatted: '+5511988887777' }), lugar('Nova Barbearia', { phone: '(11) 97777-1234', phoneUnformatted: '+5511977771234' })];
    const r = await c.post('/api/admin/sdr/buscar', busca({ fontes: ['maps'] }));
    assert.deepEqual(r.json.empresas.map((e) => e.nome), ['Nova Barbearia']);
    assert.deepEqual(r.json.ocultas, ['Cliente Antigo Barbearia']);
    assert.equal(r.json.diagnostico.jaNoCrm, 1);
  });

  test('"Carregar mais": o Maps pede (lugares por busca × rodada) e some quem já estava na lista (excluir)', async () => {
    reiniciar();
    mapsFalso.resposta = () => Array.from({ length: 20 }, (_, i) => lugar(`Barbearia ${i}`, { phone: `(11) 9${String(7000 + i).padStart(4, '0')}-0000`, phoneUnformatted: `+55119${String(7000 + i).padStart(4, '0')}0000` }));
    const r = await c.post('/api/admin/sdr/buscar', busca({ fontes: ['maps'], rodada: 2, excluir: ['Barbearia 0', 'barbearia 1'] }));
    assert.equal(mapsFalso.pedidos[0].limite, 20, '10 por busca × rodada 2');
    assert.equal(r.json.empresas.length, 18);
    assert.equal(r.json.diagnostico.maps.repetidas, 2);
    assert.equal(r.json.podeContinuar, true, 'veio o que pediu: pode haver mais');
    mapsFalso.resposta = () => [lugar('Única')];
    const fim = await c.post('/api/admin/sdr/buscar', busca({ fontes: ['maps'], rodada: 3 }));
    assert.equal(fim.json.podeContinuar, false, 'veio bem menos que o pedido: acabou');
    assert.equal(mapsFalso.pedidos[1].limite, 30);
  });

  test('se UMA fonte falha, a outra segue e a falha vem em "falhas" (sem texto do provedor); se as duas falham, vale o erro da primeira', async () => {
    reiniciar();
    mapsFalso.resposta = () => new ErroMaps(402, 'credito', `sem saldo ${TOKEN}`);
    ia.resposta = () => respostaIa([iaItem('Claude Salvou', { whatsapp: 'https://wa.me/5511933332222' })]);
    const r = await c.post('/api/admin/sdr/buscar', busca({ fontes: ['ia', 'maps'] }));
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.empresas.map((e) => e.nome), ['Claude Salvou']);
    assert.deepEqual(r.json.fontes, ['ia']);
    assert.equal(r.json.falhas.length, 1);
    assert.equal(r.json.falhas[0].fonte, 'maps');
    assert.equal(r.json.falhas[0].codigo, 'MAPS_SEM_CREDITO');
    assert.ok(!JSON.stringify(r.json).includes(TOKEN));

    reiniciar();
    ia.resposta = () => new ErroIa(0, 'rede', 'caiu');
    mapsFalso.resposta = () => [lugar('Maps Salvou')];
    const r2 = await c.post('/api/admin/sdr/buscar', busca({ fontes: ['ia', 'maps'] }));
    assert.equal(r2.status, 200);
    assert.deepEqual(r2.json.empresas.map((e) => e.nome), ['Maps Salvou']);
    assert.equal(r2.json.falhas[0].fonte, 'ia');

    reiniciar();
    ia.resposta = () => new ErroIa(0, 'rede', 'caiu');
    mapsFalso.resposta = () => new ErroMaps(0, 'rede', 'caiu');
    const r3 = await c.post('/api/admin/sdr/buscar', busca({ fontes: ['ia', 'maps'] }));
    assert.equal(r3.status, 502);
    assert.equal(r3.json.codigo, 'IA_INDISPONIVEL');
  });

  test('só o Maps e ele falha: erro com código próprio; falha antes de cobrar devolve a cota, falha depois consome', async () => {
    reiniciar();
    const antes = (await c.get('/api/admin/sdr/estado')).json.maps.uso.hoje;
    mapsFalso.resposta = () => new ErroMaps(500, 'servidor', 'x');
    const a = await c.post('/api/admin/sdr/buscar', busca({ fontes: ['maps'] }));
    assert.equal(a.status, 502);
    assert.equal(a.json.codigo, 'MAPS_INDISPONIVEL');
    assert.equal((await c.get('/api/admin/sdr/estado')).json.maps.uso.hoje, antes, 'nada foi cobrado: a cota voltou');
    mapsFalso.resposta = () => new ErroMaps(0, 'tempo', 'x');
    const b = await c.post('/api/admin/sdr/buscar', busca({ fontes: ['maps'] }));
    assert.equal(b.status, 504);
    assert.equal((await c.get('/api/admin/sdr/estado')).json.maps.uso.hoje, antes + 1, 'o Apify pode ter rodado: conta');
  });

  test('validação: fontes vazia, repetida, desconhecida ou campo extra → 422 e ninguém é chamado', async () => {
    reiniciar();
    for (const corpo of [{ fontes: [] }, { fontes: ['ia', 'ia'] }, { fontes: ['google'] }, { fontes: 'maps' }, { fontes: ['ia', 'maps', 'maps'] }, { fonte: 'maps' }, { fontes: ['maps'], token: 'x' }]) {
      const r = await c.post('/api/admin/sdr/buscar', busca(corpo));
      assert.equal(r.status, 422, JSON.stringify(corpo));
    }
    assert.equal(ia.pedidos.length + mapsFalso.pedidos.length, 0);
  });

  test('o que o Apify escreve não vira link perigoso (javascript:) nem passa dos limites', async () => {
    reiniciar();
    mapsFalso.resposta = () => [lugar('<img src=x onerror=alert(1)> Barbearia', { website: 'javascript:alert(1)', address: '<script>x</script> Rua', url: 'javascript:alert(2)', categoryName: '<b>Cat</b>' })];
    const r = await c.post('/api/admin/sdr/buscar', busca({ fontes: ['maps'] }));
    const e = r.json.empresas[0];
    assert.equal(e.site.tipo, 'nenhum');
    assert.equal(e.google.url, null);
    assert.ok(e.nome.length <= 120 && e.endereco.length <= 200 && e.categoria.length <= 60, 'tamanhos limitados (o texto entra na tela por textContent, nunca como HTML)');
    assert.deepEqual(e.evidencias, []);
  });
});

describe('SDR · teto diário do Google Maps', () => {
  let s;
  let c;
  const ia = { chamadas: 0, buscar: async () => (ia.chamadas++, respostaIa([iaItem('Claude Livre', { whatsapp: 'https://wa.me/5511933332222' })])) };
  const mapsFalso = { chamadas: 0, buscar: async () => (mapsFalso.chamadas++, [lugar('Qualquer')]) };
  before(async () => {
    s = await subir({ configExtra: { ANTHROPIC_API_KEY: CHAVE_IA, SDR_MAPS_BUSCAS_POR_DIA: '2' }, sdrDeps: { clienteIa: ia, clienteMaps: mapsFalso, baixarHtml: async () => ({ status: 200, html: '' }) } });
    c = await entrarComo(s);
  });
  after(() => s.fechar());

  test('ao chegar no limite devolve 429 e não chama o Apify; o Claude segue livre; com as duas, o Maps no limite vira falha e o Claude entrega', async () => {
    assert.equal((await c.post('/api/admin/sdr/buscar', busca({ fontes: ['maps'] }))).status, 200);
    assert.equal((await c.post('/api/admin/sdr/buscar', busca({ fontes: ['maps'] }))).status, 200);
    const r = await c.post('/api/admin/sdr/buscar', busca({ fontes: ['maps'] }));
    assert.equal(r.status, 429);
    assert.equal(r.json.codigo, 'MAPS_LIMITE_DIARIO');
    assert.equal(mapsFalso.chamadas, 2, 'no limite, o Apify não é chamado');
    assert.equal((await c.post('/api/admin/sdr/buscar', busca({ fontes: ['ia'] }))).status, 200);
    const ambas = await c.post('/api/admin/sdr/buscar', busca({ fontes: ['ia', 'maps'] }));
    assert.equal(ambas.status, 200);
    assert.equal(ambas.json.falhas[0].codigo, 'MAPS_LIMITE_DIARIO');
    assert.deepEqual(ambas.json.fontes, ['ia']);
    assert.equal(mapsFalso.chamadas, 2);
  });
});

describe('SDR · Google Maps sem token', () => {
  let s;
  let c;
  before(async () => {
    s = await subir({ configExtra: { ANTHROPIC_API_KEY: CHAVE_IA } });
    c = await entrarComo(s);
  });
  after(() => s.fechar());

  test('estado diz "não configurado" e pedir o Maps devolve 503 com código próprio (o Claude continua funcionando)', async () => {
    const e = (await c.get('/api/admin/sdr/estado')).json;
    assert.equal(e.maps.configurado, false);
    assert.equal(e.ia.configurado, true);
    const r = await c.post('/api/admin/sdr/buscar', busca({ fontes: ['maps'] }));
    assert.equal(r.status, 503);
    assert.equal(r.json.codigo, 'MAPS_NAO_CONFIGURADO');
  });
});
