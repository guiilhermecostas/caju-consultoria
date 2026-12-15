import { Router } from 'express';
import { esquemaAnexo, esquemaBaixarContrato, esquemaContratoConfig, esquemaContratoEnvio, esquemaContratoNovo, esquemaProvaContrato, esquemaChecklist, esquemaComentario, esquemaDiaEncaixe, esquemaReuniaoDoCliente, esquemaEtiqueta, esquemaEtiquetaEditar, esquemaEtiquetasDoLead, esquemaId, esquemaLeadEditar, esquemaLeadMover, esquemaLeadNovo, esquemaFiltroRetornos, esquemaPagarParcela, esquemaRetornoEditar, esquemaRetornoFeito, esquemaRetornoNovo, esquemaTarefa, esquemaTarefaEditar, esquemaVenda, validar } from '../lib/validacao.js';
import { HORA, MIN, limitar } from './middleware.js';

// CRM. Já dentro do roteador do admin: exige sessão E acesso à área "crm". Cada rota valida o id (uuid) e o corpo (zod strict).
// O envio de arquivo (POST .../arquivos) é lido antes, em app.js, com limite maior e só para quem já tem sessão.
export function rotasCrm({ crm, agenda, contratos, limites }) {
  const r = Router();
  const id = (req, nome = 'id') => validar(esquemaId, req.params[nome]);

  r.get('/painel', async (req, res) => res.json(await crm.painel(req.admin)));
  r.get('/resumo', async (req, res) => res.json(await crm.resumo()));

  // leads
  r.post('/leads', limitar(MIN, limites.crmEscrita), async (req, res) => {
    const { lead, jaExistia } = await crm.criarLead(req.admin, validar(esquemaLeadNovo, req.body));
    res.status(jaExistia ? 200 : 201).json({ lead, jaExistia });
  });
  r.get('/leads/:id', async (req, res) => res.json(await crm.detalhe(id(req))));
  r.patch('/leads/:id', async (req, res) => res.json(await crm.editarLead(req.admin, id(req), validar(esquemaLeadEditar, req.body))));
  r.delete('/leads/:id', async (req, res) => res.json(await crm.removerLead(req.admin, id(req))));
  r.post('/leads/:id/mover', async (req, res) => res.json(await crm.moverLead(req.admin, id(req), validar(esquemaLeadMover, req.body))));
  r.put('/leads/:id/etiquetas', async (req, res) => res.json(await crm.definirEtiquetas(req.admin, id(req), validar(esquemaEtiquetasDoLead, req.body).ids)));

  // reunião marcada a partir do cartão do cliente (usa a agenda do encaixe; quem só tem CRM também pode, sem abrir a área Reuniões)
  r.get('/reuniao/horarios', async (req, res) => res.json(await agenda.horariosDoEncaixeNoDia(validar(esquemaDiaEncaixe, req.query).data)));
  r.post('/leads/:id/reuniao', limitar(HORA, 60, 'Muitas reuniões marcadas seguidas. Aguarde um pouco.'), async (req, res) => res.status(201).json(await crm.agendarReuniao(req.admin, id(req), validar(esquemaReuniaoDoCliente, req.body))));

  // comentários e arquivos
  r.post('/leads/:id/comentarios', limitar(MIN, limites.crmEscrita), async (req, res) => res.status(201).json(await crm.comentar(req.admin, id(req), validar(esquemaComentario, req.body).texto)));
  r.delete('/comentarios/:id', async (req, res) => res.json(await crm.removerComentario(req.admin, id(req))));
  r.post('/leads/:id/arquivos', limitar(HORA, limites.crmArquivos, 'Muitos arquivos enviados. Aguarde um pouco.'), async (req, res) => res.status(201).json(await crm.anexar(req.admin, id(req), validar(esquemaAnexo, req.body))));
  r.get('/arquivos/:id', async (req, res) => {
    const a = await crm.baixar(id(req));
    // Sempre como anexo, sem deixar o navegador "adivinhar" o tipo e sem permitir script: um arquivo enviado nunca roda no painel.
    res.set({
      'Content-Type': a.tipo,
      'Content-Disposition': `attachment; filename="arquivo"; filename*=UTF-8''${encodeURIComponent(a.nome).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
      'Content-Length': String(a.conteudo.length),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, no-store',
    });
    res.end(a.conteudo);
  });
  r.delete('/arquivos/:id', async (req, res) => res.json(await crm.removerArquivo(req.admin, id(req))));

  // contrato digital: PDF anexado ao cliente, enviado por e-mail e assinado pelo representante legal (o envio do PDF é lido antes, em app.js)
  const cabecalhosDeArquivo = (res, tipo, nome, tamanho, disposicao) =>
    res.set({
      'Content-Type': tipo,
      'Content-Disposition': `${disposicao}; filename="arquivo"; filename*=UTF-8''${encodeURIComponent(nome).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
      'Content-Length': String(tamanho),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, no-store',
    });
  r.get('/contratos/configuracao', async (req, res) => res.json(await contratos.configuracao(req.admin)));
  r.put('/contratos/configuracao', limitar(MIN, limites.contratos), async (req, res) => res.json(await contratos.configurar(req.admin, validar(esquemaContratoConfig, req.body))));
  r.get('/leads/:id/contratos', async (req, res) => res.json(await contratos.listar(req.admin, id(req))));
  r.post('/leads/:id/contratos', limitar(HORA, limites.crmArquivos, 'Muitos contratos anexados. Aguarde um pouco.'), async (req, res) => res.status(201).json(await contratos.criar(req.admin, id(req), validar(esquemaContratoNovo, req.body))));
  r.post('/contratos/:id/enviar', limitar(HORA, limites.contratos, 'Muitos envios seguidos. Aguarde um pouco.'), async (req, res) => res.json(await contratos.enviar(req.admin, id(req), validar(esquemaContratoEnvio, req.body))));
  r.post('/contratos/:id/copia', limitar(HORA, limites.contratos, 'Muitos envios seguidos. Aguarde um pouco.'), async (req, res) => res.json(await contratos.enviarCopia(req.admin, id(req), validar(esquemaContratoEnvio, req.body))));
  r.post('/contratos/:id/cancelar', limitar(MIN, limites.contratos), async (req, res) => res.json(await contratos.cancelar(req.admin, id(req))));
  r.delete('/contratos/:id', limitar(MIN, limites.contratos), async (req, res) => res.json(await contratos.remover(req.admin, id(req))));
  r.get('/contratos/:id/pdf', limitar(MIN, limites.contratos), async (req, res) => {
    const a = await contratos.baixar(req.admin, id(req), validar(esquemaBaixarContrato, req.query));
    cabecalhosDeArquivo(res, 'application/pdf', a.nome, a.conteudo.length, 'attachment').end(a.conteudo);
  });
  r.get('/contratos/:id/provas/:qual', limitar(MIN, limites.contratos), async (req, res) => {
    const p = await contratos.prova(req.admin, id(req), validar(esquemaProvaContrato, req.params.qual));
    cabecalhosDeArquivo(res, p.tipo, 'documento', p.conteudo.length, 'inline').end(p.conteudo);
  });

  // etiquetas
  r.get('/etiquetas', async (req, res) => res.json({ etiquetas: await crm.etiquetas() }));
  r.post('/etiquetas', limitar(MIN, limites.crmEscrita), async (req, res) => res.status(201).json(await crm.criarEtiqueta(req.admin, validar(esquemaEtiqueta, req.body))));
  r.patch('/etiquetas/:id', async (req, res) => res.json(await crm.editarEtiqueta(req.admin, id(req), validar(esquemaEtiquetaEditar, req.body))));
  r.delete('/etiquetas/:id', async (req, res) => res.json(await crm.removerEtiqueta(req.admin, id(req))));

  // checklists e tarefas
  r.post('/leads/:id/checklists', async (req, res) => res.status(201).json(await crm.criarChecklist(req.admin, id(req), validar(esquemaChecklist, req.body).titulo)));
  r.patch('/checklists/:id', async (req, res) => res.json(await crm.renomearChecklist(req.admin, id(req), validar(esquemaChecklist, req.body).titulo)));
  r.delete('/checklists/:id', async (req, res) => res.json(await crm.removerChecklist(req.admin, id(req))));
  r.post('/checklists/:id/tarefas', async (req, res) => res.status(201).json(await crm.criarTarefa(req.admin, id(req), validar(esquemaTarefa, req.body).texto)));
  r.patch('/tarefas/:id', async (req, res) => res.json(await crm.editarTarefa(req.admin, id(req), validar(esquemaTarefaEditar, req.body))));
  r.delete('/tarefas/:id', async (req, res) => res.json(await crm.removerTarefa(req.admin, id(req))));

  // vendas
  r.post('/leads/:id/vendas', limitar(MIN, limites.crmEscrita), async (req, res) => res.status(201).json(await crm.registrarVenda(req.admin, id(req), validar(esquemaVenda, req.body))));
  r.delete('/vendas/:id', async (req, res) => res.json(await crm.removerVenda(req.admin, id(req))));
  r.post('/parcelas/:id/pagamento', async (req, res) => res.json(await crm.marcarParcela(req.admin, id(req), validar(esquemaPagarParcela, req.body))));

  // retornos: ligar de novo ao cliente no dia e horário combinados
  r.get('/retornos/devidos', async (req, res) => res.json(await crm.retornosDevidos(req.admin)));
  r.get('/retornos', async (req, res) => res.json(await crm.retornos(req.admin, validar(esquemaFiltroRetornos, req.query))));
  r.post('/leads/:id/retornos', limitar(MIN, limites.crmEscrita), async (req, res) => res.status(201).json(await crm.marcarRetorno(req.admin, id(req), validar(esquemaRetornoNovo, req.body))));
  r.patch('/retornos/:id', async (req, res) => res.json(await crm.editarRetorno(req.admin, id(req), validar(esquemaRetornoEditar, req.body))));
  r.post('/retornos/:id/concluir', async (req, res) => res.json(await crm.concluirRetorno(req.admin, id(req), validar(esquemaRetornoFeito, req.body ?? {}))));
  r.delete('/retornos/:id', async (req, res) => res.json(await crm.removerRetorno(req.admin, id(req))));

  return r;
}
