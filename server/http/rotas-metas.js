import { Router } from 'express';
import { esquemaId, esquemaMetaEditar, esquemaMetaNova, esquemaProgressoMeta, validar } from '../lib/validacao.js';
import { MIN, exigirGestor, limitar } from './middleware.js';

// Metas da equipe. Qualquer pessoa logada vê as SUAS metas e marca o andamento das manuais; o resto é do gestor (acesso total).
// O serviço confere de novo quem pode o quê (e responde 404, não 403, para meta de outra pessoa: não revela que existe).
export function rotasMetas({ metas, limites }) {
  const r = Router();
  const escrita = limitar(MIN, limites.crmEscrita);
  const id = (req) => validar(esquemaId, req.params.id);

  r.get('/minhas', async (req, res) => res.json(await metas.minhas(req.admin)));
  r.get('/', exigirGestor, async (req, res) => res.json(await metas.todas(req.admin, { responsavel: typeof req.query.responsavel === 'string' && req.query.responsavel ? req.query.responsavel.toLowerCase().slice(0, 254) : null })));
  r.post('/', exigirGestor, escrita, async (req, res) => res.status(201).json(await metas.criar(req.admin, validar(esquemaMetaNova, req.body))));
  r.get('/:id', async (req, res) => res.json(await metas.obter(req.admin, id(req))));
  r.patch('/:id', exigirGestor, escrita, async (req, res) => res.json(await metas.editar(req.admin, id(req), validar(esquemaMetaEditar, req.body))));
  r.delete('/:id', exigirGestor, escrita, async (req, res) => res.json(await metas.remover(req.admin, id(req))));
  r.post('/:id/progresso', escrita, async (req, res) => res.json(await metas.registrarProgresso(req.admin, id(req), validar(esquemaProgressoMeta, req.body))));

  return r;
}
