// SDR: regras puras (classificação de site/telefone, extração de contatos, filtros).
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { AVALIACOES_MAX, FILTROS_SDR, faixaAvaliacoesPadrao, ficaramDeFora, formatarCnpj, normalizarCnpj, descreverFaixa, faixaPadrao, filtrosPadrao, formatarSeguidores, lerAvaliacoes, lerSeguidores, passaFiltros } from '../shared/sdr.js';
import { analisarSite, analisarTelefone, aplicarContatosDoSite, cnpjDoHtml, contatosDoHtml, emailDoHtml, montarEmpresaIa, nomesCompativeis, numeroWhatsapp, telefoneDoHtml } from '../server/services/sdr-analise.js';

describe('analisarSite (campo "site" do Google)', () => {
  test('site próprio, com e sem www', () => {
    assert.deepEqual(analisarSite('https://www.studiolucia.com.br/'), { tipo: 'proprio', url: 'https://www.studiolucia.com.br/' });
    assert.equal(analisarSite('http://lucia.com').tipo, 'proprio');
  });
  test('Instagram no lugar do site: não é site, e já entrega o usuário', () => {
    const r = analisarSite('https://www.instagram.com/studio.lucia/?hl=pt');
    assert.equal(r.tipo, 'rede-social');
    assert.equal(r.url, null);
    assert.equal(r.instagram, 'studio.lucia');
    assert.equal(analisarSite('https://instagram.com/p/ABC123/').instagram, null, 'post não é perfil');
    assert.equal(analisarSite('https://instagram.com/').instagram, null);
  });
  test('Facebook, Linktree e afins não contam como site próprio', () => {
    for (const u of ['https://facebook.com/lucia', 'https://m.facebook.com/lucia', 'https://linktr.ee/lucia', 'https://beacons.ai/x', 'https://www.ifood.com.br/delivery/x', 'https://g.page/x']) {
      assert.notEqual(analisarSite(u).tipo, 'proprio', u);
      assert.equal(analisarSite(u).url, null, u);
    }
  });
  test('wa.me no lugar do site entrega o WhatsApp', () => {
    assert.equal(analisarSite('https://wa.me/5511988887777?text=oi').whatsapp, '5511988887777');
    assert.equal(analisarSite('https://api.whatsapp.com/send?phone=11988887777').tipo, 'agregador');
  });
  test('lixo, esquema perigoso e credenciais na URL → nenhum', () => {
    for (const u of [undefined, '', 'não é url', 'javascript:alert(1)', 'ftp://x.com', 'https://user:senha@site.com', 'data:text/html,<b>']) assert.equal(analisarSite(u).tipo, 'nenhum', String(u));
  });
  test('domínio parecido não é confundido (instagram.com.golpe.com é site próprio)', () => {
    assert.equal(analisarSite('https://instagram.com.golpe.com/x').tipo, 'proprio');
    assert.equal(analisarSite('https://naoinstagram.com/x').tipo, 'proprio');
  });
});

describe('telefone e WhatsApp', () => {
  test('celular brasileiro (11 dígitos com 9) é "celular"; fixo não', () => {
    assert.equal(analisarTelefone({ internationalPhoneNumber: '+55 11 98888-7777', nationalPhoneNumber: '(11) 98888-7777' }).celular, true);
    assert.equal(analisarTelefone({ internationalPhoneNumber: '+55 11 3333-4444', nationalPhoneNumber: '(11) 3333-4444' }).celular, false);
    assert.equal(analisarTelefone({ internationalPhoneNumber: '+1 415 555 0100' }).celular, false);
    assert.equal(analisarTelefone({}), null);
  });
  test('numeroWhatsapp normaliza e recusa lixo', () => {
    assert.equal(numeroWhatsapp('(11) 98888-7777'), '5511988887777');
    assert.equal(numeroWhatsapp('5511988887777'), '5511988887777');
    for (const x of ['123', 'abc', '', null, '1'.repeat(20)]) assert.equal(numeroWhatsapp(x), null, String(x));
  });
});

