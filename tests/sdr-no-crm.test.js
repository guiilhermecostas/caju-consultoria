// SDR: empresa que já está no CRM não aparece na busca (nada de contato repetido). Regra pura + busca de ponta a ponta com Claude falso.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { criarIndiceDeContatos } from '../server/lib/contatos-crm.js';
import { chaveUrl } from '../server/services/claude-leads.js';
import { entrarComo, subir } from './ajuda.js';

const CHAVE = 'sk-ant-chave-secreta-de-teste-que-nunca-pode-vazar';

describe('índice de contatos do CRM (regra pura)', () => {
  const leads = [
    { chave: 'wa:5511988887777', whatsapp: '5511988887777', telefone: null, instagram: 'barbearia.ze' },
    { chave: 'ig:so.instagram', whatsapp: null, telefone: null, instagram: '@So.Instagram' },
    { chave: 'nm:padaria pao quente|rua das flores 10', whatsapp: null, telefone: '(11) 3333-4444', instagram: null },
    { chave: 'wa:551177776666', whatsapp: '551177776666', telefone: null, instagram: null },
  ];
  const i = criarIndiceDeContatos(leads);
  const empresa = (extra) => ({ nome: 'Empresa Qualquer', endereco: 'Rua Nova 1', whatsapp: { tem: false, link: null }, telefone: null, instagram: { tem: false, usuario: null }, ...extra });

  test('casa por WhatsApp (link wa.me), com ou sem o 9 do celular', () => {
    assert.equal(i.tem(empresa({ whatsapp: { tem: true, link: 'https://wa.me/5511988887777' } })), true);
    assert.equal(i.tem(empresa({ whatsapp: { tem: true, link: 'https://wa.me/551188887777' } })), true, 'o mesmo celular sem o 9');
    assert.equal(i.tem(empresa({ whatsapp: { tem: true, link: 'https://wa.me/5511955554444' } })), false);
  });

  test('casa pelo Instagram (sem @, sem importar maiúscula) mesmo que o cadastro tenha sido feito pelo WhatsApp', () => {
    assert.equal(i.tem(empresa({ instagram: { tem: true, usuario: 'barbearia.ze' } })), true);
    assert.equal(i.tem(empresa({ instagram: { tem: true, usuario: 'SO.INSTAGRAM' } })), true);
    assert.equal(i.tem(empresa({ instagram: { tem: true, usuario: 'outro.perfil' } })), false);
  });

  test('casa pelo telefone fixo do cadastro e pela chave de nome + endereço (sem acento)', () => {
    assert.equal(i.tem(empresa({ telefone: { digitos: '551133334444' } })), true, 'o fixo guardado como texto bate com os dígitos da busca');
    assert.equal(i.tem(empresa({ nome: 'Padaria Pão Quente', endereco: 'Rua das Flores, 10' })), true, 'pontuação e acento não atrapalham');
    assert.equal(i.tem(empresa({ nome: 'Padaria Pão Quente', endereco: 'Rua das Flores, 99' })), false, 'outro endereço é outra empresa');
    const sem = criarIndiceDeContatos([{ chave: 'nm:padaria pao quente|rua das flores', whatsapp: null, telefone: null, instagram: null }]);
    assert.equal(sem.tem(empresa({ nome: 'Padaria Pão Quente', endereco: 'Rua das Flores' })), true);
  });

  test('CRM vazio não esconde nada; empresa sem nenhum dado de contato não casa por engano', () => {
    assert.equal(criarIndiceDeContatos([]).tem(empresa({ instagram: { tem: true, usuario: 'barbearia.ze' } })), false);
    assert.equal(i.tem(empresa({})), false);
    assert.equal(i.tamanho, 4);
  });
});

