import { Router } from 'express';
import { esquemaConvite, esquemaEditarMembro, esquemaId, validar } from '../lib/validacao.js';
import { HORA, exigirGestor, limitar } from './middleware.js';

// Equipe do painel: só quem tem acesso total entra aqui (e o serviço confere de novo as regras finas).
export function rotasEquipe({ equipe }) {
  const r = Router();
  r.use(exigirGestor);

  r.get('/', async (req, res) => res.json({ pessoas: await equipe.listar(req.admin) }));
  r.post('/', limitar(HORA, 30, 'Muitos convites seguidos. Aguarde um pouco.'), async (req, res) => {
    res.status(201).json(await equipe.convidar(req.admin, validar(esquemaConvite, req.body)));
  });
  r.patch('/:id', async (req, res) => res.json(await equipe.atualizar(req.admin, validar(esquemaId, req.params.id), validar(esquemaEditarMembro, req.body))));
  r.delete('/:id', async (req, res) => res.json(await equipe.remover(req.admin, validar(esquemaId, req.params.id))));
  r.post('/:id/convite', limitar(HORA, 30, 'Muitos convites seguidos. Aguarde um pouco.'), async (req, res) => res.json(await equipe.reenviarConvite(req.admin, validar(esquemaId, req.params.id))));

  return r;
}