describe('telefoneDoHtml', () => {
  test('link tel:, número rotulado e número formatado; só entra o que dá para ligar', () => {
    assert.equal(telefoneDoHtml('<a href="tel:+55 (11) 3333-4444">ligue</a>'), '551133334444');
    assert.equal(telefoneDoHtml('<a href="tel:%2B5511999998888">x</a>'), '5511999998888');
    assert.equal(telefoneDoHtml('<footer><p>WhatsApp: (21) 98888-7777</p></footer>'), '5521988887777');
    assert.equal(telefoneDoHtml('<p>Fale conosco (31) 3222-1100</p>'), '553132221100');
  });
  test('lixo não vira telefone (DDD inexistente, 0800, CEP, número curto, tel: malformado)', () => {
    for (const h of ['<p>(00) 1234-5678</p>', '<a href="tel:0800 123 4567">x</a>', '<p>CEP 01310-100 e CNPJ 12.345.678/0001-95</p>', '<a href="tel:12345">x</a>', '<a href="tel:%E0%A4%A">x</a>', '', undefined]) {
      assert.equal(telefoneDoHtml(h), null, String(h));
    }
  });
  test('o telefone do site só completa: não troca o que a IA já achou, e celular vira WhatsApp provável', () => {
    const base = () => ({ telefone: null, whatsapp: { tem: false, nivel: 'nenhum' }, instagram: { tem: false } });
    const a = base();
    aplicarContatosDoSite(a, { telefone: '5511999998888' });
    assert.deepEqual(a.telefone, { texto: '(11) 99999-8888', digitos: '5511999998888', celular: true });
    assert.deepEqual(a.whatsapp, { tem: true, nivel: 'provavel', link: 'https://wa.me/5511999998888', fonte: 'telefone' });
    const b = { ...base(), telefone: { texto: '(11) 3000-0000', digitos: '551130000000', celular: false } };
    aplicarContatosDoSite(b, { telefone: '5511999998888' });
    assert.equal(b.telefone.texto, '(11) 3000-0000');
    const c = base();
    aplicarContatosDoSite(c, { telefone: '551133334444' });
    assert.equal(c.telefone.celular, false);
    assert.equal(c.whatsapp.nivel, 'nenhum', 'fixo não vira WhatsApp');
  });
});

describe('contatosDoHtml', () => {
  test('acha Instagram e WhatsApp em links, ignora posts e páginas genéricas', () => {
    const html = `<a href="https://www.instagram.com/p/XYZ/">post</a><a href="https://instagram.com/studio.lucia">ig</a>
      <a href="https://wa.me/5511988887777?text=Ol%C3%A1">wa</a>`;
    assert.deepEqual(contatosDoHtml(html), { instagram: 'studio.lucia', whatsapp: '5511988887777', cnpj: null, telefone: null, email: null });
  });
  test('formatos de WhatsApp: api.whatsapp.com, web.whatsapp.com, esquema whatsapp://', () => {
    assert.equal(contatosDoHtml('<a href="https://api.whatsapp.com/send?phone=5511988887777&text=oi">').whatsapp, '5511988887777');
    assert.equal(contatosDoHtml('<a href="https://api.whatsapp.com/send/?text=oi&amp;phone=5511988887777">').whatsapp, '5511988887777');
    assert.equal(contatosDoHtml('<a href="whatsapp://send?phone=+5511988887777">').whatsapp, '5511988887777');
  });
  test('grupo de WhatsApp e página sem nada → nulos', () => {
    assert.deepEqual(contatosDoHtml('<a href="https://chat.whatsapp.com/ABCDEFGH">grupo</a><p>sem contato</p>'), { instagram: null, whatsapp: null, cnpj: null, telefone: null, email: null });
    assert.deepEqual(contatosDoHtml(undefined), { instagram: null, whatsapp: null, cnpj: null, telefone: null, email: null });
  });
  test('nome de usuário malicioso não passa (só o formato do Instagram)', () => {
    assert.equal(contatosDoHtml('<a href="https://instagram.com/%3Cscript%3E">').instagram, null);
    assert.equal(contatosDoHtml('href="https://instagram.com/a"onmouseover="x"').instagram, 'a');
  });
});

