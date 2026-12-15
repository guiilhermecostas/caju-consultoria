// Contrato digital de ponta a ponta: HTTP real, sessão real, banco e e-mail em memória, relógio controlado.
// Anexar → enviar por e-mail → o cliente abre o link, lê, se identifica e assina → cópia assinada → tudo isso com as travas de segurança.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { cliente, entrarComo, subir } from './ajuda.js';
import { b64, dadosDeAssinatura, jpegDeTeste, linkDoEmail, pdfDeTeste, pngDeTeste, tokenDoLink } from './contrato-ajuda.js';

const ID_FALSO = '00000000-0000-4000-8000-000000000000';
const DIA = 86_400_000;
const sha = (b) => createHash('sha256').update(b).digest('hex');
const cabecalhoJson = (s) => ({ Origin: s.url });

describe('contrato digital (HTTP)', () => {
  let s;
  let dono;
  let membro;
  let publico;
  let lead;
  let original;
  const rota = (c = '') => `/api/admin/crm/contratos${c}`;

  before(async () => {
    s = await subir();
    dono = await entrarComo(s);
    publico = cliente(s.url);
    await dono.post('/api/admin/equipe', { email: 'closer@exemplo.com', nome: 'Caio Closer', papel: 'membro', funcao: 'closer', permissoes: ['crm'] });
    membro = await entrarComo(s, 'closer@exemplo.com');
    lead = (await dono.post('/api/admin/crm/leads', { nome: 'Padaria <b>Pão</b> Quente', whatsapp: '5511988887777', categoria: 'Padaria' })).json.lead;
    original = await pdfDeTeste(3);
  });
  after(() => s.fechar());

  const leadDe = new Map(); // contrato → cliente (cada contrato dos testes pode estar num cliente diferente)
  const anexar = async (c = dono, pdf = original, nome = 'Contrato Padaria.pdf', leadId = lead.id) => {
    const r = await c.post(`/api/admin/crm/leads/${leadId}/contratos`, { nome, conteudo: b64(pdf) });
    if (r.status === 201) leadDe.set(r.json.contrato.id, leadId);
    return r;
  };
  const listar = async (c = dono, leadId = lead.id) => (await c.get(`/api/admin/crm/leads/${leadId}/contratos`)).json;
  const contratoDe = async (id, c = dono) => (await listar(c, leadDe.get(id) ?? lead.id)).contratos.find((x) => x.id === id);
  /** Anexa e envia; devolve o id, o link e o token (ainda não assinou). */
  let contador = 0;
  async function enviado(para = 'maria@padaria.com', leadId = null) {
    // cada contrato nasce num cliente novo (o limite de 10 por cliente tem teste próprio)
    leadId ??= (await dono.post('/api/admin/crm/leads', { nome: `Padaria <b>Pão</b> Quente ${++contador}`, whatsapp: `55119${String(70000000 + contador).padStart(8, '0')}` })).json.lead.id;
    const novo = await anexar(dono, original, 'Contrato Padaria.pdf', leadId);
    assert.equal(novo.status, 201, JSON.stringify(novo.json));
    const id = novo.json.contrato.id;
    const r = await dono.post(rota(`/${id}/enviar`), { email: para });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const link = linkDoEmail(s.mailer, para);
    return { id, leadId, link, token: tokenDoLink(link), r };
  }
  const assinarCom = (token, extra, c = publico) => c.post(`/api/contrato/${token}/assinar`, dadosDeAssinatura(extra));

  test('sem sessão: 401 em tudo do painel; sem a área CRM: 403', async () => {
    const sem = cliente(s.url);
    for (const [m, c, corpo] of [['get', rota('/configuracao')], ['get', `/api/admin/crm/leads/${lead.id}/contratos`], ['post', `/api/admin/crm/leads/${lead.id}/contratos`, { nome: 'a.pdf', conteudo: 'AAAA' }], ['post', rota(`/${ID_FALSO}/enviar`), { email: 'a@b.com' }], ['get', rota(`/${ID_FALSO}/pdf`)], ['get', rota(`/${ID_FALSO}/provas/selfie`)], ['delete', rota(`/${ID_FALSO}`)]]) {
      const r = m === 'get' ? await sem.get(c) : m === 'delete' ? await sem.apagar(c) : await sem.post(c, corpo);
      assert.equal(r.status, 401, `${m} ${c}`);
    }
    await dono.post('/api/admin/equipe', { email: 'so-reunioes@exemplo.com', nome: 'Rita', papel: 'membro', funcao: 'atendente', permissoes: ['reunioes'] });
    const rita = await entrarComo(s, 'so-reunioes@exemplo.com');
    assert.equal((await rita.get(`/api/admin/crm/leads/${lead.id}/contratos`)).status, 403);
    assert.equal((await rita.get(rota('/configuracao'))).status, 403);
    assert.equal((await anexar(rita)).status, 403);
  });

  test('sem a assinatura da Caju cadastrada não dá para anexar contrato (409 explicando)', async () => {
    const r = await anexar();
    assert.equal(r.status, 409);
    assert.equal(r.json.codigo, 'SEM_ASSINATURA_DA_CAJU');
    assert.deepEqual((await dono.get(rota('/configuracao'))).json, { configurada: false });
  });

  test('assinatura da Caju: só dono/acesso total; recusa o que não é PNG, PNG enorme e PNG vazio; os outros só sabem que existe', async () => {
    const corpo = { nome: 'Beatriz Morelli', cargo: 'Sócia-administradora', assinatura: b64(pngDeTeste(400, 120)) };
    assert.equal((await membro.put(rota('/configuracao'), corpo)).status, 403, 'closer não cadastra');
    assert.equal((await dono.put(rota('/configuracao'), { ...corpo, assinatura: b64('isto não é uma imagem png de verdade, só texto') })).status, 422);
    const bomba = pngDeTeste(40, 10); // cabeçalho dizendo 20000 x 20000: descompactar isso derrubaria o servidor
    bomba.writeUInt32BE(20000, 16);
    bomba.writeUInt32BE(20000, 20);
    assert.equal((await dono.put(rota('/configuracao'), { ...corpo, assinatura: b64(bomba) })).status, 422, 'PNG-bomba');
    assert.equal((await dono.put(rota('/configuracao'), { ...corpo, nome: 'B' })).status, 422);
    assert.equal((await dono.put(rota('/configuracao'), { ...corpo, extra: 1 })).status, 422, 'campo desconhecido');
    const ok = await dono.put(rota('/configuracao'), corpo);
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.deepEqual([ok.json.configurada, ok.json.nome, ok.json.cargo], [true, 'Beatriz Morelli', 'Sócia-administradora']);
    assert.match(ok.json.assinatura, /^data:image\/png;base64,/);
    assert.deepEqual((await membro.get(rota('/configuracao'))).json, { configurada: true, nome: 'Beatriz Morelli', cargo: 'Sócia-administradora' }, 'sem a imagem para quem não é gestor');
  });

  test('anexar: só PDF de verdade; vai para o histórico do cliente; nasce rascunho com a assinatura da Caju', async () => {
    assert.equal((await anexar(dono, Buffer.from('texto qualquer'), 'contrato.pdf')).status, 422, 'conteúdo não é PDF');
    assert.equal((await anexar(dono, original, 'contrato.docx')).status, 422, 'extensão errada');
    assert.equal((await anexar(dono, original, '../../etc/passwd')).status, 422);
    assert.equal((await dono.post(`/api/admin/crm/leads/${lead.id}/contratos`, { nome: 'a.pdf', conteudo: 'não é base64!' })).status, 422);
    assert.equal((await anexar(dono, original, 'a.pdf', ID_FALSO)).status, 404);
    assert.equal((await dono.post(`/api/admin/crm/leads/${lead.id}/contratos`, { nome: 'a.pdf' })).status, 422);
    const r = await anexar(dono, original, 'Contrato Padaria.pdf');
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const c = r.json.contrato;
    assert.deepEqual([c.status, c.nome, c.paginas, c.sha256, c.cajuNome, c.cajuCargo, c.envios, c.signatario], ['rascunho', 'Contrato Padaria.pdf', 3, sha(original), 'Beatriz Morelli', 'Sócia-administradora', 0, null]);
    assert.match(c.codigo, /^CJ-[0-9A-F]{8}$/);
    const detalhe = (await dono.get(`/api/admin/crm/leads/${lead.id}`)).json;
    assert.ok(detalhe.lead.historico.some((h) => /Anexou o contrato “Contrato Padaria.pdf”/.test(h.texto)));
    assert.deepEqual(detalhe.contratos.map((x) => x.status), ['rascunho'], 'o cartão do cliente traz o selo da aba');
    for (const chave of Object.keys(c)) assert.doesNotMatch(chave, /pdf$|token|hash/i);
  });

  test('PDF acima do limite e PDF protegido/quebrado são recusados com motivo em português', async () => {
    const grande = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(6 * 1024 * 1024 + 10)]);
    const r = await anexar(dono, grande, 'grande.pdf');
    assert.equal(r.status, 422);
    assert.match(r.json.mensagem, /limite/);
    const quebrado = await anexar(dono, Buffer.from('%PDF-1.4\nlixo sem estrutura'), 'quebrado.pdf');
    assert.equal(quebrado.status, 422);
    assert.match(quebrado.json.mensagem, /Não consegui ler/);
  });

  test('enviar: e-mail inválido 422; sai o e-mail com link único; o histórico anota; o painel mostra "enviado"', async () => {
    const lista = (await listar()).contratos;
    const id = lista.find((c) => c.status === 'rascunho').id;
    assert.equal((await dono.post(rota(`/${id}/enviar`), { email: 'nao-e-email' })).status, 422);
    assert.equal((await dono.post(rota(`/${id}/enviar`), { email: 'x@whatsapp.invalid' })).status, 422, 'endereço falso do robô');
    assert.equal((await dono.post(rota(`/${id}/enviar`), {})).status, 422);
    assert.equal((await dono.post(rota(`/${ID_FALSO}/enviar`), { email: 'a@b.com' })).status, 404);
    s.mailer.enviados.length = 0;
    const r = await dono.post(rota(`/${id}/enviar`), { email: 'Maria@Padaria.com' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.match(r.json.link, /\/assinar\/[\w-]{43}$/);
    assert.equal(r.json.contrato.status, 'enviado');
    assert.equal(r.json.contrato.enviadoPara, 'maria@padaria.com', 'em minúsculas');
    const email = s.mailer.enviados.find((m) => m.para === 'maria@padaria.com');
    assert.ok(email, 'e-mail enviado');
    assert.match(email.assunto, /Contrato para assinatura/);
    assert.match(email.texto, /\/assinar\/[\w-]{43}/);
    assert.match(email.html, /Padaria &lt;b&gt;Pão&lt;\/b&gt; Quente/, 'o nome da empresa entra escapado no HTML');
    assert.doesNotMatch(email.html, /<b>Pão<\/b>/);
    const c = await contratoDe(id);
    assert.deepEqual([c.status, c.envios, c.abertoEm], ['enviado', 1, null]);
    assert.ok(c.expiraEm > new Date(s.relogio.t).toISOString());
    assert.ok((await dono.get(`/api/admin/crm/leads/${lead.id}`)).json.lead.historico.some((h) => /Enviou o contrato .* para maria@padaria.com/.test(h.texto)));
  });

  test('e-mail que falha no PRIMEIRO envio: 502 e o contrato continua rascunho (sem link solto)', async () => {
    const novo = (await anexar()).json.contrato;
    s.mailer.falhar = true;
    const r = await dono.post(rota(`/${novo.id}/enviar`), { email: 'falha@padaria.com' });
    s.mailer.falhar = false;
    assert.equal(r.status, 502);
    assert.equal(r.json.codigo, 'EMAIL_FALHOU');
    assert.equal((await contratoDe(novo.id)).status, 'rascunho');
    assert.equal((await contratoDe(novo.id)).enviadoPara, null);
    assert.equal((await dono.post(rota(`/${novo.id}/enviar`), { email: 'falha@padaria.com' })).status, 200, 'e dá para tentar de novo');
  });

  test('o cliente abre o link: vê só o que precisa (e-mail mascarado), a primeira abertura fica na trilha; link ruim é sempre o mesmo 404', async () => {
    const { id, token } = await enviado('abre@padaria.com');
    const r = await publico.get(`/api/contrato/${token}`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([r.json.estado, r.json.email, r.json.arquivo, r.json.paginas, r.json.caju.nome], ['pendente', 'a***@padaria.com', 'Contrato Padaria.pdf', 3, 'Beatriz Morelli']);
    assert.match(r.json.empresa, /^Padaria <b>Pão<\/b> Quente \d+$/, 'o nome vai como texto (a página o mostra por textContent)');
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
    assert.match(r.headers.get('cache-control'), /no-store/);
    assert.match(r.headers.get('x-robots-tag'), /noindex/);
    assert.equal(r.setCookie.length, 0, 'a página pública nunca cria sessão');
    const texto = JSON.stringify(r.json);
    assert.doesNotMatch(texto, /abre@padaria|sha256|enviadoPara|"id"/, 'nada além do necessário');
    await publico.get(`/api/contrato/${token}`);
    const aberturas = (await contratoDe(id)).eventos.filter((e) => e.tipo === 'aberto');
    assert.equal(aberturas.length, 1, 'só a primeira abertura entra na trilha');
    assert.ok((await contratoDe(id)).abertoEm);
    for (const ruim of ['a'.repeat(43), 'curto', `${'a'.repeat(42)}%2F`, 'a'.repeat(44), '..%2F..%2Fadmin']) {
      const x = await publico.get(`/api/contrato/${ruim}`);
      assert.equal(x.status, 404, ruim);
      assert.equal(x.json.codigo, 'LINK_INVALIDO');
    }
  });

  test('o PDF do link traz o contrato + a folha com a assinatura da Caju; sem cache, baixa como arquivo, sem script', async () => {
    const { token } = await enviado('pdf@padaria.com');
    const r = await publico.get(`/api/contrato/${token}/pdf`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/pdf');
    assert.match(r.headers.get('content-disposition'), /^attachment/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.match(r.headers.get('content-security-policy'), /default-src 'none'; sandbox/);
    assert.match(r.headers.get('cache-control'), /no-store/);
    const bytes = Buffer.from(await r.resposta.arrayBuffer());
    assert.equal((await PDFDocument.load(bytes, { updateMetadata: false })).getPageCount(), 4, '3 páginas do contrato + a folha');
    assert.equal((await publico.get(`/api/contrato/${'b'.repeat(43)}/pdf`)).status, 404);
  });

  test('ASSINAR: validações do servidor (nome, CPF, aceite, consentimento, fotos, assinatura, campo extra)', async () => {
    const { token } = await enviado('valida@padaria.com');
    const recusa = async (extra, campo) => {
      const r = await assinarCom(token, extra);
      assert.equal(r.status, 422, `${campo}: ${JSON.stringify(r.json).slice(0, 200)}`);
      if (campo) assert.ok(r.json.campos?.[campo], `campo ${campo} apontado: ${JSON.stringify(r.json.campos)}`);
    };
    await recusa({ nome: 'Maria' }, 'nome');
    await recusa({ nome: 'Maria <script>alert(1)</script>' }, 'nome');
    await recusa({ cpf: '529.982.247-24' }, 'cpf');
    await recusa({ cpf: '111.111.111-11' }, 'cpf');
    await recusa({ cargo: 'presidente-do-mundo' }, 'cargo');
    await recusa({ aceite: false }, 'aceite');
    await recusa({ consentimento: false }, 'consentimento');
    await recusa({ rgFrente: b64('isto não é uma foto de jeito nenhum'.repeat(200)) }, 'rgFrente');
    await recusa({ rgVerso: b64(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(1_400_000)])) }, 'rgVerso');
    await recusa({ selfie: '' }, 'selfie');
    await recusa({ assinatura: b64(jpegDeTeste()) }, 'assinatura');
    await recusa({ assinatura: b64(pngDeTeste(3000, 40)) }, 'assinatura');
    await recusa({ campoNovo: 'x' });
    assert.equal((await publico.get(`/api/contrato/${token}`)).json.estado, 'pendente', 'nada disso assinou');
  });

  test('ASSINAR: sucesso. Fica "assinado" com os dados, o PDF final tem a folha completa, as provas ficam CIFRADAS e o histórico mascara o CPF', async () => {
    const { id, leadId, token } = await enviado('assina@padaria.com');
    s.mailer.enviados.length = 0;
    const dados = dadosDeAssinatura();
    const r = await publico.post(`/api/contrato/${token}/assinar`, dados);
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.deepEqual([r.json.ok, typeof r.json.assinadoEm, r.json.codigo], [true, 'string', `CJ-${id.replace(/-/g, '').slice(0, 8).toUpperCase()}`]);

    const c = await contratoDe(id);
    assert.deepEqual([c.status, c.signatario.nome, c.signatario.cpf, c.signatario.cargo], ['assinado', 'Maria Aparecida da Silva', '529.982.247-25', 'Sócio(a) administrador(a)']);
    assert.ok(c.sha256Assinado && c.sha256Assinado !== c.sha256);
    assert.match(c.signatario.ip, /127\.0\.0\.1/, 'o gestor vê o IP');
    assert.equal(c.eventos.map((e) => e.tipo).filter((t) => ['criado', 'enviado', 'aberto', 'assinado'].includes(t)).join(), 'criado,enviado,assinado');
    const visto = await contratoDe(id, membro);
    assert.equal(visto.signatario.cpf, '***.982.247-**', 'quem não é gestor vê o CPF mascarado');
    assert.equal(visto.signatario.ip, null);

    // PDF final = contrato + folha, entregue por e-mail ao cliente e à equipe
    const aoCliente = s.mailer.enviados.find((m) => m.para === 'assina@padaria.com');
    assert.match(aoCliente.assunto, /Contrato assinado/);
    assert.match(aoCliente.anexos[0].filename, /\(assinado\)\.pdf$/);
    const anexo = Buffer.from(aoCliente.anexos[0].content, 'base64');
    assert.equal((await PDFDocument.load(anexo, { updateMetadata: false })).getPageCount(), 4);
    assert.equal(sha(anexo), c.sha256Assinado, 'o hash guardado é o do arquivo enviado');
    assert.ok(s.mailer.enviados.some((m) => m.para === 'admin@exemplo.com' && /Contrato assinado/.test(m.assunto)), 'a equipe é avisada');
    const aviso = s.mailer.enviados.find((m) => m.para === 'admin@exemplo.com' && /Contrato assinado/.test(m.assunto));
    assert.doesNotMatch(aviso.texto + aviso.html, /529\.982\.247-25|52998224725/, 'o aviso à equipe só leva o CPF mascarado');

    // histórico do cliente: CPF mascarado
    const hist = (await dono.get(`/api/admin/crm/leads/${leadId}`)).json.lead.historico.map((h) => h.texto).join('\n');
    assert.match(hist, /assinado por Maria Aparecida da Silva \(CPF \*\*\*\.982\.247-\*\*\)/);
    assert.doesNotMatch(hist, /529\.982\.247-25|52998224725/);

    // provas: o dono abre as fotos idênticas às enviadas; no banco ficam cifradas
    for (const [qual, campo, mime] of [['rg-frente', 'rgFrente', 'image/jpeg'], ['rg-verso', 'rgVerso', 'image/jpeg'], ['selfie', 'selfie', 'image/jpeg'], ['assinatura', 'assinatura', 'image/png']]) {
      const p = await dono.get(rota(`/${id}/provas/${qual}`));
      assert.equal(p.status, 200, qual);
      assert.equal(p.headers.get('content-type'), mime);
      assert.equal(p.headers.get('x-content-type-options'), 'nosniff');
      assert.match(p.headers.get('cache-control'), /no-store/);
      assert.equal(Buffer.compare(Buffer.from(await p.resposta.arrayBuffer()), Buffer.from(dados[campo], 'base64')), 0, `${qual} volta igual`);
    }
    const guardado = await s.repo.obterProvasContrato(id);
    for (const texto of Object.values(guardado).filter((v) => typeof v === 'string' && v.length > 40)) {
      assert.match(texto, /^v1\./, 'cifrado');
      assert.ok(!texto.includes(dados.selfie.slice(0, 60)), 'a foto não está em claro no banco');
    }
    assert.equal((await dono.get(rota(`/${id}/provas/selfie`))).status, 200);
    const trilha = (await contratoDe(id)).eventos.filter((e) => e.tipo === 'provas-vistas');
    assert.ok(trilha.length >= 4, 'cada abertura de documento fica na trilha');
  });

  test('só dono/acesso total abre RG e selfie; qualidade de prova desconhecida 422; contrato sem assinatura 404', async () => {
    const { id, token } = await enviado('provas@padaria.com');
    assert.equal((await dono.get(rota(`/${id}/provas/selfie`))).status, 404, 'antes de assinar não há prova');
    assert.equal((await assinarCom(token)).status, 201);
    assert.equal((await membro.get(rota(`/${id}/provas/selfie`))).status, 403, 'closer não vê RG nem selfie');
    assert.equal((await dono.get(rota(`/${id}/provas/cnh`))).status, 422);
    assert.equal((await dono.get(rota(`/${ID_FALSO}/provas/selfie`))).status, 404);
  });

  test('UMA assinatura só: a segunda tentativa recebe 409, mesmo com as duas ao mesmo tempo', async () => {
    const um = await enviado('uma-vez@padaria.com');
    const [a, b] = await Promise.all([assinarCom(um.token), assinarCom(um.token, { nome: 'Outra Pessoa Qualquer', cpf: '111.444.777-35' })]);
    assert.deepEqual([a.status, b.status].sort(), [201, 409]);
    const perdedor = a.status === 409 ? a : b;
    assert.equal(perdedor.json.codigo, 'JA_ASSINADO');
    const depois = await assinarCom(um.token);
    assert.equal(depois.status, 409);
    assert.equal(depois.json.codigo, 'JA_ASSINADO');
    const c = await contratoDe(um.id);
    assert.equal(c.eventos.filter((e) => e.tipo === 'assinado').length, 1);
  });

  test('depois de assinado: o link só baixa a cópia (por 7 dias); não reenvia, não cancela, não apaga', async () => {
    const { id, token } = await enviado('depois@padaria.com');
    assert.equal((await assinarCom(token)).status, 201);
    const aberto = await publico.get(`/api/contrato/${token}`);
    assert.deepEqual([aberto.status, aberto.json.estado, aberto.json.signatario], [200, 'assinado', 'Maria Aparecida da Silva']);
    assert.equal(aberto.json.email, undefined);
    const pdf = await publico.get(`/api/contrato/${token}/pdf`);
    assert.equal(sha(Buffer.from(await pdf.resposta.arrayBuffer())), (await contratoDe(id)).sha256Assinado, 'o cliente baixa exatamente o PDF assinado');
    for (const r of [await dono.post(rota(`/${id}/enviar`), { email: 'outro@x.com' }), await dono.post(rota(`/${id}/cancelar`)), await dono.apagar(rota(`/${id}`))]) assert.equal(r.status, 409);
    s.avancar(8 * DIA);
    const fora = await publico.get(`/api/contrato/${token}`);
    assert.equal(fora.status, 410);
    assert.equal(fora.json.codigo, 'LINK_EXPIRADO');
    assert.equal((await publico.get(`/api/contrato/${token}/pdf`)).status, 410);
    dono = await entrarComo(s); // a sessão de 12 h do painel também venceu (e foi apagada) com a viagem no tempo: entra de novo
    assert.equal((await contratoDe(id)).status, 'assinado', 'o contrato continua assinado, só o link venceu');
    assert.equal((await dono.get(rota(`/${id}/pdf`))).status, 200, 'a equipe baixa sempre');
    s.avancar(-8 * DIA);
  });

  test('prazo de 14 dias: depois dele o link não abre nem assina; o painel mostra "expirado"; reenviar dá um link novo', async () => {
    const { id, token } = await enviado('prazo@padaria.com');
    s.avancar(15 * DIA);
    assert.equal((await publico.get(`/api/contrato/${token}`)).status, 410);
    const r = await assinarCom(token);
    assert.equal(r.status, 410);
    assert.equal(r.json.codigo, 'LINK_EXPIRADO');
    dono = await entrarComo(s); // a sessão de 12 h do painel também venceu (e foi apagada) com a viagem no tempo: entra de novo
    assert.equal((await contratoDe(id)).status, 'expirado');
    const re = await dono.post(rota(`/${id}/enviar`), { email: 'prazo@padaria.com' });
    assert.equal(re.status, 200);
    const novo = tokenDoLink(linkDoEmail(s.mailer, 'prazo@padaria.com'));
    assert.notEqual(novo, token);
    assert.equal((await publico.get(`/api/contrato/${novo}`)).status, 200);
    assert.equal((await publico.get(`/api/contrato/${token}`)).status, 404, 'o link velho morreu junto com o reenvio');
    s.avancar(-15 * DIA);
  });

  test('reenviar para OUTRO e-mail: o link antigo morre, o novo funciona, o contador sobe e o histórico anota', async () => {
    const { id, leadId, token } = await enviado('primeiro@padaria.com');
    const r = await dono.post(rota(`/${id}/enviar`), { email: 'segundo@padaria.com' });
    assert.equal(r.status, 200);
    assert.equal(r.json.contrato.envios, 2);
    const novo = tokenDoLink(linkDoEmail(s.mailer, 'segundo@padaria.com'));
    assert.equal((await publico.get(`/api/contrato/${token}`)).status, 404, 'link do primeiro e-mail não vale mais');
    assert.equal((await assinarCom(token)).status, 404);
    assert.equal((await publico.get(`/api/contrato/${novo}`)).json.email, 's******@padaria.com');
    assert.equal((await assinarCom(novo)).status, 201);
    assert.equal((await contratoDe(id)).enviadoPara, 'segundo@padaria.com');
    assert.ok((await dono.get(`/api/admin/crm/leads/${leadId}`)).json.lead.historico.some((h) => /Reenviou o contrato .* para segundo@padaria.com/.test(h.texto)));
  });

  test('cancelar: o link morre; o contrato pode ser apagado; enviar de novo não vale; só quem anexou (ou gestor) mexe', async () => {
    membro = await entrarComo(s, 'closer@exemplo.com'); // as viagens no tempo dos testes acima apagaram a sessão antiga
    const { id, token } = await enviado('cancela@padaria.com');
    assert.equal((await membro.post(rota(`/${id}/cancelar`))).status, 403, 'closer não cancela contrato de outra pessoa');
    assert.equal((await membro.apagar(rota(`/${id}`))).status, 403);
    assert.equal((await dono.post(rota(`/${id}/cancelar`))).status, 200);
    assert.equal((await publico.get(`/api/contrato/${token}`)).status, 404);
    assert.equal((await contratoDe(id)).status, 'cancelado');
    assert.equal((await dono.post(rota(`/${id}/enviar`), { email: 'a@b.com' })).status, 409);
    assert.equal((await dono.post(rota(`/${id}/cancelar`))).status, 409, 'já cancelado');
    assert.equal((await dono.apagar(rota(`/${id}`))).status, 200);
    assert.equal(await contratoDe(id), undefined);
    const rascunho = (await anexar(membro)).json.contrato;
    assert.equal((await membro.apagar(rota(`/${rascunho.id}`))).status, 200, 'quem anexou apaga o próprio rascunho');
    const enviadoNaoApaga = await enviado('naoapaga@padaria.com');
    assert.equal((await dono.apagar(rota(`/${enviadoNaoApaga.id}`))).status, 409, 'enviado precisa ser cancelado antes');
  });

  test('baixar (painel): assinado sai o PDF final; "original" devolve o anexado; rascunho devolve o anexado; vira evento', async () => {
    const { id, token } = await enviado('baixa@padaria.com');
    const antes = await dono.get(rota(`/${id}/pdf`));
    assert.equal(sha(Buffer.from(await antes.resposta.arrayBuffer())), sha(original), 'sem assinatura: o arquivo anexado');
    await assinarCom(token);
    const depois = await dono.get(rota(`/${id}/pdf`));
    assert.equal(depois.status, 200);
    assert.match(depois.headers.get('content-disposition'), /^attachment/);
    assert.match(decodeURIComponent(depois.headers.get('content-disposition')), /\(assinado\)\.pdf/);
    assert.equal(depois.headers.get('content-type'), 'application/pdf');
    assert.equal(sha(Buffer.from(await depois.resposta.arrayBuffer())), (await contratoDe(id)).sha256Assinado);
    const orig = await dono.get(rota(`/${id}/pdf?tipo=original`));
    assert.equal(sha(Buffer.from(await orig.resposta.arrayBuffer())), sha(original));
    assert.equal((await dono.get(rota(`/${id}/pdf?tipo=lixo`))).status, 422);
    assert.ok((await contratoDe(id)).eventos.filter((e) => e.tipo === 'baixado').length >= 2);
  });

  test('cópia assinada por e-mail para outro endereço: com o PDF anexo; só depois de assinar; com teto', async () => {
    const { id, token } = await enviado('copia@padaria.com');
    assert.equal((await dono.post(rota(`/${id}/copia`), { email: 'fin@padaria.com' })).status, 409, 'ainda não assinou');
    await assinarCom(token);
    s.mailer.enviados.length = 0;
    assert.equal((await dono.post(rota(`/${id}/copia`), { email: 'nao-e-email' })).status, 422);
    const r = await dono.post(rota(`/${id}/copia`), { email: 'Financeiro@Padaria.com' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const m = s.mailer.enviados.find((x) => x.para === 'financeiro@padaria.com');
    assert.match(m.assunto, /Cópia do contrato assinado/);
    assert.equal(sha(Buffer.from(m.anexos[0].content, 'base64')), (await contratoDe(id)).sha256Assinado);
    assert.equal((await contratoDe(id)).copias, 1);
    s.mailer.falhar = true;
    assert.equal((await dono.post(rota(`/${id}/copia`), { email: 'fin2@padaria.com' })).status, 502);
    s.mailer.falhar = false;
    assert.equal((await contratoDe(id)).copias, 1, 'a cópia que não saiu não gasta o teto');
    for (let i = 0; i < 19; i += 1) assert.equal((await dono.post(rota(`/${id}/copia`), { email: `x${i}@padaria.com` })).status, 200);
    assert.equal((await dono.post(rota(`/${id}/copia`), { email: 'a@padaria.com' })).status, 429, 'passou do teto de cópias');
  });

  test('e-mail depois da assinatura que falha NUNCA desfaz a assinatura', async () => {
    const { id, token } = await enviado('email-cai@padaria.com');
    s.mailer.falhar = true;
    const r = await assinarCom(token);
    s.mailer.falhar = false;
    assert.equal(r.status, 201, 'a assinatura vale mesmo com o e-mail fora do ar');
    assert.equal((await contratoDe(id)).status, 'assinado');
  });

  test('cliente com contrato ASSINADO não pode ser apagado (409); sem contrato assinado, apaga e leva os contratos', async () => {
    const comAssinado = (await dono.post('/api/admin/crm/leads', { nome: 'Cliente Assinado', whatsapp: '5511911110001' })).json.lead;
    const { token } = await enviado('travado@padaria.com', comAssinado.id);
    await assinarCom(token);
    const r = await dono.apagar(`/api/admin/crm/leads/${comAssinado.id}`);
    assert.equal(r.status, 409);
    assert.equal(r.json.codigo, 'CONTRATO_ASSINADO');
    const simples = (await dono.post('/api/admin/crm/leads', { nome: 'Cliente Rascunho', whatsapp: '5511911110002' })).json.lead;
    const rascunho = (await anexar(dono, original, 'a.pdf', simples.id)).json.contrato;
    assert.equal((await dono.apagar(`/api/admin/crm/leads/${simples.id}`)).status, 200);
    assert.equal(await s.repo.obterContrato(rascunho.id), null);
  });

  test('limite de contratos por cliente', async () => {
    const outro = (await dono.post('/api/admin/crm/leads', { nome: 'Cliente Muitos', whatsapp: '5511911110003' })).json.lead;
    for (let i = 0; i < 10; i += 1) assert.equal((await anexar(dono, original, `c${i}.pdf`, outro.id)).status, 201);
    const r = await anexar(dono, original, 'c11.pdf', outro.id);
    assert.equal(r.status, 422);
    assert.equal(r.json.codigo, 'LIMITE_CONTRATOS');
  });

  test('segurança da rota pública: origem de outro site 403, corpo que não é JSON 415, corpo gigante 413, token errado sem ler o corpo', async () => {
    const { token } = await enviado('seg@padaria.com');
    assert.equal((await publico.post(`/api/contrato/${token}/assinar`, dadosDeAssinatura(), { Origin: 'https://site-do-mal.com' })).status, 403);
    const texto = await fetch(`${s.url}/api/contrato/${token}/assinar`, { method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: s.url }, body: 'oi' });
    assert.equal(texto.status, 415);
    const enorme = JSON.stringify({ ...dadosDeAssinatura(), rgFrente: 'A'.repeat(7 * 1024 * 1024) });
    const grande = await fetch(`${s.url}/api/contrato/${token}/assinar`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: s.url }, body: enorme });
    assert.equal(grande.status, 413);
    const errado = await fetch(`${s.url}/api/contrato/${'z'.repeat(43)}/assinar`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: s.url }, body: enorme });
    assert.equal(errado.status, 404, 'link inexistente é recusado antes de ler 7 MB');
    assert.equal((await publico.get(`/api/contrato/${token}`)).json.estado, 'pendente');
    for (const m of ['put', 'patch', 'apagar']) assert.equal((await publico[m](`/api/contrato/${token}`)).status, 404, `${m} não existe na rota pública`);
  });

  test('erro inesperado na rota pública: 500 genérico e o link (segredo) não vai para o log', async () => {
    const linhas = [];
    const t = await subir({ log: { info() {}, warn() {}, error: (...a) => linhas.push(a.join(' ')) } });
    try {
      t.repo.obterContratoPorToken = async () => {
        throw new Error('banco caiu');
      };
      const token = 'k'.repeat(43);
      const r = await cliente(t.url).get(`/api/contrato/${token}`);
      assert.equal(r.status, 500);
      assert.equal(r.json.codigo, 'ERRO_INTERNO');
      assert.ok(linhas.some((l) => /banco caiu/.test(l)), 'o erro foi registrado');
      assert.ok(linhas.every((l) => !l.includes(token)), `o link apareceu no log: ${linhas.join(' | ')}`);
    } finally {
      await t.fechar();
    }
  });
});

describe('contrato digital: limite por IP na rota pública', () => {
  let s;
  before(async () => {
    s = await subir({ limites: { contratoPublico: 3, contratoAssinar: 2 } });
  });
  after(() => s.fechar());
  test('leitura e assinatura têm teto por IP (429 em português)', async () => {
    const p = cliente(s.url);
    const token = 'q'.repeat(43);
    for (let i = 0; i < 3; i += 1) assert.equal((await p.get(`/api/contrato/${token}`)).status, 404);
    const r = await p.get(`/api/contrato/${token}`);
    assert.equal(r.status, 429);
    assert.equal(r.json.codigo, 'MUITAS_TENTATIVAS');
    for (let i = 0; i < 2; i += 1) assert.equal((await p.post(`/api/contrato/${token}/assinar`, dadosDeAssinatura())).status, 404);
    assert.equal((await p.post(`/api/contrato/${token}/assinar`, dadosDeAssinatura())).status, 429);
  });
});
