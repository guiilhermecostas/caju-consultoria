// Apresentação na reunião, de ponta a ponta (servidor HTTP e WebSocket de verdade, sem mocks):
//  · a biblioteca de PDFs no painel (quem pode o quê, validações, limites);
//  · o palco da sala (só o anfitrião muda a página) e a regra central: o cliente NUNCA recebe o PDF inteiro.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { WebSocket } from 'ws';
import { podeAcessar } from '../shared/acesso.js';
import { LIMITES_APRESENTACAO, paginaValida, tituloDoArquivo } from '../shared/apresentacao.js';
import { abrirPdf, extrairPagina } from '../server/lib/apresentacao-pdf.js';
import { lerPdf } from '../server/lib/contrato-pdf.js';
import { b64, pdfDeTeste } from './contrato-ajuda.js';
import { ADMIN, cliente, entrarComo, reserva, subir } from './ajuda.js';

const ABRE = '2026-12-11T17:50:00Z'; // dentro da janela da reserva padrão dos testes (sala abre 17:15 UTC)
const LIMITES_ABERTOS = { apresentacoes: 10_000, apresentacoesEnvio: 10_000, apresentacaoPagina: 10_000 };
const ROTA = '/api/admin/apresentacoes';

/** Texto de uma página de PDF (lido com o pdf.js, como o navegador do cliente faria). */
async function textoDoPdf(bytes) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const tarefa = pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0, isEvalSupported: false });
  const doc = await tarefa.promise;
  const paginas = [];
  for (let n = 1; n <= doc.numPages; n += 1) paginas.push((await (await doc.getPage(n)).getTextContent()).items.map((i) => i.str).join(''));
  await tarefa.destroy();
  return paginas;
}

/** Cliente WebSocket que guarda tudo o que chega (mesmo jeito dos testes da sala). */
function conectar(s, sala, { cookie } = {}) {
  const ws = new WebSocket(s.url.replace('http', 'ws') + `/ws/reuniao/${sala}`, { headers: { Origin: s.url, ...(cookie ? { Cookie: cookie } : {}) } });
  const msgs = [];
  const esperas = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString());
    msgs.push(m);
    for (const e of [...esperas]) if (e.ok(m)) (esperas.splice(esperas.indexOf(e), 1), e.res(m));
  });
  const fechou = new Promise((ok) => ws.on('close', (codigo) => ok(codigo)));
  ws.on('error', () => {});
  return {
    ws,
    msgs,
    fechou,
    aberto: new Promise((ok, no) => (ws.once('open', ok), ws.once('close', () => no(new Error('fechou antes de abrir'))))),
    enviar: (o) => ws.send(typeof o === 'string' ? o : JSON.stringify(o)),
    espera: (ok, ms = 3000) => {
      const ja = msgs.find(ok);
      if (ja) return Promise.resolve(ja);
      return new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('tempo esgotado; recebidas: ' + JSON.stringify(msgs.map((m) => m.tipo)))), ms);
        esperas.push({ ok, res: (m) => (clearTimeout(t), res(m)) });
      });
    },
    /** Espera a PRÓXIMA mensagem do tipo (depois de agora), ignorando as que já chegaram. */
    proxima: (tipo, ms = 3000) => {
      const desde = msgs.length;
      return new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error(`tempo esgotado esperando "${tipo}"`)), ms);
        esperas.push({ ok: (m) => m.tipo === tipo && msgs.indexOf(m) >= desde, res: (m) => (clearTimeout(t), res(m)) });
      });
    },
    fechar: () => ws.close(),
  };
}
const entrar = async (s, sala, nome, opcoes) => {
  const c = conectar(s, sala, opcoes);
  await c.aberto;
  c.enviar({ tipo: 'entrar', nome });
  c.bemvindo = await c.espera((m) => m.tipo === 'bemvindo' || m.tipo === 'erro');
  return c;
};
const pausa = (ms = 80) => new Promise((ok) => setTimeout(ok, ms));
const reservarSala = async (s, extra = {}) => {
  const r = await cliente(s.url).post('/api/agendamentos', reserva(extra));
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json.link.split('/reuniao/')[1];
};