describe('aplicarContatosDoSite', () => {
  const empresa = () => montarEmpresaIa({ nome: 'Studio Lúcia', categoria: 'Salão', endereco: 'Rua A, 1 - Pinheiros', telefone: '(11) 98888-7777', site: 'https://studiolucia.com.br', instagram: null, whatsapp: null, fontes: ['https://fonte.com/a'] });

  test('empresa com site próprio e celular: verificação pendente, Instagram ainda não achado', () => {
    const e = empresa();
    assert.equal(e.site.tipo, 'proprio');
    assert.equal(e.verificacao, 'pendente');
    assert.equal(e.instagram.tem, false);
  });
  test('depois de olhar o site: Instagram e WhatsApp confirmados, verificação completa', () => {
    const e = empresa();
    aplicarContatosDoSite(e, { instagram: 'studiolucia', whatsapp: '5511977776666' });
    assert.deepEqual(e.instagram, { tem: true, usuario: 'studiolucia', url: 'https://www.instagram.com/studiolucia/', fonte: 'site', seguidores: null });
    assert.deepEqual(e.whatsapp, { tem: true, nivel: 'confirmado', link: 'https://wa.me/5511977776666', fonte: 'site' });
    assert.equal(e.verificacao, 'completa');
  });
  test('higieniza: texto com controle é limpo e tamanhos são limitados', () => {
    const e = montarEmpresaIa({ nome: 'Loja‮\u0000 X' + 'a'.repeat(300), fontes: ['https://fonte.com/a'] });
    assert.ok(!/[‮\u0000]/.test(e.nome));
    assert.ok(e.nome.length <= 120);
    assert.equal(e.nota, null);
    assert.equal(e.avaliacoes, null);
  });
});

describe('filtros compartilhados (front e servidor)', () => {
  const base = { instagram: { tem: true }, site: { tipo: 'nenhum' }, whatsapp: { tem: true } };
  test('"qualquer" não filtra; valor desconhecido também não', () => {
    assert.ok(passaFiltros(base, filtrosPadrao()));
    assert.ok(passaFiltros(base, { instagram: 'banana' }));
    assert.ok(passaFiltros(base, undefined));
  });
  test('o caso clássico: COM Instagram e SEM site', () => {
    const f = { ...filtrosPadrao(), instagram: 'com', site: 'sem' };
    assert.ok(passaFiltros(base, f));
    assert.ok(!passaFiltros({ ...base, site: { tipo: 'proprio' } }, f));
    assert.ok(!passaFiltros({ ...base, instagram: { tem: false } }, f));
    assert.ok(passaFiltros({ ...base, site: { tipo: 'rede-social' } }, f), 'só Instagram no campo do site conta como SEM site');
  });
  test('as 3×3 combinações batem com a tabela-verdade', () => {
    for (const ig of [true, false]) for (const st of ['proprio', 'nenhum']) for (const wa of [true, false]) {
      const e = { instagram: { tem: ig }, site: { tipo: st }, whatsapp: { tem: wa } };
      const tem = { instagram: ig, site: st === 'proprio', whatsapp: wa };
      for (const f1 of ['qualquer', 'com', 'sem']) for (const f2 of ['qualquer', 'com', 'sem']) for (const f3 of ['qualquer', 'com', 'sem']) {
        const filtros = { instagram: f1, site: f2, whatsapp: f3 };
        const esperado = FILTROS_SDR.every(({ chave }) => filtros[chave] === 'qualquer' || (filtros[chave] === 'com') === tem[chave]);
        assert.equal(passaFiltros(e, filtros), esperado, JSON.stringify({ tem, filtros }));
      }
    }
  });
});

