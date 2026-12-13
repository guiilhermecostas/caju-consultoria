import { Router } from 'express';
import { esquemaDesempenho, validar } from '../lib/validacao.js';
import { MIN, exigirGestor, limitar } from './middleware.js';

// Overview (o dia de hoje) e desempenho por pessoa/nicho. Só leitura; nada vem do navegador além do período.
// Já dentro do roteador do admin (exige sessão). O Overview é de todos os logados (o valor dos contratos só aparece para
// quem tem acesso total); o desempenho por pessoa e nicho é protegido por `exigirGestor` em rotas-admin.js.
export function rotasDesempenho({ desempenho, limites }) {
  const r = Router();

  r.get('/overview', limitar(MIN, limites.desempenho), async (req, res) => {
    res.json(await desempenho.overview(req.admin));
  });

  r.get('/desempenho', exigirGestor, limitar(MIN, limites.desempenho), async (req, res) => {
    res.json(await desempenho.porEquipe(validar(esquemaDesempenho, req.query)));
  });

  return r;
}