describe('regras compartilhadas', () => {
  test('a área Apresentação segue a permissão do Meet (não tem permissão própria)', () => {
    const u = (permissoes) => ({ email: 'a@x.com', permissoes });
    assert.equal(podeAcessar(u(['meet']), 'apresentacao'), true);
    for (const outra of [['crm'], ['reunioes'], ['sdr', 'suporte'], []]) assert.equal(podeAcessar(u(outra), 'apresentacao'), false, outra.join());
    assert.equal(podeAcessar(null, 'apresentacao'), false);
    assert.equal(podeAcessar(u(['meet']), 'meet'), true, 'o alias não atrapalha as outras áreas');
  });

  test('título sugerido, página válida e limites coerentes', () => {
    assert.equal(tituloDoArquivo('Proposta_Comercial__2026.PDF'), 'Proposta Comercial 2026');
    assert.equal(tituloDoArquivo('x'.repeat(200) + '.pdf').length, LIMITES_APRESENTACAO.titulo.max);
    assert.equal(tituloDoArquivo(null), '');
    assert.deepEqual([paginaValida(1, 5), paginaValida(5, 5), paginaValida(0, 5), paginaValida(6, 5), paginaValida(1.5, 5), paginaValida('2', 5)], [true, true, false, false, false, false]);
    assert.ok(LIMITES_APRESENTACAO.pdfBytes * LIMITES_APRESENTACAO.quantidade > LIMITES_APRESENTACAO.totalBytes, 'o teto total vale mais que 30 PDFs cheios');
  });
});

describe('extrair uma página do PDF', () => {
  test('cada página sai como PDF de uma página só, com o texto SÓ dela', async () => {
    const fonte = await abrirPdf(await pdfDeTeste(5, 'Segredo'));
    for (const n of [1, 3, 5]) {
      const bytes = await extrairPagina(fonte, n);
      assert.equal((await PDFDocument.load(bytes)).getPageCount(), 1);
      assert.deepEqual(await textoDoPdf(bytes), [`Segredo — página ${n}`]);
    }
  });

  test('página fora do intervalo → 404; arquivo que não é PDF → 422', async () => {
    const fonte = await abrirPdf(await pdfDeTeste(2));
    for (const n of [0, 3, -1, 1.5, NaN]) await assert.rejects(extrairPagina(fonte, n), (e) => e.status === 404 && e.codigo === 'PAGINA_NAO_EXISTE', String(n));
    await assert.rejects(abrirPdf(Buffer.from('isto não é um pdf')), (e) => e.status === 422);
  });

  test('PDF com MediaBox e Resources herdados do nó "Pages" (comum em PDFs reais) também sai inteiro', async () => {
    const doc = await PDFDocument.create();
    const fonte = await doc.embedFont('Helvetica');
    for (let i = 1; i <= 3; i += 1) doc.addPage([600, 340]).drawText(`Herdado ${i}`, { x: 40, y: 150, size: 30, font: fonte });
    const raiz = doc.catalog.lookup(PDFName.of('Pages'));
    const folha = doc.getPages()[0].node;
    raiz.set(PDFName.of('MediaBox'), folha.get(PDFName.of('MediaBox')));
    raiz.set(PDFName.of('Resources'), folha.get(PDFName.of('Resources')));
    folha.delete(PDFName.of('MediaBox'));
    folha.delete(PDFName.of('Resources'));
    const bytes = await extrairPagina(await abrirPdf(Buffer.from(await doc.save())), 1);
    assert.deepEqual(await textoDoPdf(bytes), ['Herdado 1']);
    assert.deepEqual((await PDFDocument.load(bytes)).getPage(0).getSize(), { width: 600, height: 340 });
  });

  test('a página extraída não carrega ação de abertura nem JavaScript do arquivo original', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 200]);
    doc.addPage([300, 200]);
    doc.catalog.set(PDFName.of('OpenAction'), doc.context.obj({ S: 'JavaScript', JS: 'app.alert(1)' }));
    const bytes = await extrairPagina(await abrirPdf(Buffer.from(await doc.save())), 2);
    const lido = await PDFDocument.load(bytes);
    assert.equal(lido.catalog.has(PDFName.of('OpenAction')), false);
    assert.equal(Buffer.from(bytes).toString('latin1').includes('app.alert'), false);
  });

  test('lerPdf com os limites da apresentação: tamanho, páginas, "não é PDF" e arquivo vazio', async () => {
    assert.deepEqual(await lerPdf(await pdfDeTeste(4), LIMITES_APRESENTACAO), { paginas: 4 });
    await assert.rejects(lerPdf(await pdfDeTeste(4), { pdfBytes: 100, paginas: 10 }), /limite de/);
    await assert.rejects(lerPdf(await pdfDeTeste(4), { pdfBytes: 1e6, paginas: 3 }), /tem 4 páginas; o limite é 3/);
    await assert.rejects(lerPdf(Buffer.from('texto qualquer sem ser pdf'), LIMITES_APRESENTACAO), /não parece um PDF/);
    await assert.rejects(lerPdf(Buffer.alloc(0), LIMITES_APRESENTACAO), /não parece um PDF/);
  });
});

