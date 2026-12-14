// Modo SDR: regras puras (quem entra na fila, aberta agora, mensagem de abertura, cartão → CRM) e o cliente da API de sites do parceiro
// (com fetch FALSO: nenhum teste toca em rede nem na chave real).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { IDS_MOTIVOS_DESCARTE } from '../shared/sdr-auto.js';
import { ErroSites, criarClienteSites, erroSitesParaHttp, nomeDoLink, urlDoSite } from '../server/lib/parceiro-sites.js';
import { TOTAL_ABERTURAS, abertaAgora, bioParaSite, empresaParaFila, filtrosCompletos, leadDaEmpresa, montarAbertura, motivosDeDescarte, nomeParaMensagem, numeroDaEmpresa, podeEntrarNaFila, resumoDosMotivos, usuarioDaEmpresa } from '../server/lib/sdr-auto.js';
import { esquemaLeadNovo, esquemaModoSdr } from '../server/lib/validacao.js';

const QUINTA_12H_SP = new Date('2026-12-10T15:00:00Z');
const QUINTA_20H_SP = new Date('2026-12-10T23:00:00Z');
const ABERTA_DIA_TODO = { seg: '09:00-18:00', ter: '09:00-18:00', qua: '09:00-18:00', qui: '09:00-18:00', sex: '09:00-18:00', sab: '09:00-13:00', dom: 'fechado' };
const empresa = (extra = {}) => ({
  id: 'ia-1',
  nome: 'Barbearia do Zé',
  categoria: 'Barbearia',
  endereco: 'Rua das Flores, 10',
  telefone: { texto: '(11) 98888-7777', digitos: '5511988887777', celular: true },
  site: { tipo: 'nenhum', url: null },
  instagram: { tem: true, usuario: 'barbearia.ze', url: 'https://www.instagram.com/barbearia.ze/', seguidores: 1200 },
  whatsapp: { tem: true, nivel: 'confirmado', link: 'https://wa.me/5511988887777' },
  horarios: ABERTA_DIA_TODO,
  google: { status: 'on' },
  avaliacoes: 80,
  nota: 4.8,
  ...extra,
});

describe('quem entra na fila do modo SDR', () => {
  test('exige Instagram, WhatsApp brasileiro e horário conhecido; o resto é filtro extra', () => {
    assert.equal(podeEntrarNaFila(empresa()), true);
    assert.equal(podeEntrarNaFila(empresa({ instagram: { tem: false, usuario: null } })), false, 'sem Instagram');
    assert.equal(podeEntrarNaFila(empresa({ whatsapp: { tem: false, link: null } })), false, 'sem WhatsApp');
    assert.equal(podeEntrarNaFila(empresa({ whatsapp: { tem: true, nivel: 'confirmado', link: 'https://wa.me/14155550123' } })), false, 'WhatsApp que não é brasileiro');
    assert.equal(podeEntrarNaFila(empresa({ horarios: null })), false, 'sem horário não dá para garantir que está aberta');
    assert.equal(podeEntrarNaFila(empresa({ instagram: { tem: true, usuario: 'x y; drop', url: null } })), false, 'usuário de Instagram fora do formato');
  });

  test('os filtros extras da dona valem (site próprio, seguidores, avaliações) e os obrigatórios não dependem dela', () => {
    assert.equal(podeEntrarNaFila(empresa(), { site: 'sem' }), true);
    assert.equal(podeEntrarNaFila(empresa(), { site: 'com' }), false);
    assert.equal(podeEntrarNaFila(empresa({ site: { tipo: 'proprio', url: 'https://barbeariadoze.com.br' } }), { site: 'com' }), true);
    assert.equal(podeEntrarNaFila(empresa(), { seguidores: { min: 5000, max: null, semNumero: false } }), false);
    assert.equal(podeEntrarNaFila(empresa(), { seguidores: { min: 500, max: 2000, semNumero: false } }), true);
    assert.equal(podeEntrarNaFila(empresa({ avaliacoes: 5 }), { avaliacoes: { min: 50, max: null, semNumero: false } }), false);
    const f = filtrosCompletos({ instagram: 'sem', whatsapp: 'sem', funcionamento: 'qualquer', semHorario: true }); // tentativa de burlar
    assert.deepEqual([f.instagram, f.whatsapp, f.funcionamento, f.semHorario], ['com', 'com', 'agora', false]);
  });

  test('"aberta agora" usa o relógio de São Paulo (não o do aparelho) e vale null quando o horário não é conhecido', () => {
    assert.equal(abertaAgora(empresa(), QUINTA_12H_SP), true);
    assert.equal(abertaAgora(empresa(), QUINTA_20H_SP), false, 'às 20h já fechou');
    assert.equal(abertaAgora(empresa({ horarios: null })), null);
    assert.equal(abertaAgora(empresa({ horarios: { ...ABERTA_DIA_TODO, qui: 'fechado' } }), QUINTA_12H_SP), false);
  });

  test('número e usuário saem do cartão só no formato certo', () => {
    assert.equal(numeroDaEmpresa(empresa()), '5511988887777');
    assert.equal(numeroDaEmpresa(empresa({ whatsapp: { tem: true, link: 'https://evil.example/wa.me/5511988887777x' } })), '5511988887777', 'o padrão wa.me/<dígitos> é o que vale');
    assert.equal(numeroDaEmpresa(empresa({ whatsapp: { tem: true, link: 'https://wa.me/12' } })), null);
    assert.equal(usuarioDaEmpresa(empresa()), 'barbearia.ze');
    assert.equal(usuarioDaEmpresa(empresa({ instagram: { tem: true, usuario: '../../etc' } })), null);
  });
});