describe('seguidores: leitura, formatação e faixa', () => {
  test('lerSeguidores aceita o jeito brasileiro de digitar', () => {
    const casos = { '500': 500, '10k': 10_000, '10K': 10_000, '1,5k': 1500, '1.5k': 1500, '10 mil': 10_000, '2,5 mil': 2500, '2m': 2_000_000, '1,2 mi': 1_200_000, '1.500': 1500, '10.000': 10_000, '1.234.567': 1_234_567, '0': 0, ' 5k ': 5000 };
    for (const [texto, esperado] of Object.entries(casos)) assert.equal(lerSeguidores(texto), esperado, texto);
  });
  test('vazio = sem limite (null); lixo = undefined (a tela avisa); absurdo é recusado', () => {
    assert.equal(lerSeguidores(''), null);
    assert.equal(lerSeguidores('   '), null);
    assert.equal(lerSeguidores(null), null);
    for (const ruim of ['abc', '10x', '-5', '1..2', '1.2.3k', '5k a 10k', '9999999999999']) assert.equal(lerSeguidores(ruim), undefined, ruim);
  });
  test('formatarSeguidores e descreverFaixa', () => {
    assert.deepEqual([850, 1000, 1500, 12_500, 125_000, 1_200_000, 50_000].map(formatarSeguidores), ['850', '1k', '1,5k', '12,5k', '125k', '1,2M', '50k']);
    assert.equal(formatarSeguidores(null), '');
    assert.equal(descreverFaixa({ min: 10_000, max: 50_000 }), '10k a 50k');
    assert.equal(descreverFaixa({ min: 500, max: 5000 }), '500 a 5k');
    assert.equal(descreverFaixa({ min: 10_000, max: null }), 'a partir de 10k');
    assert.equal(descreverFaixa({ min: null, max: 5000 }), 'até 5k');
    assert.equal(descreverFaixa(faixaPadrao()), '');
  });
  const com = (n) => ({ instagram: { tem: true, seguidores: n }, site: { tipo: 'nenhum' }, whatsapp: { tem: false } });
  const filtros = (faixa) => ({ ...filtrosPadrao(), seguidores: { ...faixaPadrao(), ...faixa } });
  test('faixa vazia não filtra nada (nem quem não tem Instagram)', () => {
    assert.ok(passaFiltros({ instagram: { tem: false }, site: {}, whatsapp: {} }, filtrosPadrao()));
    assert.ok(passaFiltros(com(null), filtrosPadrao()));
  });
  test('limites são inclusivos; só mínimo e só máximo funcionam', () => {
    const f = filtros({ min: 10_000, max: 50_000 });
    assert.ok(passaFiltros(com(10_000), f) && passaFiltros(com(50_000), f) && passaFiltros(com(30_000), f));
    assert.ok(!passaFiltros(com(9999), f) && !passaFiltros(com(50_001), f));
    assert.ok(passaFiltros(com(1_000_000), filtros({ min: 10_000 })) && !passaFiltros(com(5), filtros({ min: 10_000 })));
    assert.ok(passaFiltros(com(0), filtros({ max: 500 })) && !passaFiltros(com(501), filtros({ max: 500 })));
  });
  test('quem não tem Instagram nunca passa numa faixa; Instagram sem número só com "incluir sem número"', () => {
    assert.ok(!passaFiltros({ instagram: { tem: false }, site: {}, whatsapp: {} }, filtros({ min: 1, semNumero: true })));
    assert.ok(!passaFiltros(com(null), filtros({ min: 1_000, semNumero: false })));
    assert.ok(passaFiltros(com(null), filtros({ min: 1_000, semNumero: true })));
  });
  test('por padrão quem tem Instagram sem número de seguidores AINDA aparece (a busca nem sempre acha o número)', () => {
    assert.equal(faixaPadrao().semNumero, true);
    assert.ok(passaFiltros(com(null), filtros({ min: 1_000, max: 10_000 })));
    assert.ok(!passaFiltros(com(500), filtros({ min: 1_000, max: 10_000 })), 'número conhecido fora da faixa continua fora');
  });
  test('combina com os outros filtros (Instagram COM + faixa + site SEM)', () => {
    const f = { ...filtros({ min: 1000, max: 9000 }), instagram: 'com', site: 'sem' };
    assert.ok(passaFiltros({ ...com(2000), site: { tipo: 'rede-social' } }, f));
    assert.ok(!passaFiltros({ ...com(2000), site: { tipo: 'proprio' } }, f));
    assert.ok(!passaFiltros({ ...com(20_000), site: { tipo: 'nenhum' } }, f));
  });
});