describe('biblioteca de apresentações (HTTP)', () => {
  let s;
  let dono;
  let mara; // tem Meet: sobe, renomeia e apaga os dela
  let joao; // também tem Meet, mas é de outra pessoa
  let rita; // só Reuniões: é anfitriã (lê a lista e o PDF), mas não gerencia a biblioteca
  let caio; // só CRM: nada disso
  before(async () => {
    s = await subir({ limites: LIMITES_ABERTOS });
    dono = await entrarComo(s);
    for (const [email, nome, permissoes] of [['mara@exemplo.com', 'Mara', ['meet']], ['joao@exemplo.com', 'João', ['meet']], ['rita@exemplo.com', 'Rita', ['reunioes']], ['caio@exemplo.com', 'Caio', ['crm']]]) {
      assert.equal((await dono.post('/api/admin/equipe', { email, nome, papel: 'membro', funcao: 'atendente', permissoes })).status, 201, email);
    }
    [mara, joao, rita, caio] = [await entrarComo(s, 'mara@exemplo.com'), await entrarComo(s, 'joao@exemplo.com'), await entrarComo(s, 'rita@exemplo.com'), await entrarComo(s, 'caio@exemplo.com')];
  });
  after(() => s.fechar());
  const subirPdf = async (quem = mara, { nome = 'Proposta Comercial.pdf', paginas = 3, titulo = 'Proposta' } = {}) => quem.post(ROTA, { nome, conteudo: b64(await pdfDeTeste(paginas, titulo)) });

  test('sem login: 401 em tudo; quem não tem Meet nem Reuniões (só CRM): 403', async () => {
    const anonimo = cliente(s.url);
    assert.equal((await anonimo.get(ROTA)).status, 401);
    assert.equal((await anonimo.post(ROTA, { nome: 'a.pdf', conteudo: 'AAAA' })).status, 401, 'o corpo grande nem é lido sem sessão');
    assert.equal((await caio.get(ROTA)).status, 403);
    assert.equal((await subirPdf(caio)).status, 403);
  });

  test('subir um PDF: 201, título vem do nome do arquivo, a lista mostra quem enviou e nunca traz o arquivo', async () => {
    const r = await subirPdf(mara, { paginas: 4 });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const a = r.json.apresentacao;
    assert.deepEqual([a.titulo, a.arquivo, a.paginas, a.minha, a.podeMexer, a.emUso, a.criadoPorNome], ['Proposta Comercial', 'Proposta Comercial.pdf', 4, true, true, false, 'Mara']);
    assert.ok(a.tamanho > 100);
    assert.equal(JSON.stringify(r.json).includes('pdf":'), false);
    const lista = await mara.get(ROTA);
    assert.equal(lista.status, 200);
    const item = lista.json.apresentacoes.find((x) => x.id === a.id);
    assert.ok(item);
    assert.equal(lista.json.limites.quantidade, LIMITES_APRESENTACAO.quantidade);
    assert.ok(lista.json.usadoBytes >= a.tamanho);
    for (const x of lista.json.apresentacoes) assert.deepEqual(Object.keys(x).sort(), ['arquivo', 'criadoEm', 'criadoPorNome', 'emUso', 'id', 'minha', 'paginas', 'podeMexer', 'tamanho', 'titulo']);
    const doOutro = (await joao.get(ROTA)).json.apresentacoes.find((x) => x.id === a.id);
    assert.deepEqual([doOutro.minha, doOutro.podeMexer], [false, false], 'João vê, mas não é dono');
    assert.equal((await dono.get(ROTA)).json.apresentacoes.find((x) => x.id === a.id).podeMexer, true, 'acesso total mexe em tudo');
  });

  test('o PDF baixado é idêntico ao enviado e sai como anexo, sem cache e sem rodar no navegador', async () => {
    const original = await pdfDeTeste(2, 'Idêntico');
    const id = (await mara.post(ROTA, { nome: 'Identico.pdf', conteudo: b64(original) })).json.apresentacao.id;
    const r = await mara.get(`${ROTA}/${id}/pdf`);
    assert.equal(r.status, 200);
    assert.equal(Buffer.compare(Buffer.from(await r.resposta.arrayBuffer()), original), 0);
    const h = r.headers;
    assert.equal(h.get('content-type'), 'application/pdf');
    assert.match(h.get('content-disposition'), /^attachment;/);
    assert.equal(h.get('x-content-type-options'), 'nosniff');
    assert.match(h.get('content-security-policy'), /sandbox/);
    assert.match(h.get('cache-control'), /no-store/);
    assert.equal((await rita.get(`${ROTA}/${id}/pdf`)).status, 200, 'anfitriã (só Reuniões) baixa para apresentar');
    assert.equal((await caio.get(`${ROTA}/${id}/pdf`)).status, 403);
    assert.equal((await cliente(s.url).get(`${ROTA}/${id}/pdf`)).status, 401);
    assert.equal((await mara.get(`${ROTA}/00000000-0000-4000-8000-000000000000/pdf`)).status, 404);
    assert.ok([400, 422].includes((await mara.get(`${ROTA}/nao-e-uuid/pdf`)).status));
  });

  test('anfitriã (só Reuniões) lê a lista, mas não sobe, renomeia nem apaga', async () => {
    const id = (await subirPdf(mara)).json.apresentacao.id;
    assert.equal((await rita.get(ROTA)).status, 200);
    assert.equal((await subirPdf(rita)).status, 403);
    assert.equal((await rita.patch(`${ROTA}/${id}`, { titulo: 'Tentativa' })).status, 403);
    assert.equal((await rita.apagar(`${ROTA}/${id}`)).status, 403);
  });

  test('validações do envio: extensão, conteúdo, base64, vazio, páginas demais e tamanho demais', async () => {
    const bom = b64(await pdfDeTeste(1));
    for (const [nome, conteudo, esperado] of [
      ['planilha.xlsx', bom, 422],
      ['sem-extensao', bom, 422],
      ['falso.pdf', b64(Buffer.from('isto é só texto, não é um PDF de verdade')), 422],
      ['vazio.pdf', '', 422],
      ['lixo.pdf', 'isto não é base64!!', 422],
    ]) assert.equal((await mara.post(ROTA, { nome, conteudo })).status, esperado, nome);
    assert.equal((await mara.post(ROTA, { nome: 'a.pdf', conteudo: bom, extra: 1 })).status, 422, 'campo desconhecido');
    const longo = await subirPdf(mara, { nome: 'Longo.pdf', paginas: LIMITES_APRESENTACAO.paginas + 1 });
    assert.equal(longo.status, 422);
    assert.match(JSON.stringify(longo.json), /páginas; o limite é 200/);
    const pesado = await mara.post(ROTA, { nome: 'Pesado.pdf', conteudo: Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(LIMITES_APRESENTACAO.pdfBytes + 1024)]).toString('base64') });
    assert.equal(pesado.status, 422);
    assert.match(JSON.stringify(pesado.json), /limite de 15 MB/);
    const enorme = await mara.post(ROTA, { nome: 'Enorme.pdf', conteudo: Buffer.alloc(16 * 1024 * 1024, 65).toString('base64') });
    assert.equal(enorme.status, 413, 'acima do corpo máximo da rota');
  });

  test('renomear: dono do PDF e acesso total podem; outro membro não; título curto, longo ou desconhecido recusados', async () => {
    const id = (await subirPdf(mara)).json.apresentacao.id;
    const r = await mara.patch(`${ROTA}/${id}`, { titulo: '  Proposta   2026  ' });
    assert.equal(r.status, 200);
    assert.equal(r.json.apresentacao.titulo, 'Proposta 2026', 'espaços extras saem');
    assert.equal((await joao.patch(`${ROTA}/${id}`, { titulo: 'Do João' })).status, 403);
    assert.equal((await dono.patch(`${ROTA}/${id}`, { titulo: 'Do dono' })).json.apresentacao.titulo, 'Do dono');
    for (const titulo of ['x', '', 'y'.repeat(81), 12]) assert.equal((await mara.patch(`${ROTA}/${id}`, { titulo })).status, 422, String(titulo));
    assert.equal((await mara.patch(`${ROTA}/${id}`, { titulo: 'Válido', extra: 1 })).status, 422);
    assert.equal((await mara.patch(`${ROTA}/00000000-0000-4000-8000-000000000000`, { titulo: 'Qualquer' })).status, 404);
  });

  test('apagar: só quem enviou (ou acesso total); apagar de novo dá 404; some da lista e do download', async () => {
    const id = (await subirPdf(mara)).json.apresentacao.id;
    assert.equal((await joao.apagar(`${ROTA}/${id}`)).status, 403);
    assert.equal((await mara.apagar(`${ROTA}/${id}`)).status, 200);
    assert.equal((await mara.apagar(`${ROTA}/${id}`)).status, 404);
    assert.equal((await mara.get(ROTA)).json.apresentacoes.some((x) => x.id === id), false);
    assert.equal((await mara.get(`${ROTA}/${id}/pdf`)).status, 404);
    const outro = (await subirPdf(mara)).json.apresentacao.id;
    assert.equal((await dono.apagar(`${ROTA}/${outro}`)).status, 200, 'acesso total apaga o de qualquer pessoa');
  });

  test('a biblioteca aceita no máximo 30 PDFs', async () => {
    const s2 = await subir({ limites: LIMITES_ABERTOS });
    try {
      const admin = await entrarComo(s2);
      const pdf = b64(await pdfDeTeste(1));
      for (let i = 1; i <= LIMITES_APRESENTACAO.quantidade; i += 1) assert.equal((await admin.post(ROTA, { nome: `Slide ${i}.pdf`, conteudo: pdf })).status, 201, `PDF ${i}`);
      const r = await admin.post(ROTA, { nome: 'Um a mais.pdf', conteudo: pdf });
      assert.equal(r.status, 422);
      assert.equal(r.json.codigo, 'LIMITE_APRESENTACOES');
      const primeiro = (await admin.get(ROTA)).json.apresentacoes.at(-1).id;
      assert.equal((await admin.apagar(`${ROTA}/${primeiro}`)).status, 200);
      assert.equal((await admin.post(ROTA, { nome: 'Agora cabe.pdf', conteudo: pdf })).status, 201, 'apagou um, cabe de novo');
    } finally {
      await s2.fechar();
    }
  });

  test('limite de envios por hora é POR PESSOA (a equipe toda sai pelo mesmo IP do escritório)', async () => {
    const s2 = await subir({ limites: { ...LIMITES_ABERTOS, apresentacoesEnvio: 2 } });
    try {
      const admin = await entrarComo(s2);
      await admin.post('/api/admin/equipe', { email: 'dois@exemplo.com', nome: 'Dois', papel: 'membro', funcao: 'atendente', permissoes: ['meet'] });
      const dois = await entrarComo(s2, 'dois@exemplo.com');
      const pdf = b64(await pdfDeTeste(1));
      const envia = (c) => c.post(ROTA, { nome: 'a.pdf', conteudo: pdf });
      assert.deepEqual([(await envia(admin)).status, (await envia(admin)).status, (await envia(admin)).status], [201, 201, 429]);
      assert.equal((await envia(dois)).status, 201, 'a outra pessoa não paga pelo limite do colega');
    } finally {
      await s2.fechar();
    }
  });
});

