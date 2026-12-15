// Contrato digital: regras puras (CPF, nome, status), o PDF (leitura e folha de assinaturas) e a separação das chaves do cofre.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, test } from 'node:test';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { LIMITES_CONTRATO, TOKEN_CONTRATO, codigoDoContrato, cpfValido, formatarCpf, mascararCpf, mascararEmail, nomeCompletoValido, situacaoContrato } from '../shared/contrato.js';
import { criarCofre } from '../server/lib/cofre.js';
import { lerPdf, montarPdf } from '../server/lib/contrato-pdf.js';
import { ErroHttp } from '../server/lib/erros.js';
import { pdfDeTeste, pngDeTeste } from './contrato-ajuda.js';

describe('contrato: regras puras', () => {
  test('CPF: dígitos verificadores, repetidos e tamanho', () => {
    assert.equal(cpfValido('529.982.247-25'), true);
    assert.equal(cpfValido('52998224725'), true);
    assert.equal(cpfValido('529.982.247-24'), false, 'dígito errado');
    assert.equal(cpfValido('111.111.111-11'), false, 'todos iguais');
    assert.equal(cpfValido('1234567890'), false, 'curto');
    assert.equal(cpfValido(''), false);
    assert.equal(cpfValido(null), false);
    assert.equal(formatarCpf('52998224725'), '529.982.247-25');
    assert.equal(mascararCpf('529.982.247-25'), '***.982.247-**');
    assert.equal(mascararCpf('abc'), '');
  });

  test('nome completo: pelo menos duas palavras de letras; sem número nem símbolo', () => {
    for (const bom of ['Maria da Silva', "João D'Ávila Neto", 'Ana-Clara Souza', 'José Álvaro de Oliveira Filho']) assert.equal(nomeCompletoValido(bom), true, bom);
    for (const ruim of ['Maria', 'M S', 'Maria 2 Silva', 'Maria<script>', '', '   ', 'a'.repeat(130), 'Ma Si']) assert.equal(nomeCompletoValido(ruim), ruim === 'Ma Si', ruim);
  });

  test('e-mail mascarado, código do documento e formato do token', () => {
    assert.equal(mascararEmail('maria@empresa.com.br'), 'm****@empresa.com.br');
    assert.equal(mascararEmail('ab@x.com'), 'a**@x.com');
    assert.equal(mascararEmail('sem-arroba'), '');
    assert.equal(codigoDoContrato('1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed'), 'CJ-1B9D6BCD');
    assert.equal(TOKEN_CONTRATO.test('a'.repeat(43)), true);
    assert.equal(TOKEN_CONTRATO.test('a'.repeat(42)), false);
    assert.equal(TOKEN_CONTRATO.test(`${'a'.repeat(42)}/`), false);
  });

  test('situação: envio com prazo vencido vira "expirado"; os outros estados não mudam', () => {
    const agora = new Date('2026-12-10T15:00:00Z');
    assert.equal(situacaoContrato({ status: 'enviado', expira_em: '2026-12-10T15:00:01Z' }, agora), 'enviado');
    assert.equal(situacaoContrato({ status: 'enviado', expira_em: '2026-12-10T15:00:00Z' }, agora), 'expirado');
    assert.equal(situacaoContrato({ status: 'assinado', expira_em: '2020-01-01T00:00:00Z' }, agora), 'assinado', 'assinado nunca "expira"');
    assert.equal(situacaoContrato({ status: 'rascunho', expira_em: null }, agora), 'rascunho');
  });
});

