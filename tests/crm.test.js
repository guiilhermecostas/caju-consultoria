// CRM por HTTP real: leads, arrastar entre etapas, etiquetas, comentários, arquivos, checklists e vendas.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { cliente, entrarComo, subir } from './ajuda.js';

const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('conteudo de teste')]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const arquivo = (nome, bytes) => ({ nome, conteudo: Buffer.from(bytes).toString('base64') });
const novoLead = (extra = {}) => ({ nome: 'Barbearia do Zé', whatsapp: '5511988887777', instagram: '@barbeariadoze', categoria: 'Barbearia', ...extra });

describe('CRM', () => {
  let s;
  let dono;
  before(async () => {
    s = await subir();
    dono = await entrarComo(s);
  });
  after(() => s.fechar());

  const criar = async (extra, quem = dono) => (await quem.post('/api/admin/crm/leads', novoLead(extra))).json.lead;
  const etapasDe = async (etapa) => (await dono.get('/api/admin/crm/painel')).json.leads.filter((l) => l.etapa === etapa).map((l) => l.nome);

  test('exige sessão e a permissão "crm"', async () => {
    assert.equal((await cliente(s.url).get('/api/admin/crm/painel')).status, 401);
    await dono.post('/api/admin/equipe', { email: 'sdr@exemplo.com', nome: 'Sofia SDR', papel: 'membro', funcao: 'sdr', permissoes: ['sdr'] });
    const sdr = await entrarComo(s, 'sdr@exemplo.com');
    assert.equal((await sdr.get('/api/admin/crm/painel')).status, 403);
    assert.equal((await sdr.post('/api/admin/crm/leads', novoLead())).status, 403);
    assert.equal((await sdr.post('/api/admin/crm/leads/00000000-0000-4000-8000-000000000000/arquivos', arquivo('a.pdf', PDF))).status, 403, 'o envio de arquivo (parser próprio) também confere a permissão');
    assert.equal((await cliente(s.url).post('/api/admin/crm/leads/00000000-0000-4000-8000-000000000000/arquivos', arquivo('a.pdf', PDF))).status, 401, 'e a sessão, antes de ler o corpo');
  });

  test('criar lead: padrões, idempotente pela chave (mesmo WhatsApp = mesmo contato), campo extra recusado', async () => {
    const r = await dono.post('/api/admin/crm/leads', novoLead());
    assert.equal(r.status, 201);
    const l = r.json.lead;
    assert.equal(l.etapa, 'primeiro-contato');
    assert.equal(l.instagram, 'barbeariadoze');
    assert.equal(l.sdr, null, 'cadastro manual não etiqueta ninguém sozinho; só o que vem da aba SDR');
    assert.equal(l.origem, 'manual');
    const de_novo = await dono.post('/api/admin/crm/leads', novoLead({ nome: 'Outro nome' }));
    assert.equal(de_novo.status, 200);
    assert.equal(de_novo.json.jaExistia, true);
    assert.equal(de_novo.json.lead.id, l.id);
    assert.equal((await dono.post('/api/admin/crm/leads', { ...novoLead({ whatsapp: '5511977776666' }), etapa: 'inventada' })).status, 422);
    assert.equal((await dono.post('/api/admin/crm/leads', { ...novoLead({ whatsapp: '5511977776666' }), id: 'x' })).status, 422);
    assert.equal((await dono.post('/api/admin/crm/leads', novoLead({ whatsapp: '123', instagram: 'com espaço' }))).status, 422);
    assert.equal((await dono.post('/api/admin/crm/leads', novoLead({ site: 'javascript:alert(1)', whatsapp: '5511966665555' }))).status, 422);
    assert.equal((await dono.post('/api/admin/crm/leads', novoLead({ cnpj: '11.111.111/1111-11', whatsapp: '5511966665555' }))).status, 422, 'CNPJ com dígitos verificadores errados');
  });

  test('etiquetar por SDR e Closer: só quem é da equipe', async () => {
    const l = await criar({ whatsapp: '5511955554444', nome: 'Pet Shop Rex', instagram: undefined });
    const eu = (await dono.get('/api/admin/sessao')).json.email;
    const ok = await dono.patch(`/api/admin/crm/leads/${l.id}`, { sdr: eu, closer: 'sdr@exemplo.com' });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.lead.sdr, eu);
    assert.equal((await dono.patch(`/api/admin/crm/leads/${l.id}`, { sdr: 'estranho@exemplo.com' })).status, 422);
    const det = (await dono.get(`/api/admin/crm/leads/${l.id}`)).json;
    assert.ok(det.lead.historico.some((h) => /Definiu o SDR/.test(h.texto)));
    assert.equal((await dono.patch(`/api/admin/crm/leads/${l.id}`, { sdr: null })).json.lead.sdr, null);
    assert.equal((await dono.patch(`/api/admin/crm/leads/${l.id}`, {})).status, 422);
    assert.equal((await dono.patch(`/api/admin/crm/leads/${l.id}`, { etapa: 'vendido' })).status, 422, 'mudar de etapa só pela rota "mover"');
  });

  test('quem tem a aba SDR é etiquetado como SDR do contato que salva', async () => {
    await dono.post('/api/admin/equipe', { email: 'sdr2@exemplo.com', nome: 'Sofia SDR', papel: 'membro', funcao: 'sdr', permissoes: ['sdr', 'crm'] });
    const sdr = await entrarComo(s, 'sdr2@exemplo.com');
    const r = await sdr.post('/api/admin/sdr/salvar', { empresa: { nome: 'Oficina do João', whatsapp: '5511944443333' } });
    assert.equal(r.status, 201);
    assert.equal(r.json.lead.sdr, 'sdr2@exemplo.com');
    assert.equal(r.json.lead.origem, 'sdr');
    const painel = (await sdr.get('/api/admin/crm/painel')).json;
    assert.ok(painel.pessoas.some((p) => p.email === 'sdr2@exemplo.com' && p.funcao === 'sdr'));
  });

  test('lista de ligações do SDR: salva várias de uma vez em "Primeiro contato"; quem já existe não muda de etapa; valida tudo', async () => {
    await dono.post('/api/admin/equipe', { email: 'sdr3@exemplo.com', nome: 'Tiago SDR', papel: 'membro', funcao: 'sdr', permissoes: ['sdr'] });
    await dono.post('/api/admin/equipe', { email: 'so-crm@exemplo.com', nome: 'Só CRM', papel: 'membro', funcao: 'atendente', permissoes: ['crm'] });
    const sdr = await entrarComo(s, 'sdr3@exemplo.com');
    const ja = await criar({ nome: 'Já no CRM', whatsapp: '5511933330001', instagram: undefined });
    await dono.post(`/api/admin/crm/leads/${ja.id}/mover`, { etapa: 'lead-quente' });
    const lote = { empresas: [{ nome: 'Lote Um', whatsapp: '5511933330002' }, { nome: 'Já no CRM', whatsapp: '5511933330001' }, { nome: 'Lote Três', telefone: '1133334444', instagram: 'lote.tres' }] };
    const r = await sdr.post('/api/admin/sdr/salvar-lote', lote);
    assert.equal(r.status, 200);
    assert.equal(r.json.leads.length, 3, 'uma resposta por empresa, na mesma ordem');
    assert.deepEqual(r.json.leads.map((l) => l.jaExistia), [false, true, false]);
    assert.equal(r.json.leads[1].leadId, ja.id);
    const novo = (await dono.get(`/api/admin/crm/leads/${r.json.leads[0].leadId}`)).json.lead;
    assert.deepEqual([novo.etapa, novo.origem, novo.sdr], ['primeiro-contato', 'sdr', 'sdr3@exemplo.com']);
    assert.equal((await dono.get(`/api/admin/crm/leads/${ja.id}`)).json.lead.etapa, 'lead-quente', 'quem já estava no CRM continua onde estava');
    assert.equal((await sdr.post('/api/admin/sdr/salvar-lote', lote)).json.leads.every((l) => l.jaExistia), true, 'repetir não duplica');
    // validação: vazio, grande demais, campo a mais, contato inválido (o pedido todo é recusado antes de salvar qualquer um)
    assert.equal((await sdr.post('/api/admin/sdr/salvar-lote', { empresas: [] })).status, 422);
    assert.equal((await sdr.post('/api/admin/sdr/salvar-lote', { empresas: Array.from({ length: 51 }, (_, i) => ({ nome: `E${i}` })) })).status, 422);
    assert.equal((await sdr.post('/api/admin/sdr/salvar-lote', { empresas: [{ nome: 'X Y', origem: 'manual' }] })).status, 422, 'campo fora do contrato');
    assert.equal((await sdr.post('/api/admin/sdr/salvar-lote', { empresas: [{ nome: 'Empresa Boa', whatsapp: 'abc' }] })).status, 422, 'telefone que não é número');
    // acesso: sem a aba SDR e sem sessão não passa
    assert.equal((await entrarComo(s, 'so-crm@exemplo.com').then((c) => c.post('/api/admin/sdr/salvar-lote', lote))).status, 403);
    assert.equal((await cliente(s.url).post('/api/admin/sdr/salvar-lote', lote)).status, 401);
  });

  test('arrastar: muda de coluna, escolhe a posição, registra no histórico e recusa referência de outra coluna', async () => {
    const a = await criar({ nome: 'A', whatsapp: '5511900000001', instagram: undefined });
    const b = await criar({ nome: 'B', whatsapp: '5511900000002', instagram: undefined });
    const c = await criar({ nome: 'C', whatsapp: '5511900000003', instagram: undefined });
    const m1 = await dono.post(`/api/admin/crm/leads/${a.id}/mover`, { etapa: 'lead-quente' });
    assert.equal(m1.json.lead.etapa, 'lead-quente');
    await dono.post(`/api/admin/crm/leads/${b.id}/mover`, { etapa: 'lead-quente' });
    await dono.post(`/api/admin/crm/leads/${c.id}/mover`, { etapa: 'lead-quente', antesDe: a.id });
    assert.deepEqual((await etapasDe('lead-quente')).filter((n) => ['A', 'B', 'C'].includes(n)), ['C', 'A', 'B'], 'C entrou antes de A');
    await dono.post(`/api/admin/crm/leads/${a.id}/mover`, { etapa: 'lead-quente', antesDe: b.id }); // reordenar sem mudar de coluna
    await dono.post(`/api/admin/crm/leads/${c.id}/mover`, { etapa: 'lead-quente' }); // sem antesDe = fim da coluna
    assert.deepEqual((await etapasDe('lead-quente')).filter((n) => ['A', 'B', 'C'].includes(n)), ['A', 'B', 'C']);
    const det = (await dono.get(`/api/admin/crm/leads/${a.id}`)).json;
    assert.equal(det.lead.historico.filter((h) => /Moveu/.test(h.texto)).length, 1, 'reordenar não polui o histórico');
    assert.equal((await dono.post(`/api/admin/crm/leads/${a.id}/mover`, { etapa: 'vendido', antesDe: b.id })).status, 422, 'B está em outra coluna');
    assert.equal((await dono.post(`/api/admin/crm/leads/${a.id}/mover`, { etapa: 'inventada' })).status, 422);
    assert.equal((await dono.post('/api/admin/crm/leads/00000000-0000-4000-8000-000000000000/mover', { etapa: 'vendido' })).status, 404);
  });

  test('arrastar muitas vezes para o mesmo ponto não quebra a ordem (renumera a coluna)', async () => {
    const base = await criar({ nome: 'Base1', whatsapp: '5511911110001', instagram: undefined });
    const alvo = await criar({ nome: 'Base2', whatsapp: '5511911110002', instagram: undefined });
    await dono.post(`/api/admin/crm/leads/${base.id}/mover`, { etapa: 'recuperacao' });
    await dono.post(`/api/admin/crm/leads/${alvo.id}/mover`, { etapa: 'recuperacao' });
    const nomes = ['base1'];
    for (let i = 0; i < 60; i++) {
      const n = await criar({ nome: `Ins${i}`, whatsapp: `55119111200${String(i).padStart(2, '0')}`, instagram: undefined });
      await dono.post(`/api/admin/crm/leads/${n.id}/mover`, { etapa: 'recuperacao', antesDe: alvo.id });
      nomes.push(`ins${i}`);
    }
    nomes.push('base2');
    const fila = (await etapasDe('recuperacao')).map((n) => n.toLowerCase());
    assert.deepEqual(fila, nomes, 'cada inserção ficou exatamente antes de Base2');
  });

  test('etiquetas livres: criar, sem repetir, aplicar, renomear/apagar só com acesso total', async () => {
    const e = await dono.post('/api/admin/crm/etiquetas', { nome: 'Entregue', cor: 'verde' });
    assert.equal(e.status, 201);
    assert.equal((await dono.post('/api/admin/crm/etiquetas', { nome: 'ENTREGUE' })).json.codigo, 'ETIQUETA_REPETIDA');
    assert.equal((await dono.post('/api/admin/crm/etiquetas', { nome: 'x', cor: 'url(javascript:1)' })).status, 422);
    const aguard = (await dono.post('/api/admin/crm/etiquetas', { nome: 'Aguardando entrega', cor: 'amarelo' })).json.etiqueta;
    const l = await criar({ nome: 'Com etiqueta', whatsapp: '5511922220001', instagram: undefined });
    const r = await dono.put(`/api/admin/crm/leads/${l.id}/etiquetas`, { ids: [e.json.etiqueta.id, aguard.id, '00000000-0000-4000-8000-000000000000'] });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.etiquetas.map((x) => x.id).sort(), [e.json.etiqueta.id, aguard.id].sort(), 'id que não existe é ignorado');
    assert.deepEqual(r.json.etiquetas.map((x) => [x.nome, x.cor]).sort(), [['Aguardando entrega', 'amarelo'], ['Entregue', 'verde']], 'a resposta traz nome e cor (a tela desenha os chips daqui)');
    const painel = (await dono.get('/api/admin/crm/painel')).json;
    assert.equal(painel.leads.find((x) => x.id === l.id).etiquetas.length, 2);
    assert.deepEqual(painel.leads.find((x) => x.id === l.id).etiquetas.map((x) => x.nome).sort(), ['Aguardando entrega', 'Entregue'], 'o quadro recebe objetos prontos para desenhar');
    assert.deepEqual((await dono.get(`/api/admin/crm/leads/${l.id}`)).json.lead.etiquetas.map((x) => x.nome).sort(), ['Aguardando entrega', 'Entregue'], 'o detalhe também');
    assert.equal((await dono.put(`/api/admin/crm/leads/${l.id}/etiquetas`, { ids: Array(13).fill(e.json.etiqueta.id) })).status, 422, 'máximo de 12 por cliente');

    await dono.post('/api/admin/equipe', { email: 'closer@exemplo.com', nome: 'Caio Closer', papel: 'membro', funcao: 'closer', permissoes: ['crm'] });
    const closer = await entrarComo(s, 'closer@exemplo.com');
    assert.equal((await closer.post('/api/admin/crm/etiquetas', { nome: 'Do closer' })).status, 201, 'qualquer um do CRM cria');
    assert.equal((await closer.patch(`/api/admin/crm/etiquetas/${aguard.id}`, { nome: 'Renomeada' })).status, 403);
    assert.equal((await closer.apagar(`/api/admin/crm/etiquetas/${aguard.id}`)).status, 403);
    assert.equal((await dono.patch(`/api/admin/crm/etiquetas/${aguard.id}`, { nome: 'Aguardando', cor: 'azul' })).json.etiqueta.nome, 'Aguardando');
    assert.equal((await dono.apagar(`/api/admin/crm/etiquetas/${aguard.id}`)).status, 200);
    assert.equal((await dono.get('/api/admin/crm/painel')).json.leads.find((x) => x.id === l.id).etiquetas.length, 1, 'apagar a etiqueta tira dos clientes');
  });

  test('comentários: criar, listar no detalhe, só o autor (ou acesso total) apaga, limpeza de texto', async () => {
    const l = await criar({ nome: 'Comentado', whatsapp: '5511933330001', instagram: undefined });
    const c = await dono.post(`/api/admin/crm/leads/${l.id}/comentarios`, { texto: '  Quer proposta\u0000 até sexta.\n\n\n\nLigar de manhã.  ' });
    assert.equal(c.status, 201);
    assert.equal(c.json.comentario.texto, 'Quer proposta até sexta.\n\nLigar de manhã.');
    assert.equal((await dono.post(`/api/admin/crm/leads/${l.id}/comentarios`, { texto: '   ' })).status, 422);
    assert.equal((await dono.post(`/api/admin/crm/leads/${l.id}/comentarios`, { texto: 'x'.repeat(2001) })).status, 422);
    const det = (await dono.get(`/api/admin/crm/leads/${l.id}`)).json;
    assert.equal(det.comentarios.length, 1);
    assert.equal(det.comentarios[0].autorNome, 'Administrador');
    const closer = await entrarComo(s, 'closer@exemplo.com');
    assert.equal((await closer.apagar(`/api/admin/crm/comentarios/${c.json.comentario.id}`)).status, 403);
    const dele = await closer.post(`/api/admin/crm/leads/${l.id}/comentarios`, { texto: 'Do closer' });
    assert.equal((await closer.apagar(`/api/admin/crm/comentarios/${dele.json.comentario.id}`)).status, 200, 'o autor apaga o próprio');
    assert.equal((await dono.apagar(`/api/admin/crm/comentarios/${c.json.comentario.id}`)).status, 200);
    assert.equal((await dono.post('/api/admin/crm/leads/00000000-0000-4000-8000-000000000000/comentarios', { texto: 'x' })).status, 404);
  });

  test('arquivos: envia PDF e imagem, baixa como anexo seguro, recusa tipo/contéudo/tamanho/duplo-formato', async () => {
    const l = await criar({ nome: 'Com arquivos', whatsapp: '5511944440001', instagram: undefined });
    const up = await dono.post(`/api/admin/crm/leads/${l.id}/arquivos`, arquivo('Proposta Final.pdf', PDF));
    assert.equal(up.status, 201);
    assert.equal(up.json.arquivo.tipo, 'application/pdf');
    assert.equal(up.json.arquivo.tamanho, PDF.length);
    const baixa = await fetch(`${s.url}/api/admin/crm/arquivos/${up.json.arquivo.id}`, { headers: { Cookie: dono.cookie() } });
    assert.equal(baixa.status, 200);
    assert.deepEqual(Buffer.from(await baixa.arrayBuffer()), PDF);
    assert.match(baixa.headers.get('content-disposition'), /^attachment;/);
    assert.match(baixa.headers.get('content-disposition'), /Proposta%20Final\.pdf/);
    assert.equal(baixa.headers.get('x-content-type-options'), 'nosniff');
    assert.match(baixa.headers.get('content-security-policy'), /sandbox/);
    assert.equal((await fetch(`${s.url}/api/admin/crm/arquivos/${up.json.arquivo.id}`)).status, 401, 'download exige sessão');
    assert.equal((await dono.post(`/api/admin/crm/leads/${l.id}/arquivos`, arquivo('foto.png', PNG))).status, 201);

    const recusas = [
      ['virus.exe', Buffer.from('MZ....'), 'tipo'],
      ['pagina.html', Buffer.from('<script>alert(1)</script>'), 'tipo'],
      ['desenho.svg', Buffer.from('<svg onload=alert(1)>'), 'tipo'],
      ['falso.pdf', Buffer.from('<script>alert(1)</script>'), 'conteúdo'],
      ['falsa.png', Buffer.from('não sou imagem'), 'conteúdo'],
      ['binario.txt', Buffer.from([0x41, 0x00, 0x42]), 'conteúdo'],
      ['planilha.xlsx', Buffer.from('PK\x03\x04sem content types'), 'conteúdo'],
      ['semextensao', PDF, 'nome'],
      ['.pdf', PDF, 'nome'],
    ];
    for (const [nome, bytes, porque] of recusas) {
      const r = await dono.post(`/api/admin/crm/leads/${l.id}/arquivos`, arquivo(nome, bytes));
      assert.equal(r.status, 422, `${nome} (${porque})`);
      assert.equal(r.json.codigo, 'ARQUIVO_INVALIDO');
    }
    const grande = Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(5 * 1024 * 1024)]);
    assert.equal((await dono.post(`/api/admin/crm/leads/${l.id}/arquivos`, arquivo('grande.pdf', grande))).status, 422, 'passou de 5 MB');
    assert.equal((await dono.post(`/api/admin/crm/leads/${l.id}/arquivos`, { nome: 'a.pdf', conteudo: '!!!não-base64' })).status, 422);
    const enorme = await dono.post(`/api/admin/crm/leads/${l.id}/arquivos`, { nome: 'a.pdf', conteudo: 'A'.repeat(8 * 1024 * 1024) });
    assert.equal(enorme.status, 413, 'corpo acima do limite da rota é cortado');
    const outroTipo = await dono.post('/api/admin/crm/leads', { nome: 'x', whatsapp: '5511999990000', arquivo: 'a' });
    assert.equal(outroTipo.status, 422);
  });

  test('arquivos: nome perigoso é limpo, só quem enviou (ou acesso total) apaga, e há limite por cliente', async () => {
    const l = await criar({ nome: 'Limites de arquivo', whatsapp: '5511944440002', instagram: undefined });
    const up = await dono.post(`/api/admin/crm/leads/${l.id}/arquivos`, arquivo('../../etc/passwd‮gpj.pdf', PDF));
    assert.equal(up.status, 201);
    assert.ok(!/[\\/‮]/.test(up.json.arquivo.nome), `nome limpo: ${up.json.arquivo.nome}`);
    assert.ok(up.json.arquivo.nome.endsWith('.pdf'));
    const closer = await entrarComo(s, 'closer@exemplo.com');
    assert.equal((await closer.apagar(`/api/admin/crm/arquivos/${up.json.arquivo.id}`)).status, 403);
    for (let i = 0; i < 14; i++) assert.equal((await dono.post(`/api/admin/crm/leads/${l.id}/arquivos`, arquivo(`a${i}.pdf`, PDF))).status, 201);
    const extra = await dono.post(`/api/admin/crm/leads/${l.id}/arquivos`, arquivo('a15.pdf', PDF));
    assert.equal(extra.status, 422);
    assert.equal(extra.json.codigo, 'LIMITE_ARQUIVOS');
    assert.equal((await dono.apagar(`/api/admin/crm/arquivos/${up.json.arquivo.id}`)).status, 200);
    assert.equal((await dono.get(`/api/admin/crm/arquivos/${up.json.arquivo.id}`)).status, 404);
  });

  test('checklists: criar, tarefas, concluir (com quem e quando), desfazer, limites e histórico', async () => {
    const l = await criar({ nome: 'Com checklist', whatsapp: '5511955550001', instagram: undefined });
    const c = await dono.post(`/api/admin/crm/leads/${l.id}/checklists`, { titulo: 'Antes da venda' });
    assert.equal(c.status, 201);
    const t = await dono.post(`/api/admin/crm/checklists/${c.json.checklist.id}/tarefas`, { texto: 'Enviar proposta' });
    assert.equal(t.json.checklist.itens.length, 1);
    const tarefa = t.json.checklist.itens[0];
    assert.equal(tarefa.feito, false);
    const feita = await dono.patch(`/api/admin/crm/tarefas/${tarefa.id}`, { feito: true });
    assert.equal(feita.json.checklist.itens[0].feito, true);
    assert.equal(feita.json.checklist.itens[0].feitoPor, 'Administrador');
    assert.ok(feita.json.checklist.itens[0].feitoEm);
    const painel = (await dono.get('/api/admin/crm/painel')).json.leads.find((x) => x.id === l.id);
    assert.deepEqual(painel.tarefas, { total: 1, feitas: 1 });
    const desfeita = await dono.patch(`/api/admin/crm/tarefas/${tarefa.id}`, { feito: false });
    assert.equal(desfeita.json.checklist.itens[0].feitoPor, null);
    assert.equal((await dono.patch(`/api/admin/crm/tarefas/${tarefa.id}`, { texto: 'Enviar proposta revisada' })).json.checklist.itens[0].texto, 'Enviar proposta revisada');
    assert.equal((await dono.patch(`/api/admin/crm/checklists/${c.json.checklist.id}`, { titulo: 'Pós-venda' })).json.checklist.titulo, 'Pós-venda');
    assert.equal((await dono.post(`/api/admin/crm/checklists/${c.json.checklist.id}/tarefas`, { texto: '' })).status, 422);
    assert.equal((await dono.patch(`/api/admin/crm/tarefas/${tarefa.id}`, {})).status, 422);
    const det = (await dono.get(`/api/admin/crm/leads/${l.id}`)).json;
    assert.ok(det.lead.historico.some((h) => /Concluiu a tarefa/.test(h.texto)));
    assert.equal(det.checklists[0].itens.length, 1);
    for (let i = 0; i < 9; i++) assert.equal((await dono.post(`/api/admin/crm/leads/${l.id}/checklists`, { titulo: `Lista ${i}` })).status, 201);
    assert.equal((await dono.post(`/api/admin/crm/leads/${l.id}/checklists`, { titulo: 'Passou' })).json.codigo, 'LIMITE_CHECKLISTS');
    assert.equal((await dono.apagar(`/api/admin/crm/tarefas/${tarefa.id}`)).json.checklist.itens.length, 0);
    assert.equal((await dono.apagar(`/api/admin/crm/checklists/${c.json.checklist.id}`)).status, 200);
    assert.equal((await dono.apagar(`/api/admin/crm/checklists/${c.json.checklist.id}`)).status, 404);
  });

  test('vendas: valor em centavos, parcelas com data fixa, soma conferida, pagar, resumo, tudo no painel', async () => {
    const l = await criar({ nome: 'Cliente que comprou', whatsapp: '5511966660001', instagram: undefined });
    const venda = {
      descricao: 'Site + consultoria',
      valorCentavos: 300_000,
      forma: 'pix',
      vendidoEm: '2026-12-09',
      parcelas: [
        { valorCentavos: 100_000, vencimento: '2026-12-10' },
        { valorCentavos: 100_000, vencimento: '2027-01-10' },
        { valorCentavos: 100_000, vencimento: '2027-02-10' },
      ],
    };
    assert.equal((await dono.post(`/api/admin/crm/leads/${l.id}/vendas`, { ...venda, parcelas: venda.parcelas.slice(0, 2) })).json.campos.parcelas.includes('precisa ser igual'), true, 'soma das parcelas tem que bater');
    for (const [mudanca, esperado] of [
      [{ forma: 'bitcoin' }, 422],
      [{ valorCentavos: 0 }, 422],
      [{ valorCentavos: 10.5 }, 422],
      [{ vendidoEm: '2026-12-11' }, 422], // futuro (hoje nos testes é 10/12/2026)
      [{ vendidoEm: '2026-02-31' }, 422],
      [{ parcelas: [] }, 422],
    ]) assert.equal((await dono.post(`/api/admin/crm/leads/${l.id}/vendas`, { ...venda, ...mudanca })).status, esperado, JSON.stringify(mudanca));
    const ok = await dono.post(`/api/admin/crm/leads/${l.id}/vendas`, venda);
    assert.equal(ok.status, 201);
    assert.equal(ok.json.movidoParaVendido, true, 'vendeu = vai para a coluna Vendido');
    assert.equal(ok.json.venda.parcelas.length, 3);
    assert.deepEqual(ok.json.venda.parcelas.map((p) => p.vencimento), ['2026-12-10', '2027-01-10', '2027-02-10']);

    const painel = (await dono.get('/api/admin/crm/painel')).json.leads.find((x) => x.id === l.id);
    assert.equal(painel.etapa, 'vendido');
    assert.deepEqual(painel.venda, { vendidoCentavos: 300_000, recebidoCentavos: 0 });

    const p1 = ok.json.venda.parcelas[0];
    const paga = await dono.post(`/api/admin/crm/parcelas/${p1.id}/pagamento`, { pago: true });
    assert.equal(paga.json.venda.parcelas[0].pagoEm, '2026-12-10', 'sem data = hoje (relógio de São Paulo)');
    assert.equal((await dono.post(`/api/admin/crm/parcelas/${p1.id}/pagamento`, { pago: true, data: '2026-12-25' })).status, 422, 'pagamento no futuro');
    assert.equal((await dono.post(`/api/admin/crm/parcelas/${ok.json.venda.parcelas[1].id}/pagamento`, { pago: true, data: '2026-12-05' })).json.venda.parcelas[1].pagoEm, '2026-12-05');

    const r = (await dono.get('/api/admin/crm/resumo')).json;
    assert.equal(r.vendas.vendas, 1);
    assert.equal(r.vendas.vendidoCentavos, 300_000);
    assert.equal(r.vendas.recebidoCentavos, 200_000);
    assert.equal(r.vendas.aReceberCentavos, 100_000);
    assert.equal(r.vendas.atrasadoCentavos, 0);
    assert.deepEqual(r.vendas.porForma, { pix: { vendas: 1, centavos: 300_000 } });
    assert.ok(r.leads.porEtapa.vendido >= 1);

    assert.equal((await dono.post(`/api/admin/crm/parcelas/${p1.id}/pagamento`, { pago: false })).json.venda.parcelas[0].pagoEm, null, 'desfazer pagamento');
    const det = (await dono.get(`/api/admin/crm/leads/${l.id}`)).json;
    assert.equal(det.vendas.length, 1);
    assert.ok(det.lead.historico.some((h) => /Registrou venda de R\$ 3\.000,00 em 3x/.test(h.texto)));

    const closer = await entrarComo(s, 'closer@exemplo.com');
    assert.equal((await closer.apagar(`/api/admin/crm/vendas/${ok.json.venda.id}`)).status, 403, 'apagar venda é do acesso total');
    assert.equal((await dono.apagar(`/api/admin/crm/vendas/${ok.json.venda.id}`)).status, 200);
    assert.equal((await dono.get('/api/admin/crm/resumo')).json.vendas.vendidoCentavos, 0);
  });

  test('resumo conta parcela vencida e não paga como atrasada', async () => {
    const l = await criar({ nome: 'Atrasado', whatsapp: '5511966660002', instagram: undefined });
    await dono.post(`/api/admin/crm/leads/${l.id}/vendas`, { valorCentavos: 20_000, forma: 'boleto', parcelas: [{ valorCentavos: 10_000, vencimento: '2026-11-01' }, { valorCentavos: 10_000, vencimento: '2027-01-01' }] });
    const r = (await dono.get('/api/admin/crm/resumo')).json.vendas;
    assert.equal(r.atrasadoCentavos, 10_000);
    assert.equal(r.aReceberCentavos, 20_000);
  });

  test('apagar cliente: só acesso total; some junto comentários, arquivos, checklists e vendas', async () => {
    const l = await criar({ nome: 'Para apagar', whatsapp: '5511977770001', instagram: undefined });
    await dono.post(`/api/admin/crm/leads/${l.id}/comentarios`, { texto: 'oi' });
    await dono.post(`/api/admin/crm/leads/${l.id}/arquivos`, arquivo('a.pdf', PDF));
    const closer = await entrarComo(s, 'closer@exemplo.com');
    assert.equal((await closer.apagar(`/api/admin/crm/leads/${l.id}`)).status, 403);
    assert.equal((await dono.apagar(`/api/admin/crm/leads/${l.id}`)).status, 200);
    assert.equal((await dono.get(`/api/admin/crm/leads/${l.id}`)).status, 404);
    assert.equal((await dono.apagar(`/api/admin/crm/leads/${l.id}`)).status, 404);
    assert.equal((await s.repo.listarComentarios(l.id)).length, 0);
    assert.equal((await s.repo.listarArquivos(l.id)).length, 0);
  });

  test('ids inválidos viram 422 (nada de consulta com texto solto) e escrita sem JSON/origem é recusada', async () => {
    assert.equal((await dono.get('/api/admin/crm/leads/nao-e-uuid')).status, 422);
    assert.equal((await dono.get("/api/admin/crm/leads/1'; drop table x;--")).status, 422);
    const semJson = await fetch(`${s.url}/api/admin/crm/leads`, { method: 'POST', headers: { Cookie: dono.cookie(), 'Content-Type': 'text/plain' }, body: JSON.stringify(novoLead()) });
    assert.equal(semJson.status, 415);
    const outraOrigem = await fetch(`${s.url}/api/admin/crm/leads`, { method: 'POST', headers: { Cookie: dono.cookie(), 'Content-Type': 'application/json', Origin: 'https://malvado.example' }, body: JSON.stringify(novoLead()) });
    assert.equal(outraOrigem.status, 403);
  });
});
