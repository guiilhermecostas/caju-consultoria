// Funções puras: dinheiro em centavos, parcelas, saudação por horário, chave de contato e checagem de arquivo.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { candidatosDaFuncao, montarUsuario, podeAcessar, podeGerirEquipe } from '../shared/acesso.js';
import { chaveLead } from '../shared/crm.js';
import { dividirCentavos, formatarReais, gerarParcelas, lerReais, resumirVendas, somarMeses } from '../shared/vendas.js';
import { inspecionarArquivo, nomeSeguro } from '../server/lib/anexos.js';
import { saudacaoSP } from '../server/lib/tempo.js';

describe('dinheiro', () => {
  test('lerReais entende o jeito brasileiro de escrever e recusa o resto', () => {
    const casos = { '1.500,00': 150000, 1500: 150000, 'R$ 1.500,5': 150050, '1500.50': 150050, '1.500': 150000, '12,34': 1234, 0: 0, '0,99': 99, '1.234.567,89': 123456789 };
    for (const [entrada, esperado] of Object.entries(casos)) assert.equal(lerReais(entrada), esperado, entrada);
    for (const ruim of ['abc', '1,234', '1.5.0', '10,5,5', '', '-5', '1e3', '1.2345,00', null, undefined, '9'.repeat(30)]) assert.equal(lerReais(ruim), null, String(ruim));
  });
  test('formatarReais', () => {
    assert.equal(formatarReais(150050), 'R$ 1.500,50');
    assert.equal(formatarReais(0), 'R$ 0,00');
    assert.equal(formatarReais(null), 'R$ 0,00');
  });
  test('divisão em centavos exatos: a soma das parcelas é sempre o total', () => {
    for (const [total, partes] of [[100, 3], [100000, 7], [1, 1], [999999, 60], [10, 4]]) {
      const p = dividirCentavos(total, partes);
      assert.equal(p.length, partes);
      assert.equal(p.reduce((a, b) => a + b, 0), total);
      assert.ok(Math.max(...p) - Math.min(...p) <= 1);
    }
  });
  test('somarMeses não passa do fim do mês e atravessa o ano', () => {
    assert.equal(somarMeses('2030-01-31', 1), '2030-02-28');
    assert.equal(somarMeses('2032-01-31', 1), '2032-02-29', 'ano bissexto');
    assert.equal(somarMeses('2030-01-31', 2), '2030-03-31');
    assert.equal(somarMeses('2030-11-15', 3), '2031-02-15');
    assert.equal(somarMeses('2030-12-10', 12), '2031-12-10');
  });
  test('gerarParcelas: valores que fecham o total e vencimentos mensais fixos', () => {
    const p = gerarParcelas(100000, 3, '2030-12-31');
    assert.deepEqual(p.map((x) => x.vencimento), ['2030-12-31', '2031-01-31', '2031-02-28']);
    assert.equal(p.reduce((s, x) => s + x.valorCentavos, 0), 100000);
  });
  test('resumirVendas: recebido, a receber e atrasado', () => {
    const v = [{ valor_centavos: 3000, forma: 'pix', parcelas: [{ valor_centavos: 1000, vencimento: '2026-01-01', pago_em: '2026-01-02' }, { valor_centavos: 1000, vencimento: '2026-02-01', pago_em: null }, { valor_centavos: 1000, vencimento: '2027-01-01', pago_em: null }] }];
    assert.deepEqual(resumirVendas(v, '2026-06-01'), { vendas: 1, vendidoCentavos: 3000, recebidoCentavos: 1000, aReceberCentavos: 2000, atrasadoCentavos: 1000, porForma: { pix: { vendas: 1, centavos: 3000 } } });
    assert.equal(resumirVendas([], '2026-06-01').vendidoCentavos, 0);
  });
});

describe('saudação por horário (São Paulo)', () => {
  const h = (hh, mm = 0) => saudacaoSP(new Date(Date.UTC(2026, 11, 10, hh + 3, mm))); // SP = UTC-3
  test('bom dia 05:00–11:59, boa tarde 12:00–17:59, boa noite o resto', () => {
    assert.equal(h(4, 59), 'boa noite');
    assert.equal(h(5), 'bom dia');
    assert.equal(h(11, 59), 'bom dia');
    assert.equal(h(12), 'boa tarde');
    assert.equal(h(17, 59), 'boa tarde');
    assert.equal(h(18), 'boa noite');
    assert.equal(h(0), 'boa noite');
  });
  test('não depende do fuso do servidor: o mesmo instante dá a mesma saudação', () => {
    assert.equal(saudacaoSP(new Date('2026-12-10T02:30:00Z')), 'boa noite'); // 23:30 do dia 9 em SP
    assert.equal(saudacaoSP(new Date('2026-12-10T08:00:00Z')), 'bom dia'); // 05:00 em SP
  });
});