describe('busca do SDR esconde quem já está no CRM', () => {
  let s;
  let dono;
  const ia = { itens: [], buscar: async () => ({ itens: ia.itens, urls: new Set(ia.itens.flatMap((x) => x.fontes).map(chaveUrl)), uso: { entrada: 1, saida: 1, pesquisas: 1 } }) };
  const item = (nome, extra = {}) => ({ nome, categoria: 'Barbearia', endereco: `Rua ${nome}`, telefone: null, site: null, instagram: null, whatsapp: null, fontes: [`https://fonte.com/${encodeURIComponent(nome)}`], observacao: 'ok', ...extra });
  const buscar = (corpo = {}) => dono.post('/api/admin/sdr/buscar', { segmento: 'Barbearia', local: 'Pinheiros, São Paulo - SP', fonte: 'ia', ...corpo });

  before(async () => {
    s = await subir({ configExtra: { ANTHROPIC_API_KEY: CHAVE }, sdrDeps: { clienteIa: ia, baixarHtml: async () => ({ status: 200, html: '' }) } });
    dono = await entrarComo(s);
  });
  after(() => s.fechar());

  test('quem já é cliente do CRM sai da lista (por WhatsApp ou Instagram); a resposta diz quantas e quais (só o nome)', async () => {
    await dono.post('/api/admin/crm/leads', { nome: 'Barbearia Velha', whatsapp: '5511988887777' });
    await dono.post('/api/admin/crm/leads', { nome: 'Salão do Insta', instagram: 'salao.insta' });
    ia.itens = [
      item('Barbearia Velha', { whatsapp: 'https://wa.me/5511988887777' }),
      item('Salao Insta Outro Nome', { instagram: '@salao.insta' }),
      item('Barbearia Nova', { whatsapp: 'https://wa.me/5511955554444' }),
    ];
    const r = await buscar();
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.empresas.map((e) => e.nome), ['Barbearia Nova']);
    assert.deepEqual(r.json.ocultas.sort(), ['Barbearia Velha', 'Salao Insta Outro Nome']);
    assert.equal(r.json.diagnostico.jaNoCrm, 2);
    assert.equal(r.json.podeContinuar, true);
    assert.ok(!JSON.stringify(r.json.ocultas).includes('5511'), 'só o nome, nada de telefone do cliente');
  });

  test('salvar uma empresa no CRM faz ela sumir das próximas buscas', async () => {
    ia.itens = [item('Barbearia Nova', { whatsapp: 'https://wa.me/5511955554444' })];
    assert.deepEqual((await buscar()).json.empresas.map((e) => e.nome), ['Barbearia Nova']);
    await dono.post('/api/admin/sdr/salvar', { empresa: { nome: 'Barbearia Nova', whatsapp: '5511955554444' } });
    const depois = (await buscar()).json;
    assert.deepEqual(depois.empresas, []);
    assert.deepEqual(depois.ocultas, ['Barbearia Nova']);
  });

  test('se TODAS já estão no CRM a lista vem vazia, mas dá para "carregar mais" e a IA não repete a pesquisa à toa', async () => {
    const antes = (await dono.get('/api/admin/sdr/estado')).json.ia.uso.hoje;
    ia.itens = [item('Barbearia Nova', { whatsapp: 'https://wa.me/5511955554444' })];
    const r = (await buscar()).json;
    assert.deepEqual(r.empresas, []);
    assert.equal(r.podeContinuar, true);
    assert.equal(r.diagnostico.tentativas, 1, 'não faz a 2ª tentativa "mais aberta": a IA achou empresa, só que já é cliente');
    assert.equal(r.diagnostico.ampliada, false);
    assert.equal((await dono.get('/api/admin/sdr/estado')).json.ia.uso.hoje, antes + 1, 'custou uma busca só');
  });

  test('o que NÃO está no CRM continua aparecendo (nada some por engano) e o CRM não é alterado pela busca', async () => {
    const leadsAntes = (await s.repo.listarLeads()).length;
    ia.itens = [item('Totalmente Nova', { whatsapp: 'https://wa.me/5511933332222', instagram: '@totalmente.nova' })];
    const r = (await buscar()).json;
    assert.deepEqual(r.empresas.map((e) => e.nome), ['Totalmente Nova']);
    assert.deepEqual(r.ocultas, []);
    assert.equal((await s.repo.listarLeads()).length, leadsAntes);
  });
});
