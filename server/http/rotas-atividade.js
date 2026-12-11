import { Router } from 'express';
import { esquemaAtividade, esquemaDiaAtividade, esquemaPeriodoAtividade, validar } from '../lib/validacao.js';
import { MIN, exigirDono, limitar } from './middleware.js';

// Contador de atividade. Já dentro do roteador do admin (exige sessão). Enviar eventos: qualquer pessoa logada (sobre ela mesma:
// o e-mail vem da sessão, nunca do corpo). Ver o relatório: só o dono.
export function rotasAtividade({ atividade, limites }) {
  const r = Router();

  r.post('/', limitar(MIN, limites.atividade), async (req, res) => {
    const { eventos } = validar(esquemaAtividade, req.body);
    res.json(await atividade.registrar(req.admin, eventos));
  });

  r.get('/resumo', exigirDono, async (req, res) => res.json(await atividade.resumo(validar(esquemaPeriodoAtividade, req.query))));
  r.get('/dia', exigirDono, async (req, res) => res.json(await atividade.linhaDoDia(validar(esquemaDiaAtividade, req.query))));

  return r;
}
