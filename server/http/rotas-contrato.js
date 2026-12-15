import { Router } from 'express';
import { esquemaAssinarContrato, validar } from '../lib/validacao.js';
import { MIN, limitar } from './middleware.js';

// Página pública de assinatura (/api/contrato/<token>): sem login. O segredo é o próprio link (256 bits, vale 14 dias, uma assinatura).
// Nada aqui lista nem procura contratos: quem não tem o link inteiro recebe sempre o mesmo 404. O PDF e os dados saem sem cache e sem
// referência (o link está no endereço da página). A assinatura (POST) é lida em app.js com um limite de corpo maior, depois de
// conferir que o link ainda aceita assinatura.
export function rotasContrato({ contratos, limites }) {
  const r = Router();
  const cabecalhos = (res) => res.set({ 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' });
  const ler = limitar(MIN, limites.contratoPublico, 'Muitos acessos seguidos. Aguarde um instante e tente de novo.');

  r.get('/:token', ler, async (req, res) => {
    cabecalhos(res);
    res.json(await contratos.abrir(req.params.token, { ip: req.ip }));
  });

  r.get('/:token/pdf', ler, async (req, res) => {
    const pdf = await contratos.pdfDoLink(req.params.token);
    cabecalhos(res);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="contrato.pdf"; filename*=UTF-8''${encodeURIComponent(pdf.nome).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
      'Content-Length': String(pdf.conteudo.length),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    res.end(pdf.conteudo);
  });

  r.post('/:token/assinar', async (req, res) => {
    cabecalhos(res);
    res.status(201).json(await contratos.assinar(req.params.token, validar(esquemaAssinarContrato, req.body), { ip: req.ip, agente: req.get('user-agent') }));
  });

  return r;
}
