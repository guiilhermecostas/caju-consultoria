import { Router } from 'express';
import { esquemaConhecimentoEditar, esquemaConhecimentoNovo, esquemaId, esquemaSdrIaMensagem, validar } from '../lib/validacao.js';
import { MIN, limitar } from './middleware.js';

// SDR IA: conversa da equipe com a IA e o conhecimento dela. Já dentro do roteador do admin (exige sessão) e protegido por
// exigirGestor (dono e acesso total) em rotas-admin.js. Cada mensagem custa dinheiro: limite por minuto aqui e teto por dia no serviço.
export function rotasSdrIa({ sdria, limites }) {
  const r = Router();
  const id = (req) => validar(esquemaId, req.params.id);

  r.get('/', async (req, res) => res.json(await sdria.historico()));
  r.post('/mensagens', limitar(MIN, limites.sdrIa, 'Muitas mensagens seguidas. Aguarde um minuto.'), async (req, res) => {
    const { texto } = validar(esquemaSdrIaMensagem, req.body);
    res.status(201).json(await sdria.conversar(req.admin, texto));
  });
  r.post('/conhecimento', limitar(MIN, limites.crmEscrita), async (req, res) => res.status(201).json(await sdria.criarConhecimento(req.admin, validar(esquemaConhecimentoNovo, req.body))));
  r.patch('/conhecimento/:id', limitar(MIN, limites.crmEscrita), async (req, res) => res.json(await sdria.editarConhecimento(id(req), validar(esquemaConhecimentoEditar, req.body))));
  r.delete('/conhecimento/:id', limitar(MIN, limites.crmEscrita), async (req, res) => res.json(await sdria.removerConhecimento(id(req))));

  return r;
}
