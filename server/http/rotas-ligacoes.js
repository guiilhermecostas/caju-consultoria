import { Router } from 'express';
import { podeAcessar } from '../../shared/acesso.js';
import { ErroHttp } from '../lib/erros.js';
import { esquemaId, esquemaLigarLead, esquemaResultadoLigacao, validar } from '../lib/validacao.js';
import { MIN, exigirUma, limitarPorPessoa } from './middleware.js';

// Ligações que servem a mais de uma aba (Suporte, CRM e SDR). Já dentro do roteador do admin: exige sessão E acesso a pelo menos uma
// dessas áreas. Ligar para uma CONVERSA continua em /suporte/ligacoes (precisa da aba Suporte); ligar para um CLIENTE do CRM vale
// para quem tem CRM ou SDR. Nos dois casos o número é decidido no servidor, nunca vem do navegador.
export function rotasLigacoes({ ligacoes, limites }) {
  const r = Router();
  r.use(exigirUma('suporte', 'crm', 'sdr'));

  r.post('/cliente', limitarPorPessoa(MIN, limites.ligacoes, 'Muitas ligações em pouco tempo. Aguarde um minuto.'), async (req, res) => {
    if (!podeAcessar(req.admin, 'crm') && !podeAcessar(req.admin, 'sdr')) throw new ErroHttp(403, 'SEM_PERMISSAO', 'Você não tem acesso a esta área.');
    const { lead } = validar(esquemaLigarLead, req.body);
    res.status(201).json(await ligacoes.prepararParaLead(req.admin, lead));
  });
  r.post('/:id/resultado', limitarPorPessoa(MIN, limites.ligacoes * 4), async (req, res) => {
    res.json(await ligacoes.registrarResultado(req.admin, validar(esquemaId, req.params.id), validar(esquemaResultadoLigacao, req.body)));
  });
  r.get('/:id', limitarPorPessoa(MIN, limites.ligacoes * 4), async (req, res) => {
    res.json(await ligacoes.obter(req.admin, validar(esquemaId, req.params.id)));
  });

  return r;
}
