import { Router } from 'express';
import { esquemaConhecimentoEditar, esquemaConhecimentoNovo, esquemaId, esquemaModoSdr, esquemaSdrIaMensagem, validar } from '../lib/validacao.js';
import { MIN, exigirGestor, limitar } from './middleware.js';

// SDR IA: conversas (PÚBLICAS: toda a equipe logada vê, aprende e ensina) e o conhecimento da IA. Já dentro do roteador do admin (exige sessão).
// Só dono e acesso total mudam o que ela aprendeu (liga/desliga, edita, apaga). Cada mensagem custa dinheiro: limite por minuto aqui e tetos por dia no serviço.
export function rotasSdrIa({ sdria, sdrAuto, limites }) {
  const r = Router();
  const id = (req) => validar(esquemaId, req.params.id);

  r.get('/', async (req, res) => res.json(await sdria.historico(req.admin)));
  r.get('/conversas/:id', async (req, res) => res.json(await sdria.abrirConversa(id(req))));
  r.post('/mensagens', limitar(MIN, limites.sdrIa, 'Muitas mensagens seguidas. Aguarde um minuto.'), async (req, res) => {
    const { texto, conversaId } = validar(esquemaSdrIaMensagem, req.body);
    res.status(201).json(await sdria.conversar(req.admin, { texto, conversaId }));
  });
  r.post('/conhecimento', exigirGestor, limitar(MIN, limites.crmEscrita), async (req, res) => res.status(201).json(await sdria.criarConhecimento(req.admin, validar(esquemaConhecimentoNovo, req.body))));
  r.patch('/conhecimento/:id', exigirGestor, limitar(MIN, limites.crmEscrita), async (req, res) => res.json(await sdria.editarConhecimento(req.admin, id(req), validar(esquemaConhecimentoEditar, req.body))));
  r.delete('/conhecimento/:id', exigirGestor, limitar(MIN, limites.crmEscrita), async (req, res) => res.json(await sdria.removerConhecimento(req.admin, id(req))));

  // Modo SDR (prospecção automática com site pré-pronto): toda a equipe vê o andamento; só dono e acesso total ligam, desligam e escolhem a busca (também conferido no serviço).
  r.get('/modo-sdr', async (req, res) => res.json(await sdrAuto.estado(req.admin)));
  r.put('/modo-sdr', exigirGestor, limitar(MIN, limites.crmEscrita), async (req, res) => {
    const { ligado, segmento, local, filtros } = validar(esquemaModoSdr, req.body);
    res.json(await sdrAuto.configurar(req.admin, { ligado, segmento, local, filtros }));
  });

  return r;
}
