import { Router } from 'express';
import { chaveNicho } from '../../shared/kpi.js';
import { esquemaKpi, validar } from '../lib/validacao.js';
import { MIN, limitar } from './middleware.js';

// KPI do SDR. Já dentro do roteador do admin (exige sessão) e protegido por exigirGestor (dono e acesso total) em rotas-admin.js.
// Só leitura: nenhum corpo, nenhuma escrita. O período é resolvido aqui no servidor (relógio de São Paulo), nunca pelo aparelho.
export function rotasKpi({ kpi, limites }) {
  const r = Router();

  r.get('/', limitar(MIN, limites.kpi), async (req, res) => {
    const pedido = validar(esquemaKpi, req.query);
    res.json(await kpi.painel({ ...pedido, ...(pedido.nicho ? { nicho: chaveNicho(pedido.nicho) } : {}) }));
  });

  return r;
}