describe('CNPJ: validação, formatação e leitura no site', () => {
  test('normalizarCnpj confere os dígitos verificadores', () => {
    assert.equal(normalizarCnpj('11.222.333/0001-81'), '11222333000181');
    assert.equal(normalizarCnpj('11222333000181'), '11222333000181');
    assert.equal(normalizarCnpj('68.316.349/0001-70'), '68316349000170', 'o CNPJ da própria Caju é válido');
    for (const ruim of ['11.222.333/0001-82', '12345678000190', '00000000000000', '11111111111111', '1122233300018', 'abc', '', null, undefined]) assert.equal(normalizarCnpj(ruim), null, String(ruim));
  });
  test('formatarCnpj', () => {
    assert.equal(formatarCnpj('11222333000181'), '11.222.333/0001-81');
    assert.equal(formatarCnpj('123'), '');
    assert.equal(formatarCnpj(null), '');
  });
  test('cnpjDoHtml: rodapé formatado ou logo depois de "CNPJ"; ignora número inválido e atributos', () => {
    assert.equal(cnpjDoHtml('<footer>© 2026 Studio Lúcia · CNPJ: 11.222.333/0001-81 · Rua X</footer>'), '11222333000181');
    assert.equal(cnpjDoHtml('<p>CNPJ 11222333000181</p>'), '11222333000181');
    assert.equal(cnpjDoHtml('<p>CNPJ: 12.345.678/0001-90</p>'), null, 'dígitos verificadores não conferem');
    assert.equal(cnpjDoHtml('<div data-x="11222333000181">telefone 11222333000181</div>'), null, 'sem a palavra CNPJ e sem pontuação, não é CNPJ');
    assert.equal(cnpjDoHtml('<p>sem nada</p>'), null);
    assert.equal(cnpjDoHtml(undefined), null);
  });
  test('nomesCompativeis ignora Ltda/ME e palavras genéricas de segmento', () => {
    assert.ok(nomesCompativeis('Barbearia Alfa', 'ALFA SERVICOS DE BELEZA LTDA'));
    assert.ok(nomesCompativeis('Clínica Sorriso Pinheiros', 'JOSE DA SILVA', 'Sorriso Odontologia'));
    assert.ok(!nomesCompativeis('Barbearia Alfa', 'JOAO SILVA BARBEARIA LTDA'), '"barbearia" sozinha não prova nada');
    assert.ok(!nomesCompativeis('Studio Beta', null, undefined));
  });
});

describe('montarEmpresaIa: Google Meu Negócio', () => {
  const base = { nome: 'Barbearia Alfa', fontes: ['https://a.com'], google_url: 'https://www.google.com/maps/place/Barbearia+Alfa', nota: 4.7, avaliacoes: 210 };
  const g = (extra, opcoes) => montarEmpresaIa({ ...base, ...extra }, opcoes);
  test('ON só com a ficha provada: link do Google Maps que a pesquisa viu', () => {
    const e = g({ google_perfil: true });
    assert.deepEqual(e.google, { status: 'on', url: base.google_url });
    assert.equal(e.nota, 4.7);
    assert.equal(e.avaliacoes, 210);
    assert.equal(g({ google_perfil: true, google_url: 'https://maps.app.goo.gl/abc123' }).google.status, 'on');
    assert.equal(g({ google_perfil: true, google_url: 'https://g.page/barbearia-alfa' }).google.status, 'on');
  });
  test('"true" sem link válido, ou com link que a pesquisa NÃO viu, não vira ON', () => {
    assert.equal(g({ google_perfil: true, google_url: null }).google.status, 'desconhecido');
    assert.equal(g({ google_perfil: true, google_url: 'https://evil.example/maps/x' }).google.status, 'desconhecido');
    assert.equal(g({ google_perfil: true, google_url: 'javascript:alert(1)' }).google.status, 'desconhecido');
    assert.equal(g({ google_perfil: true, google_url: 'http://www.google.com/maps/place/x' }).google.status, 'desconhecido', 'só https');
    assert.equal(g({ google_perfil: true }, { urlVista: () => false }).google.status, 'desconhecido');
  });
  test('OFF quando a IA procurou e não achou; null = desconhecido; nota só entra com ficha ON', () => {
    const off = g({ google_perfil: false });
    assert.deepEqual(off.google, { status: 'off', url: null });
    assert.equal(off.nota, null);
    assert.equal(g({ google_perfil: null }).google.status, 'desconhecido');
    assert.equal(g({}).google.status, 'desconhecido');
  });
});

