import { Router } from 'express';
import { esquemaAgendamento, validar } from '../lib/validacao.js';
import { HORA, MIN, limitar } from './middleware.js';

export function rotasAgenda({ agenda, limites }) {
  const r = Router();

  // Horários livres dos próximos 7 dias. Público, mas só mostra livre/ocupado, nunca dados de quem reservou.
  r.get('/agenda', limitar(MIN, limites.consulta), async (req, res) => {
    res.json(await agenda.obterAgenda());
  });

  r.post('/agendamentos', limitar(HORA, limites.reservas, 'Muitas tentativas de agendamento. Tente de novo mais tarde.'), async (req, res) => {
    const dados = validar(esquemaAgendamento, req.body);
    // Robô preencheu o campo-isca: finge sucesso e não grava nada.
    if (dados.site) return res.status(201).json({ ok: true, emailEnviado: false });
    const resultado = await agenda.agendar(dados);
    res.status(201).json({ ok: true, ...resultado });
  });

  return r;
}