describe('palco da sala (WebSocket + página para o cliente)', () => {
  let s;
  let dono;
  let cookieDono;
  let sala;
  let sala2;
  let id; // apresentação de 5 páginas: "Segredo — página N"
  const abertos = [];
  before(async () => {
    s = await subir({ limites: LIMITES_ABERTOS });
    sala = await reservarSala(s);
    sala2 = await reservarSala(s, { hora: '15:00', email: 'dois@exemplo.com' }); // reservas antes de o relógio andar (só D+1 em diante)
    s.relogio.t = new Date(ABRE); // o relógio vai ANTES do login: a sessão dura 12 h e venceria se ele andasse depois
    dono = await entrarComo(s);
    cookieDono = dono.cookie();
    id = (await dono.post(ROTA, { nome: 'Plano Secreto.pdf', conteudo: b64(await pdfDeTeste(5, 'Segredo')) })).json.apresentacao.id;
  });
  after(async () => {
    for (const c of abertos) c.fechar();
    await s.fechar();
  });
  const entrarNaSala = async (nome, opcoes) => {
    const c = await entrar(s, sala, nome, opcoes);
    abertos.push(c);
    return c;
  };
  const paginaHttp = (n, sa = sala) => cliente(s.url).get(`/api/reuniao/${sa}/apresentacao/pagina/${n}`);
  const bytesDa = async (r) => Buffer.from(await r.resposta.arrayBuffer());

  test('o anfitrião apresenta: todos recebem o estado; o título (nome interno do arquivo) só chega à equipe', async () => {
    const host = await entrarNaSala('Beatriz', { cookie: cookieDono });
    const cliente1 = await entrarNaSala('Cliente');
    assert.equal(host.bemvindo.papel, 'anfitriao');
    assert.equal(host.bemvindo.apresentacao, null);
    assert.equal(cliente1.bemvindo.apresentacao, null);
    const doCliente = cliente1.proxima('apresentacao');
    host.enviar({ tipo: 'apresentar', id });
    const paraHost = await host.proxima('apresentacao');
    assert.deepEqual([paraHost.estado.pagina, paraHost.estado.total, paraHost.estado.titulo], [1, 5, 'Plano Secreto']);
    const paraCliente = await doCliente;
    assert.deepEqual(Object.keys(paraCliente.estado).sort(), ['pagina', 'total', 'versao'], 'o cliente não recebe o título nem o id');
    assert.deepEqual([paraCliente.estado.pagina, paraCliente.estado.total], [1, 5]);
    assert.equal(JSON.stringify(cliente1.msgs).includes('Plano Secreto'), false);
    assert.equal(JSON.stringify(cliente1.msgs).includes(id), false);
    host.fechar();
    cliente1.fechar();
    await pausa();
  });

  test('quem entra depois já vê a apresentação em andamento (anfitrião com título, cliente sem)', async () => {
    const host = await entrarNaSala('Beatriz', { cookie: cookieDono });
    host.enviar({ tipo: 'apresentar', id });
    await host.proxima('apresentacao');
    const tarde = await entrarNaSala('Cliente tardio');
    assert.deepEqual([tarde.bemvindo.apresentacao.pagina, tarde.bemvindo.apresentacao.total, 'titulo' in tarde.bemvindo.apresentacao], [1, 5, false]);
    const segundoHost = await entrarNaSala('Outro anfitrião', { cookie: cookieDono });
    assert.equal(segundoHost.bemvindo.apresentacao.titulo, 'Plano Secreto');
    host.fechar();
    tarde.fechar();
    segundoHost.fechar();
    await pausa();
  });

  test('REGRA CENTRAL: o cliente só consegue a página que está no palco, e em PDF de uma página só', async () => {
    const host = await entrarNaSala('Beatriz', { cookie: cookieDono });
    const convidado = await entrarNaSala('Cliente');
    host.enviar({ tipo: 'apresentar', id });
    await convidado.proxima('apresentacao');

    const atual = await paginaHttp(1);
    assert.equal(atual.status, 200);
    assert.equal(atual.headers.get('content-type'), 'application/pdf');
    assert.match(atual.headers.get('cache-control'), /no-store/);
    assert.equal(atual.headers.get('x-content-type-options'), 'nosniff');
    const bytes = await bytesDa(atual);
    assert.equal((await PDFDocument.load(bytes)).getPageCount(), 1, 'uma página só');
    assert.deepEqual(await textoDoPdf(bytes), ['Segredo — página 1'], 'e o texto é só o dela');

    for (const n of [2, 3, 4, 5]) {
      const r = await paginaHttp(n);
      assert.equal(r.status, 409, `página ${n} ainda não foi mostrada`);
      assert.equal(r.json.codigo, 'PAGINA_MUDOU');
    }

    const mudou = convidado.proxima('apresentacao');
    host.enviar({ tipo: 'pagina', n: 3 });
    assert.equal((await mudou).estado.pagina, 3);
    assert.deepEqual(await textoDoPdf(await bytesDa(await paginaHttp(3))), ['Segredo — página 3']);
    assert.equal((await paginaHttp(1)).status, 409, 'a anterior não vale mais');
    assert.equal((await paginaHttp(4)).status, 409, 'nem a próxima antes da hora');

    for (const lixo of ['0', '-1', 'abc', '1e3', '2.5', '99999', '%00', '01x']) assert.equal((await paginaHttp(lixo)).status, 404, `n=${lixo}`);
    host.fechar();
    convidado.fechar();
    await pausa();
  });

  test('só o anfitrião mexe no palco: o cliente recebe "sem-permissao" e nada muda', async () => {
    const host = await entrarNaSala('Beatriz', { cookie: cookieDono });
    const intruso = await entrarNaSala('Intruso');
    host.enviar({ tipo: 'apresentar', id });
    await intruso.proxima('apresentacao');
    for (const msg of [{ tipo: 'apresentar', id }, { tipo: 'pagina', n: 4 }, { tipo: 'parar-apresentacao' }]) {
      const antes = intruso.msgs.length;
      intruso.enviar(msg);
      const erro = await intruso.espera((m) => m.tipo === 'erro' && intruso.msgs.indexOf(m) >= antes);
      assert.equal(erro.codigo, 'sem-permissao', msg.tipo);
    }
    await pausa();
    assert.equal((await paginaHttp(1)).status, 200, 'continua na página 1');
    assert.equal(intruso.msgs.filter((m) => m.tipo === 'apresentacao').length, 1, 'ninguém recebeu mudança');
    host.fechar();
    intruso.fechar();
    await pausa();
  });

  test('passar de página: só 1 até o total; fora disso é recusado sem mexer no palco', async () => {
    const host = await entrarNaSala('Beatriz', { cookie: cookieDono });
    host.enviar({ tipo: 'apresentar', id });
    await host.proxima('apresentacao');
    const antes = host.msgs.length;
    host.enviar({ tipo: 'pagina', n: 6 });
    const erro = await host.espera((m) => m.tipo === 'erro' && host.msgs.indexOf(m) >= antes);
    assert.equal(erro.codigo, 'pagina-invalida');
    host.enviar({ tipo: 'pagina', n: 5 });
    assert.equal((await host.proxima('apresentacao')).estado.pagina, 5);
    host.enviar({ tipo: 'pagina', n: 5 }); // mesma página: não avisa ninguém de novo
    await pausa(120);
    assert.equal(host.msgs.filter((m) => m.tipo === 'apresentacao').length, 2);
    host.fechar();
    await pausa();
  });

  test('mensagens malformadas fecham a conexão (página 0, id que não é uuid, campo extra)', async () => {
    for (const msg of [{ tipo: 'pagina', n: 0 }, { tipo: 'pagina', n: 1001 }, { tipo: 'pagina', n: 1.5 }, { tipo: 'apresentar', id: 'nao-e-uuid' }, { tipo: 'apresentar', id, extra: 1 }, { tipo: 'parar-apresentacao', x: 1 }]) {
      const host = await entrarNaSala('Beatriz', { cookie: cookieDono });
      host.enviar(msg);
      assert.equal(await host.fechou, 4005, JSON.stringify(msg));
    }
  });

  test('PDF que não existe mais: o anfitrião recebe o aviso e a sala segue sem apresentação', async () => {
    const host = await entrarNaSala('Beatriz', { cookie: cookieDono });
    const antes = host.msgs.length;
    host.enviar({ tipo: 'apresentar', id: '00000000-0000-4000-8000-000000000000' });
    const erro = await host.espera((m) => m.tipo === 'erro' && host.msgs.indexOf(m) >= antes);
    assert.equal(erro.codigo, 'apresentacao-inexistente');
    assert.equal((await paginaHttp(1)).status, 404);
    host.fechar();
    await pausa();
  });

  test('comandos em seguida respeitam a ordem (apresentar e já passar de página)', async () => {
    const host = await entrarNaSala('Beatriz', { cookie: cookieDono });
    host.enviar({ tipo: 'apresentar', id, pagina: 2 });
    host.enviar({ tipo: 'pagina', n: 4 });
    await host.espera((m) => m.tipo === 'apresentacao' && m.estado?.pagina === 4);
    assert.equal((await paginaHttp(4)).status, 200);
    host.fechar();
    await pausa();
  });

  test('apresentar em sequência rápida é segurado ("ritmo")', async () => {
    const host = await entrarNaSala('Beatriz', { cookie: cookieDono });
    host.enviar({ tipo: 'apresentar', id });
    host.enviar({ tipo: 'apresentar', id });
    const erro = await host.espera((m) => m.tipo === 'erro');
    assert.equal(erro.codigo, 'ritmo');
    host.fechar();
    await pausa();
  });

  test('parar: todos recebem estado nulo e a página deixa de ser servida', async () => {
    const host = await entrarNaSala('Beatriz', { cookie: cookieDono });
    const convidado = await entrarNaSala('Cliente');
    host.enviar({ tipo: 'apresentar', id });
    await convidado.proxima('apresentacao');
    const fim = convidado.proxima('apresentacao');
    host.enviar({ tipo: 'parar-apresentacao' });
    assert.equal((await fim).estado, null);
    await host.espera((m) => m.tipo === 'apresentacao' && m.estado === null);
    const r = await paginaHttp(1);
    assert.deepEqual([r.status, r.json.codigo], [404, 'SEM_APRESENTACAO']);
    host.fechar();
    convidado.fechar();
    await pausa();
  });

  test('o anfitrião sai: o palco fecha para quem ficou; quem volta a apresentar recomeça', async () => {
    const host = await entrarNaSala('Beatriz', { cookie: cookieDono });
    const convidado = await entrarNaSala('Cliente');
    host.enviar({ tipo: 'apresentar', id });
    await convidado.proxima('apresentacao');
    const fim = convidado.proxima('apresentacao');
    host.fechar();
    assert.equal((await fim).estado, null);
    assert.equal((await paginaHttp(1)).status, 404);
    const volta = await entrarNaSala('Beatriz', { cookie: cookieDono });
    assert.equal(volta.bemvindo.apresentacao, null);
    volta.fechar();
    convidado.fechar();
    await pausa();
  });

  test('sala vazia: nada fica na memória (quem entra depois não vê apresentação)', async () => {
    const host = await entrarNaSala('Beatriz', { cookie: cookieDono });
    host.enviar({ tipo: 'apresentar', id });
    await host.proxima('apresentacao');
    host.fechar();
    await pausa(150);
    assert.equal(s.servicos.apresentacoes.estado(sala), null);
    const novo = await entrarNaSala('Cliente');
    assert.equal(novo.bemvindo.apresentacao, null);
    novo.fechar();
    await pausa();
  });

  test('apresentação em uso não pode ser apagada; depois de parar, pode', async () => {
    const outro = (await dono.post(ROTA, { nome: 'Em uso.pdf', conteudo: b64(await pdfDeTeste(2)) })).json.apresentacao.id;
    const host = await entrarNaSala('Beatriz', { cookie: cookieDono });
    host.enviar({ tipo: 'apresentar', id: outro });
    await host.proxima('apresentacao');
    assert.equal((await dono.get(ROTA)).json.apresentacoes.find((x) => x.id === outro).emUso, true);
    const r = await dono.apagar(`${ROTA}/${outro}`);
    assert.deepEqual([r.status, r.json.codigo], [409, 'EM_USO']);
    host.enviar({ tipo: 'parar-apresentacao' });
    await host.espera((m) => m.tipo === 'apresentacao' && m.estado === null);
    assert.equal((await dono.apagar(`${ROTA}/${outro}`)).status, 200);
    host.fechar();
    await pausa();
  });

  test('anfitriã com permissão só de Reuniões também apresenta; palco de uma sala não aparece em outra', async () => {
    await dono.post('/api/admin/equipe', { email: 'rita2@exemplo.com', nome: 'Rita', papel: 'membro', funcao: 'atendente', permissoes: ['reunioes'] });
    const rita = await entrarComo(s, 'rita2@exemplo.com');
    const host = await entrarNaSala('Rita', { cookie: rita.cookie() });
    assert.equal(host.bemvindo.papel, 'anfitriao');
    host.enviar({ tipo: 'apresentar', id });
    await host.proxima('apresentacao');
    assert.equal((await paginaHttp(1, sala2)).status, 404, 'a outra sala não tem apresentação');
    const naOutra = await entrar(s, sala2, 'Cliente 2');
    abertos.push(naOutra);
    assert.equal(naOutra.bemvindo.apresentacao, null);
    host.fechar();
    await pausa();
  });

  test('sala que não existe, token fora do formato, sala cancelada ou fechada: a página não é servida', async () => {
    const host = await entrarNaSala('Beatriz', { cookie: cookieDono });
    host.enviar({ tipo: 'apresentar', id });
    await host.proxima('apresentacao');
    assert.equal((await paginaHttp(1, 'a'.repeat(43))).status, 404);
    assert.equal((await paginaHttp(1, 'curto')).status, 404);
    assert.equal((await paginaHttp(1)).status, 200);
    s.relogio.t = new Date('2026-12-11T20:30:00Z'); // passou do fim + 60 min
    assert.equal((await paginaHttp(1)).status, 404, 'sala encerrada');
    s.relogio.t = new Date(ABRE);
    host.fechar();
    await pausa();
  });
});