describe('SDR · filtro por avaliações do Google', () => {
  const ficha = (avaliacoes, status = 'on') => ({ instagram: { tem: false }, site: { tipo: 'nenhum' }, whatsapp: { tem: false }, google: { status }, avaliacoes });
  const filtros = (faixa) => ({ ...filtrosPadrao(), avaliacoes: { ...faixaAvaliacoesPadrao(), ...faixa } });

  test('padrão: faixa vazia, "incluir quem não tem" ligado; faixa vazia não filtra ninguém', () => {
    assert.deepEqual(filtrosPadrao().avaliacoes, { min: null, max: null, semNumero: true });
    for (const e of [ficha(5), ficha(null), ficha(0, 'off'), ficha(null, 'desconhecido')]) assert.ok(passaFiltros(e, filtrosPadrao()));
    assert.ok(passaFiltros(ficha(5), { site: 'sem' }), 'filtros antigos, sem o campo, continuam valendo');
  });

  test('lerAvaliacoes aceita o jeito brasileiro de digitar e respeita o teto', () => {
    const casos = { 50: 50, '1k': 1000, '1,5 mil': 1500, '1.200': 1200, '2 mil': 2000, '': null };
    for (const [texto, esperado] of Object.entries(casos)) assert.equal(lerAvaliacoes(texto), esperado, texto);
    for (const ruim of ['abc', '-5', '1..2', String(AVALIACOES_MAX + 1)]) assert.equal(lerAvaliacoes(ruim), undefined, ruim);
    assert.equal(lerAvaliacoes(String(AVALIACOES_MAX)), AVALIACOES_MAX);
    assert.equal(lerSeguidores('20000000'), 20_000_000, 'o teto dos seguidores continua o antigo');
  });

  test('faixa: limites incluídos; mínimo e máximo podem vir sozinhos; 0 avaliações é um número de verdade', () => {
    const f = filtros({ min: 10, max: 100, semNumero: false });
    assert.ok(passaFiltros(ficha(10), f) && passaFiltros(ficha(55), f) && passaFiltros(ficha(100), f));
    assert.ok(!passaFiltros(ficha(9), f) && !passaFiltros(ficha(101), f));
    assert.ok(passaFiltros(ficha(5000), filtros({ min: 1000, semNumero: false })) && !passaFiltros(ficha(999), filtros({ min: 1000, semNumero: false })));
    assert.ok(passaFiltros(ficha(0), filtros({ max: 10, semNumero: false })), 'ficha sem avaliação conta como 0');
    assert.ok(!passaFiltros(ficha(0), filtros({ min: 1, semNumero: false })));
  });

  test('sem ficha no Google ou sem número lido: só passa com "incluir quem não tem" ligado', () => {
    const sem = [ficha(null), ficha(40, 'off'), ficha(40, 'desconhecido'), ficha(undefined)];
    for (const e of sem) {
      assert.ok(!passaFiltros(e, filtros({ min: 10, max: 100, semNumero: false })), JSON.stringify(e));
      assert.ok(passaFiltros(e, filtros({ min: 10, max: 100, semNumero: true })), JSON.stringify(e));
    }
    assert.ok(!passaFiltros(ficha(500, 'off'), filtros({ max: 100, semNumero: false })), 'número solto sem ficha ON não vale (não há ficha para provar)');
  });

  test('junta com os outros filtros (seguidores, Instagram) sem um atrapalhar o outro', () => {
    const e = { ...ficha(120), instagram: { tem: true, seguidores: 5000 } };
    const f = { ...filtrosPadrao(), instagram: 'com', seguidores: { min: 1000, max: 10_000, semNumero: false }, avaliacoes: { min: 100, max: 200, semNumero: false } };
    assert.ok(passaFiltros(e, f));
    assert.ok(!passaFiltros({ ...e, avaliacoes: 99 }, f));
    assert.ok(!passaFiltros({ ...e, instagram: { tem: true, seguidores: 50 } }, f));
  });

  test('ficaramDeFora conta quem só saiu por falta de dado, e some quando a pessoa liga "incluir"', () => {
    const todas = [ficha(120), ficha(null), ficha(30), ficha(40, 'off')];
    const f = filtros({ min: 100, max: 200, semNumero: false });
    assert.deepEqual(ficaramDeFora(todas, f), { seguidores: 0, avaliacoes: 2, horario: 0 }, 'a de 30 está fora por número, não por falta de dado');
    assert.deepEqual(ficaramDeFora(todas, filtros({ min: 100, max: 200, semNumero: true })), { seguidores: 0, avaliacoes: 0, horario: 0 });
    assert.deepEqual(ficaramDeFora(todas, filtrosPadrao()), { seguidores: 0, avaliacoes: 0, horario: 0 });
    assert.deepEqual(ficaramDeFora([], undefined), { seguidores: 0, avaliacoes: 0, horario: 0 });
  });
});