describe('permissões', () => {
  test('dono e acesso total veem tudo; filtrado só o marcado; área inventada some', () => {
    const dono = montarUsuario({ email: 'd@x.com', nome: 'D', papel: 'dono' });
    assert.ok(podeAcessar(dono, 'suporte') && podeGerirEquipe(dono));
    const m = montarUsuario({ email: 'm@x.com', nome: 'M', papel: 'membro', permissoes: ['crm', 'hackear', 'crm'] });
    assert.deepEqual([...m.permissoes], ['crm']);
    assert.ok(podeAcessar(m, 'crm') && !podeAcessar(m, 'sdr') && !podeGerirEquipe(m));
    assert.equal(podeAcessar(null, 'crm'), false);
    assert.ok(Object.isFrozen(m) && Object.isFrozen(m.permissoes), 'o objeto não pode ser alterado por engano');
  });
  test('candidatos de SDR/Closer: quem tem a função + acesso total, sem inativos', () => {
    const gente = [
      { email: 'a', papel: 'membro', funcao: 'sdr', ativo: true },
      { email: 'b', papel: 'membro', funcao: 'closer', ativo: true },
      { email: 'c', papel: 'admin', funcao: 'gestao', ativo: true },
      { email: 'd', papel: 'membro', funcao: 'sdr', ativo: false },
    ];
    assert.deepEqual(candidatosDaFuncao(gente, 'sdr').map((p) => p.email), ['a', 'c']);
    assert.deepEqual(candidatosDaFuncao(gente, 'closer').map((p) => p.email), ['b', 'c']);
  });
});

describe('chave do contato', () => {
  test('WhatsApp > Instagram > nome+endereço (sem acento nem caixa)', () => {
    assert.equal(chaveLead({ whatsapp: '(11) 98888-7777'.replace(/\D/g, '').padStart(13, '55') }), 'wa:5511988887777');
    assert.equal(chaveLead({ whatsapp: '123', instagram: '@Barbearia.Ze' }), 'ig:barbearia.ze');
    assert.equal(chaveLead({ nome: 'Café São João', endereco: 'Rua A, 10' }), chaveLead({ nome: 'cafe sao joao', endereco: 'rua a 10' }));
  });
});

describe('arquivos anexados', () => {
  const b64 = (b) => Buffer.from(b).toString('base64');
  test('nomeSeguro tira pasta, controle e inversão de texto; exige extensão', () => {
    assert.equal(nomeSeguro('../../etc/passwd.pdf'), 'passwd.pdf');
    assert.equal(nomeSeguro('C:\\Users\\x\\contrato final.PDF'), 'contrato final.pdf');
    assert.equal(nomeSeguro('a\u202Efdp.exe'), 'afdp.exe');
    assert.equal(nomeSeguro('.htaccess'), null);
    assert.equal(nomeSeguro('semextensao'), null);
    assert.equal(nomeSeguro(''), null);
    assert.ok(nomeSeguro(`${'a'.repeat(300)}.pdf`).length <= 120);
  });
  test('aceita só o que o conteúdo prova ser; o tipo servido vem da lista, não do cliente', () => {
    assert.equal(inspecionarArquivo('a.pdf', b64('%PDF-1.7 xx')).tipo, 'application/pdf');
    assert.equal(inspecionarArquivo('A.JPG', b64([0xff, 0xd8, 0xff, 0xe0, 1, 2])).tipo, 'image/jpeg');
    assert.equal(inspecionarArquivo('a.txt', b64('olá, açaí')).tipo, 'text/plain; charset=utf-8');
    assert.equal(inspecionarArquivo('a.docx', b64('PK\x03\x04....[Content_Types].xml....')).tipo.includes('wordprocessingml'), true);
    for (const [nome, bytes] of [['a.html', '<html>'], ['a.svg', '<svg/>'], ['a.js', 'alert(1)'], ['a.pdf', '<html>'], ['a.png', 'x'], ['a.txt', Buffer.from([0, 1, 2])], ['a.docx', 'PK\x03\x04sem'], ['a.xls', 'texto']]) {
      assert.throws(() => inspecionarArquivo(nome, b64(bytes)), (e) => e.status === 422 && e.codigo === 'ARQUIVO_INVALIDO', nome);
    }
    assert.throws(() => inspecionarArquivo('a.pdf', b64('')), /vazio|inválido/i);
  });
});
