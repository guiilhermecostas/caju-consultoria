import express, { Router } from 'express';
import { assinaturaValida } from '../lib/twilio.js';
import { MIN, limitar } from './middleware.js';

// Avisos que a Twilio manda ao servidor (formulário, sem cookie nem Origin). Quem garante que é a Twilio é a ASSINATURA
// (X-Twilio-Signature, calculada com o token de autenticação da conta); sem ela nada é lido. Fica fora do admin e do filtro de CSRF.
export function rotasTwilio({ ligacoes, config, limites }) {
  const r = Router();
  if (!config.twilio) return r; // sem Twilio configurada estas rotas nem existem (404)

  r.use(limitar(MIN, limites.twilio, 'Muitos avisos em pouco tempo.'));
  r.use(express.urlencoded({ extended: false, limit: '16kb', parameterLimit: 60 }));
  r.use((req, res, next) => {
    // A Twilio assina o endereço público exato que ela chamou: por isso usamos SITE_URL (e não o host que chegou ao servidor).
    const url = `${config.siteUrl}${req.originalUrl}`;
    if (!assinaturaValida(config.twilio.authToken, url, req.body ?? {}, req.get('x-twilio-signature'))) return res.status(403).type('text/plain').send('Assinatura inválida.');
    next();
  });

  const xml = (res, corpo) => res.type('text/xml; charset=utf-8').send(corpo);
  r.post('/voz', async (req, res) => xml(res, await ligacoes.aoDiscar(req.body)));
  r.post('/fim', async (req, res) => xml(res, await ligacoes.aoTerminar(typeof req.query.ligacao === 'string' ? req.query.ligacao : '', req.body)));
  return r;
}