describe('emailDoHtml: o e-mail que o próprio site divulga', () => {
  test('mailto: primeiro, depois endereço no texto; sempre em minúsculas', () => {
    assert.equal(emailDoHtml('<a href="mailto:Contato@Barbearia.com.br?subject=Oi">fale</a>'), 'contato@barbearia.com.br');
    assert.equal(emailDoHtml('<footer><p>Escreva para vendas@loja.com.br ou ligue</p></footer>'), 'vendas@loja.com.br');
    assert.equal(emailDoHtml('<p>texto aqui vendas@loja.com.br</p><a href="mailto:ceo@loja.com.br">ceo</a>'), 'ceo@loja.com.br', 'o link mailto: vence o texto solto');
    assert.equal(contatosDoHtml('<a href="mailto:oi@studio.com">e-mail</a>').email, 'oi@studio.com');
  });

  test('lixo não vira e-mail: exemplo, modelo de site, imagem @2x, rastreador, no-reply, script e comentário de código', () => {
    for (const lixo of [
      '<p>seunome@example.com</p>',
      '<img src="logo@2x.png">',
      '<script>var e = "dev@sentry.io"; // x@wixpress.com</script>',
      '<p>no-reply@loja.com</p>',
      '<a href="mailto:user@domain.com">x</a>',
      '<p>não é e-mail: a@b</p>',
      '',
      null,
    ]) assert.equal(emailDoHtml(lixo), null, String(lixo));
  });

  test('ignora endereço de lixo e pega o próximo bom; mailto malformado não derruba', () => {
    assert.equal(emailDoHtml('<p>teste@example.com</p><p>contato@clinica.med.br</p>'), 'contato@clinica.med.br');
    assert.equal(emailDoHtml('<a href="mailto:%E0%A4%A@x.com">x</a><p>ok@clinica.com</p>'), 'ok@clinica.com');
  });

  test('aplicarContatosDoSite guarda o e-mail na empresa, sem sobrescrever um que já existia', () => {
    const e = { instagram: { tem: false }, whatsapp: { nivel: 'nenhum' }, telefone: null, verificacao: 'pendente' };
    aplicarContatosDoSite(e, { instagram: null, whatsapp: null, email: 'a@loja.com' });
    assert.equal(e.email, 'a@loja.com');
    aplicarContatosDoSite(e, { instagram: null, whatsapp: null, email: 'b@loja.com' });
    assert.equal(e.email, 'a@loja.com');
  });
});
