import { Router } from 'express';
import { esquemaAbordar, esquemaBuscaSdr, esquemaLeadNovo, esquemaProcurarCnpj, validar } from '../lib/validacao.js';
import { MIN, limitar } from './middleware.js';

// Todas estas rotas ficam DENTRO do roteador do admin: só chegam aqui com sessão válida e acesso à área "sdr".
export function rotasSdr({ sdr, abordagem, crm, limites }) {
  const r = Router();

  r.get('/estado', (req, res) => res.json(sdr.estado()));

  // POST (e não GET): cada busca custa dinheiro; POST exige JSON + Origin conferida (anti-CSRF).
  r.post('/buscar', limitar(MIN, limites.sdr, 'Muitas buscas seguidas. Aguarde um minuto.'), async (req, res) => {
    const dados = validar(esquemaBuscaSdr, req.body);
    res.json(await sdr.buscar(dados));
  });

  // Pesquisa dedicada de CNPJ para as empresas que ficaram sem registro (2º pedido à IA; também custa dinheiro: POST + limite por minuto).
  r.post('/cnpj', limitar(MIN, limites.sdr, 'Muitas pesquisas seguidas. Aguarde um minuto.'), async (req, res) => {
    const dados = validar(esquemaProcurarCnpj, req.body);
    res.json(await sdr.procurarCnpjs(dados));
  });

  // Chamar no WhatsApp: o servidor manda "Olá, <saudação>! Tudo bem?" pelo número conectado e salva o contato no CRM.
  r.post('/abordar', limitar(MIN, limites.abordagem, 'Muitas abordagens seguidas. Aguarde um minuto para proteger o número.'), async (req, res) => {
    const { empresa } = validar(esquemaAbordar, req.body);
    res.json(await abordagem.abordar(req.admin, empresa));
  });

  // Guardar no CRM sem abordar agora.
  r.post('/salvar', limitar(MIN, limites.crmEscrita), async (req, res) => {
    const { empresa } = validar(esquemaAbordar, req.body);
    const { lead, jaExistia } = await crm.criarLead(req.admin, validar(esquemaLeadNovo, { ...empresa, origem: 'sdr' }));
    res.status(jaExistia ? 200 : 201).json({ lead, jaExistia });
  });

  return r;
}
