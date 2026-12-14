import { Router } from 'express';
import { ehRobo } from '../services/links.js';
import { MIN, limitar } from './middleware.js';

// Link curto público (/l/<código>): só redireciona para o site pré-pronto que o servidor criou. Sem login, sem corpo, sem escrita do visitante.
export function rotasLinks({ links, limites }) {
  const r = Router();
  r.get('/:codigo', limitar(MIN, limites.links ?? 120, 'Muitos acessos seguidos. Tente de novo em instantes.'), async (req, res) => {
    const destino = await links.abrir(req.params.codigo, { contar: req.method === 'GET' && !ehRobo(req.get('user-agent')) });
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' });
    if (!destino) return res.status(404).type('text/plain; charset=utf-8').send('Link não encontrado.');
    res.redirect(302, destino);
  });
  return r;
}
