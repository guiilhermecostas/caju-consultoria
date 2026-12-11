import { Router } from 'express';
import { ehAnfitriao } from '../../shared/acesso.js';
import { ErroHttp } from '../lib/erros.js';
import { lerCookie } from '../lib/seguranca.js';
import { MIN, NOME_COOKIE, limitar } from './middleware.js';

export function rotasReuniao({ reuniao, admin, limites }) {
  const r = Router();

  // Estado da sala para a página /reuniao/<sala>: antes, aberta, encerrada... e se quem pergunta é o anfitrião (admin logado).
  r.get('/:sala', limitar(MIN, limites.consulta), async (req, res) => {
    const s = await reuniao.situacao(req.params.sala);
    if (s.estado === 'nao-encontrada') throw new ErroHttp(404, 'SALA_NAO_ENCONTRADA', 'Esta sala não existe.');
    const sessao = await admin.sessao(lerCookie(req.get('cookie'), NOME_COOKIE));
    res.json({ ...s, anfitriao: ehAnfitriao(sessao) });
  });

  return r;
}