describe('por que a busca não trouxe ninguém', () => {
  test('conta o primeiro motivo que barrou cada empresa e escreve um resumo sem repetir o que é zero', () => {
    const lista = [
      empresa({ instagram: { tem: false, usuario: null } }),
      empresa({ whatsapp: { tem: false, link: null } }),
      empresa({ horarios: null }),
      empresa({ horarios: null }),
      empresa({ site: { tipo: 'proprio', url: 'https://exemplo.com.br' } }),
      empresa(),
    ];
    const m = motivosDeDescarte(lista, { site: 'sem' });
    assert.deepEqual(m, { semInstagram: 1, semWhatsapp: 1, semHorario: 2, foraDosFiltros: 1 });
    assert.equal(resumoDosMotivos(m), '1 sem Instagram, 1 sem WhatsApp brasileiro, 2 sem horário de funcionamento achado, 1 fora dos filtros (site próprio, seguidores, avaliações)');
    assert.equal(resumoDosMotivos(motivosDeDescarte([empresa({ horarios: null })])), '1 sem horário de funcionamento achado');
    assert.equal(resumoDosMotivos(motivosDeDescarte([])), '');
  });
});

describe('mensagem de abertura', () => {
  const link = 'https://caju-consultoria.onrender.com/l/aB3dE9xZ';
  test('sempre diz que é o assistente virtual, leva só o link curto, convida para a videochamada e não promete nada', () => {
    for (let i = 0; i < TOTAL_ABERTURAS; i += 1) {
      const t = montarAbertura({ nome: 'Barbearia do Zé', link, agora: QUINTA_12H_SP, sortear: () => i / TOTAL_ABERTURAS });
      assert.match(t, /assistente virtual da Caju/i);
      assert.ok(t.includes(link), 'o link curto vai no texto');
      assert.equal((t.match(/https?:\/\//g) ?? []).length, 1, 'um único link');
      assert.match(t, /videochamada/i);
      assert.match(t, /20 minutos/);
      assert.match(t, /bom dia|boa tarde|boa noite/, 'a saudação é a do relógio de São Paulo');
      assert.doesNotMatch(t, /vercel\.app/, 'o endereço longo do site nunca vai ao cliente');
      assert.doesNotMatch(t, /R\$|garanti|grátis|desconto|%/i);
      assert.doesNotMatch(t, /tentei te ligar/i, 'não houve ligação');
    }
  });

  test('a variante muda com o sorteio e a saudação com a hora', () => {
    const a = montarAbertura({ nome: 'X Y', link, agora: QUINTA_12H_SP, sortear: () => 0 });
    const b = montarAbertura({ nome: 'X Y', link, agora: QUINTA_12H_SP, sortear: () => 0.99 });
    assert.notEqual(a, b);
    assert.match(montarAbertura({ nome: 'X Y', link, agora: new Date('2026-12-10T11:00:00Z'), sortear: () => 0 }), /bom dia/);
    assert.match(montarAbertura({ nome: 'X Y', link, agora: QUINTA_12H_SP, sortear: () => 0 }), /boa tarde/);
  });

  test('o nome da empresa vem da web: links, e-mails, @, telefones e controles não entram na frase', () => {
    assert.equal(nomeParaMensagem('Barbearia do Zé'), 'Barbearia do Zé');
    assert.equal(nomeParaMensagem('Zé Cortes http://golpe.example/x ligue 11988887777 @zecortes zé@golpe.com'), 'Zé Cortes ligue');
    assert.equal(nomeParaMensagem('Studio‮ 21\nBela *Ação*'), 'Studio 21 Bela Ação');
    assert.equal(nomeParaMensagem('a'), '');
    assert.equal(nomeParaMensagem('x'.repeat(200)).length, 60);
    const t = montarAbertura({ nome: 'www.golpe.com', link, agora: QUINTA_12H_SP, sortear: () => 0 });
    assert.equal((t.match(/https?:\/\/|www\./g) ?? []).length, 1, 'só o nosso link; sem nome válido a frase continua boa');
  });
});

describe('cartão da empresa → fila e CRM', () => {
  test('o cliente do CRM sai válido para o mesmo schema do botão "Salvar" do SDR (com nicho e região)', () => {
    const lead = leadDaEmpresa(empresa(), { segmento: 'Barbearia', local: 'Tatuapé' });
    const r = esquemaLeadNovo.safeParse({ ...lead, origem: 'sdr', sdr: 'admin@exemplo.com' });
    assert.ok(r.success, r.error?.message);
    assert.deepEqual([r.data.whatsapp, r.data.instagram, r.data.nicho, r.data.regiao, r.data.avaliacoes, r.data.seguidores], ['5511988887777', 'barbearia.ze', 'Barbearia', 'Tatuapé', 80, 1200]);
  });

  test('o que vai para a fila guarda só o necessário e refaz o link do WhatsApp e do Instagram', () => {
    const f = empresaParaFila(empresa({ observacao: 'texto livre da IA', evidencias: ['https://x.example'], whatsapp: { tem: true, nivel: 'confirmado', link: 'https://wa.me/5511988887777?text=oi+golpe' } }));
    assert.equal(f.whatsapp.link, 'https://wa.me/5511988887777');
    assert.equal(f.instagram.url, 'https://www.instagram.com/barbearia.ze/');
    assert.equal('observacao' in f, false);
    assert.equal('evidencias' in f, false);
    assert.deepEqual(f.horarios, ABERTA_DIA_TODO);
  });

  test('a descrição enviada ao gerador de sites só usa fatos da busca', () => {
    assert.equal(bioParaSite(empresa()), 'Barbearia do Zé. Barbearia. Endereço: Rua das Flores, 10');
  });
});

describe('o que a tela pode mandar para ligar o modo', () => {
  test('só ligado, nicho, região e filtros EXTRAS; Instagram, WhatsApp e funcionamento são recusados (schema estrito)', () => {
    assert.ok(esquemaModoSdr.safeParse({ ligado: false, segmento: '', local: '' }).success, 'desligar não exige nicho');
    assert.equal(esquemaModoSdr.safeParse({ ligado: true, segmento: '', local: 'Tatuapé' }).success, false, 'ligar exige nicho');
    assert.equal(esquemaModoSdr.safeParse({ ligado: true, segmento: 'Barbearia', local: '' }).success, false, 'ligar exige região');
    for (const burla of [{ instagram: 'sem' }, { whatsapp: 'qualquer' }, { funcionamento: 'qualquer' }, { semHorario: true }]) {
      assert.equal(esquemaModoSdr.safeParse({ ligado: true, segmento: 'Barbearia', local: 'Tatuapé', filtros: burla }).success, false, JSON.stringify(burla));
    }
    assert.equal(esquemaModoSdr.safeParse({ ligado: true, segmento: 'Barbearia', local: 'Tatuapé', extra: 1 }).success, false);
    assert.equal(esquemaModoSdr.safeParse({ ligado: true, segmento: 'Barbearia', local: 'Tatuapé', filtros: { seguidores: { min: 10, max: 5 } } }).success, false, 'mínimo maior que o máximo');
    const ok = esquemaModoSdr.parse({ ligado: true, segmento: '  Barbearia  ', local: 'Tatuapé', filtros: { site: 'sem', seguidores: { min: 100, max: 5000 } } });
    assert.deepEqual([ok.segmento, ok.filtros.site, ok.filtros.seguidores.semNumero], ['Barbearia', 'sem', true]);
  });
});

describe('os motivos de descarte do código são os mesmos do banco (migração 0022)', () => {
  test('CHECK caju_sdrauto_motivo lista exatamente os motivos do shared', () => {
    const sql = readFileSync(new URL('../supabase/migrations/0022_sdr_auto.sql', import.meta.url), 'utf8');
    const lista = /caju_sdrauto_motivo\s+check \(motivo is null or motivo in \(([^)]*)\)\)/.exec(sql)?.[1];
    assert.ok(lista, 'CHECK encontrado');
    assert.deepEqual(lista.split(',').map((x) => x.trim().replaceAll("'", '')).sort(), [...IDS_MOTIVOS_DESCARTE].sort());
  });
});

describe('endereço do site publicado', () => {
  test('só https, sem usuário/senha/porta, e só nos domínios permitidos', () => {
    assert.equal(urlDoSite('https://barbearia-ze-ab12cd.vercel.app'), 'https://barbearia-ze-ab12cd.vercel.app');
    assert.equal(urlDoSite('https://Barbearia-Ze.VERCEL.app/'), 'https://barbearia-ze.vercel.app');
    for (const ruim of ['http://x.vercel.app', 'https://x.vercel.app.golpe.com', 'https://golpe.com/vercel.app', 'https://u:p@x.vercel.app', 'https://x.vercel.app:8443', 'javascript:alert(1)', '//x.vercel.app', '', null, 'https://vercel.app.evil.io']) {
      assert.equal(urlDoSite(ruim), null, String(ruim));
    }
    assert.equal(urlDoSite('https://meusite.com.br', ['com.br']), 'https://meusite.com.br', 'domínio extra configurado pelo servidor');
  });

  test('o nome do link só tem o que o parceiro aceita (minúsculas, números e hífen) e leva um sufixo', () => {
    assert.equal(nomeDoLink('Studio Bela Ação!', 'ab12cd'), 'studio-bela-acao-ab12cd');
    assert.equal(nomeDoLink('  ***  ', 'ab12cd'), 'site-ab12cd');
    assert.match(nomeDoLink('x'.repeat(100), 'ab12cd'), /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(nomeDoLink('x'.repeat(100), 'ab12cd').length <= 40);
  });
});

describe('cliente da API de sites do parceiro', () => {
  const CHAVE = 'chave-secreta-do-parceiro-que-nunca-pode-vazar';
  /** fetch falso: guarda cada chamada e responde pela fila. */
  function fetchFalso(respostas) {
    const fila = [...respostas];
    const chamadas = [];
    const fn = async (url, opcoes) => {
      chamadas.push({ url, ...opcoes, corpo: opcoes.body ? JSON.parse(opcoes.body) : null });
      const r = fila.shift();
      if (r instanceof Error) throw r;
      const { status = 200, json = {}, texto } = r ?? {};
      return { ok: status >= 200 && status < 300, status, text: async () => texto ?? JSON.stringify(json) };
    };
    return { fn, chamadas };
  }
  const montar = (respostas, extra = {}) => {
    const f = fetchFalso(respostas);
    const c = criarClienteSites({ baseUrl: 'https://parceiro.example/api/v1/', chave: CHAVE, fetchFn: f.fn, esperar: async () => {}, ...extra });
    return { ...f, c };
  };

  test('criar por link: chave só no cabeçalho, redirecionamento proibido, corpo só com o link do Instagram e dados verdadeiros', async () => {
    const { c, chamadas } = montar([{ json: { job: 'mxm322hj7pg7' } }]);
    assert.equal(await c.criarPorLink({ usuario: 'barbearia.ze', whatsapp: '(11) 98888-7777', bio: 'Barbearia do Zé. Barbearia.' }), 'mxm322hj7pg7');
    const [x] = chamadas;
    assert.equal(x.url, 'https://parceiro.example/api/v1/sites/from-link');
    assert.equal(x.method, 'POST');
    assert.equal(x.headers.Authorization, `Bearer ${CHAVE}`);
    assert.equal(x.redirect, 'error', 'a chave nunca segue um redirecionamento');
    assert.ok(x.signal, 'tem prazo');
    assert.deepEqual(x.corpo, { url: 'https://www.instagram.com/barbearia.ze/', template: 'auto', whatsapp: '(11) 98888-7777', bio: 'Barbearia do Zé. Barbearia.' });
    assert.equal(JSON.stringify(x.corpo).includes(CHAVE), false);
  });

  test('usuário de Instagram fora do formato nunca vira link (nem chega à rede)', async () => {
    const { c, chamadas } = montar([]);
    await assert.rejects(c.criarPorLink({ usuario: 'a/../b' }), (e) => e instanceof ErroSites && e.tipo === 'invalido');
    await assert.rejects(c.criarPorLink({ usuario: '' }), ErroSites);
    assert.equal(chamadas.length, 0);
  });

  test('espera o job terminar, aceita falha passageira de rede e devolve o slug', async () => {
    const { c, chamadas } = montar([{ json: { done: false, steps: ['lendo'] } }, new Error('rede caiu'), { json: { done: true, result: { slug: 'barbearia-ze' } } }]);
    assert.equal(await c.aguardarSite('mxm322hj7pg7'), 'barbearia-ze');
    assert.equal(chamadas.length, 3);
    assert.equal(chamadas[0].url, 'https://parceiro.example/api/v1/jobs/mxm322hj7pg7');
  });

  test('job com erro, slug fora do formato ou sem fim viram falha clara (sem repetir à toa)', async () => {
    await assert.rejects(montar([{ json: { done: true, error: 'Instagram privado' } }]).c.aguardarSite('job1'), (e) => e.tipo === 'recusou' && /Instagram privado/.test(e.message));
    await assert.rejects(montar([{ json: { done: true, result: { slug: '../../etc/passwd' } } }]).c.aguardarSite('job1'), (e) => e.tipo === 'invalido');
    let t = 0;
    const lento = montar([], { relogio: () => (t += 200_000) });
    lento.chamadas.length = 0;
    await assert.rejects(criarClienteSites({ baseUrl: 'https://parceiro.example/api/v1', chave: CHAVE, fetchFn: async () => ({ ok: true, status: 200, text: async () => '{"done":false}' }), esperar: async () => {}, relogio: () => (t += 200_000) }).aguardarSite('job1', { prazoMs: 300_000 }), (e) => e.tipo === 'prazo');
    await assert.rejects(montar([{ json: { done: false } }, { json: { done: false } }, new Error('a'), new Error('b'), new Error('c')]).c.aguardarSite('job1'), (e) => e.tipo === 'rede', 'três falhas de rede seguidas desistem');
  });

  test('publicar: valida o endereço devolvido (só https e domínio permitido) e o nome do link', async () => {
    const ok = montar([{ json: { name: 'barbearia-ze-ab12cd', url: 'https://barbearia-ze-ab12cd.vercel.app' } }]);
    assert.equal(await ok.c.publicar('barbearia-ze', 'barbearia-ze-ab12cd'), 'https://barbearia-ze-ab12cd.vercel.app');
    assert.deepEqual(ok.chamadas[0].corpo, { name: 'barbearia-ze-ab12cd' });
    assert.equal(ok.chamadas[0].url, 'https://parceiro.example/api/v1/sites/barbearia-ze/publish');
    await assert.rejects(montar([{ json: { url: 'https://golpe.example/login' } }]).c.publicar('barbearia-ze', 'barbearia-ze-ab12cd'), (e) => e.tipo === 'invalido', 'link para fora do domínio permitido é recusado');
    await assert.rejects(montar([{ json: { url: 'http://x.vercel.app' } }]).c.publicar('barbearia-ze', 'barbearia-ze-ab12cd'), ErroSites);
    await assert.rejects(montar([]).c.publicar('../x', 'ok'), ErroSites);
    await assert.rejects(montar([]).c.publicar('barbearia-ze', 'Nome Inválido!'), ErroSites);
  });

  test('401 = chave recusada; 500 = falha do parceiro; resposta que não é JSON não passa; a chave nunca aparece nas mensagens', async () => {
    const a = await montar([{ status: 401, json: { error: { code: 'unauthorized', message: `Chave ${CHAVE} inválida` } } }]).c.criarPorLink({ usuario: 'x' }).catch((e) => e);
    assert.equal(a.tipo, 'autenticacao');
    assert.equal(a.message.includes(CHAVE), false);
    assert.equal(erroSitesParaHttp(a).codigo, 'SITES_CHAVE_RECUSADA');
    const b = await montar([{ status: 500, json: { error: 'IA indisponível' } }]).c.criarPorLink({ usuario: 'x' }).catch((e) => e);
    assert.equal(b.tipo, 'rede');
    const eco = await montar([{ status: 400, json: { error: `pedido com ${CHAVE} recusado` } }]).c.criarPorLink({ usuario: 'x' }).catch((e) => e);
    assert.equal(eco.tipo, 'recusou');
    assert.equal(eco.message.includes(CHAVE), false, 'a chave não vaza nem se o parceiro a repetir');
    const c = await montar([{ status: 200, texto: '<html>oi</html>' }]).c.criarPorLink({ usuario: 'x' }).catch((e) => e);
    assert.equal(c.tipo, 'invalido');
    const d = await montar([{ status: 200, json: { job: '../../x' } }]).c.criarPorLink({ usuario: 'x' }).catch((e) => e);
    assert.equal(d.tipo, 'invalido', 'identificador do pedido fora do formato');
    for (const e of [a, b, c, d]) assert.equal(`${e.message} ${erroSitesParaHttp(e).message}`.includes(CHAVE), false);
  });

  test('sem chave configurada nada sai da máquina', async () => {
    const f = fetchFalso([]);
    const c = criarClienteSites({ baseUrl: 'https://parceiro.example/api/v1', chave: '', fetchFn: f.fn });
    assert.equal(c.configurado, false);
    await assert.rejects(c.criarPorLink({ usuario: 'x' }), (e) => e.tipo === 'config');
    assert.equal(f.chamadas.length, 0);
    assert.equal(erroSitesParaHttp(new ErroSites('config', 'x')).status, 503);
  });
});