describe('contrato: PDF', () => {
  test('lerPdf aceita PDF de verdade e conta as páginas', async () => {
    assert.deepEqual(await lerPdf(await pdfDeTeste(3)), { paginas: 3 });
  });

  test('lerPdf recusa o que não é PDF, PDF quebrado, vazio, grande e com páginas demais (422 em português)', async () => {
    const recusa = async (bytes, trecho) => {
      await assert.rejects(lerPdf(bytes), (e) => e instanceof ErroHttp && e.status === 422 && e.codigo === 'PDF_INVALIDO' && trecho.test(e.message));
    };
    await recusa(Buffer.from('isto é um texto qualquer, não um pdf'), /não parece um PDF/);
    await recusa(Buffer.from('%PDF-1.7\nlixo sem estrutura nenhuma'), /Não consegui ler/);
    await recusa(Buffer.alloc(0), /não parece um PDF/);
    await recusa(Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(LIMITES_CONTRATO.pdfBytes)]), /limite/);
    await recusa(await pdfDeTeste(LIMITES_CONTRATO.paginas + 1), /páginas/);
  });

  const contrato = (extra = {}) => ({ id: '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed', nome: 'Contrato Padaria.pdf', pdf_sha256: createHash('sha256').update('x').digest('hex'), caju_nome: 'Beatriz Morelli', caju_cargo: 'Sócia-administradora', caju_assinatura: pngDeTeste(), caju_assinou_em: '2026-12-10T15:00:00Z', empresa: 'Padaria Pão Quente', ...extra });
  const cliente = (extra = {}) => ({ nome: 'Maria Aparecida da Silva', cpf: '52998224725', cargo: 'Sócio(a) administrador(a)', email: 'maria@padaria.com', assinadoEm: '2026-12-11T13:30:00Z', ip: '203.0.113.7', assinatura: pngDeTeste(), ...extra });

  test('prévia: o original ganha UMA página (a folha) e o conteúdo das páginas originais continua lá', async () => {
    const original = await pdfDeTeste(2);
    const saida = await montarPdf({ original, contrato: contrato(), eventos: [{ tipo: 'enviado', em: '2026-12-10T16:00:00Z' }], emitidoEm: new Date('2026-12-10T16:00:00Z') });
    const doc = await PDFDocument.load(saida, { updateMetadata: false });
    assert.equal(doc.getPageCount(), 3);
    assert.equal(doc.getTitle(), 'Contrato Padaria.pdf · folha de assinaturas');
    assert.equal(doc.getProducer(), 'Caju Consultoria');
    const antes = await PDFDocument.load(original);
    assert.deepEqual(doc.getPage(0).getSize(), antes.getPage(0).getSize());
    assert.ok(saida.length > original.length);
  });

  test('assinado: sai com os dados do representante; texto fora do alfabeto do PDF não derruba (vira "?")', async () => {
    const original = await pdfDeTeste(1);
    const saida = await montarPdf({
      original,
      contrato: contrato({ empresa: 'Padaria 日本 Pão ☃', caju_nome: 'Beatriz „Morelli“' }),
      cliente: cliente({ nome: 'Maria Ünïcode Ωmega da Silva' }),
      eventos: [{ tipo: 'enviado', em: '2026-12-10T16:00:00Z' }, { tipo: 'aberto', em: '2026-12-11T13:00:00Z' }, { tipo: 'assinado', em: '2026-12-11T13:30:00Z' }],
      emitidoEm: new Date('2026-12-11T13:30:00Z'),
    });
    const doc = await PDFDocument.load(saida);
    assert.equal(doc.getPageCount(), 2);
    assert.ok(saida.length > 10_000, 'as duas assinaturas e a logo foram embutidas');
  });

  test('quem monta o PDF recusa assinatura que não é PNG de verdade (não derruba o servidor)', async () => {
    await assert.rejects(montarPdf({ original: await pdfDeTeste(1), contrato: contrato(), cliente: cliente({ assinatura: Buffer.from('não sou um png') }) }));
  });

  test('o que executa sozinho ao abrir (ação de abertura e JavaScript) é removido da saída', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 300]);
    const js = doc.context.obj({ S: 'JavaScript', JS: PDFString.of('app.alert(1)') });
    doc.catalog.set(PDFName.of('OpenAction'), js);
    doc.catalog.set(PDFName.of('AA'), doc.context.obj({}));
    const original = Buffer.from(await doc.save());
    assert.equal((await PDFDocument.load(original, { updateMetadata: false })).catalog.has(PDFName.of('OpenAction')), true, 'o arquivo de entrada de fato tem a ação');
    const saida = await montarPdf({ original, contrato: contrato() });
    const lido = await PDFDocument.load(saida, { updateMetadata: false });
    assert.equal(lido.catalog.has(PDFName.of('OpenAction')), false);
    assert.equal(lido.catalog.has(PDFName.of('AA')), false);
  });
});

describe('contrato: cofre das provas', () => {
  test('cada finalidade tem a sua chave: o que é cifrado para contratos não abre com a chave das conversas (e vice-versa)', () => {
    const segredo = 'segredo-de-teste-com-mais-de-32-caracteres!!';
    const contratos = criarCofre(segredo, 'caju-contrato-provas-v1');
    const conversas = criarCofre(segredo);
    const cifrado = contratos.cifrar('foto-em-base64', 'contrato|1|selfie');
    assert.equal(contratos.decifrar(cifrado, 'contrato|1|selfie'), 'foto-em-base64');
    assert.equal(contratos.decifrar(cifrado, 'contrato|1|rg_frente'), null, 'copiado para outra coluna não abre');
    assert.equal(conversas.decifrar(cifrado, 'contrato|1|selfie'), null);
    assert.equal(criarCofre('outro-segredo-com-mais-de-32-caracteres-aqui', 'caju-contrato-provas-v1').decifrar(cifrado, 'contrato|1|selfie'), null);
    assert.equal(conversas.decifrar(conversas.cifrar('oi', 'a|b'), 'a|b'), 'oi', 'o cofre das conversas continua igual');
  });
});
