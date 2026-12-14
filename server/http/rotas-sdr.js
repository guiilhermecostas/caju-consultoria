import { Router } from 'express';
import { ErroHttp } from '../lib/erros.js';
import { esquemaAbordar, esquemaBuscaSdr, esquemaLeadNovo, esquemaProcurarCnpj, esquemaSalvarLote, validar } from '../lib/validacao.js';
import { MIN, limitar } from './middleware.js';

// Todas estas rotas ficam DENTRO do roteador do admin: só chegam aqui com sessão válida e acesso à área "sdr".
export function rotasSdr({ sdr, abordagem, crm, acoes, limites }) {
  const r = Router();

  r.get('/estado', (req, res) => res.json(sdr.estado()));

  // POST (e não GET): cada busca custa dinheiro; POST exige JSON + Origin conferida (anti-CSRF).
  r.post('/buscar', limitar(MIN, limites.sdr, 'Muitas buscas seguidas. Aguarde um minuto.'), async (req, res) => {
    const dados = validar(esquemaBuscaSdr, req.body);
    const noCrm = await crm.indiceDeContatos(); // quem já é cliente do CRM não aparece na lista (nada de contato repetido)
    const resposta = await sdr.buscar(dados, { conhecida: (e) => noCrm.tem(e) });
    // KPI: quem buscou, qual nicho e onde (só depois de a busca ter dado certo; o registro nunca atrasa nem derruba a resposta)
    acoes.registrar(req.admin, 'busca', { nicho: dados.segmento, regiao: dados.local, detalhes: { rodada: dados.rodada, encontradas: resposta.empresas.length, fontes: resposta.fontes.join('+') } });
    res.json(resposta);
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

  // Lista de ligações: guarda várias empresas no CRM (etapa "Primeiro contato") de uma vez. Quem já estava no CRM continua onde está.
  // Cada empresa passa pela MESMA validação do salvar individual; uma que falhe não impede as outras (volta com o motivo, na ordem pedida).
  r.post('/salvar-lote', limitar(MIN, limites.crmEscrita, 'Muitas listas seguidas. Aguarde um minuto.'), async (req, res) => {
    const { empresas } = validar(esquemaSalvarLote, req.body);
    const leads = [];
    for (const empresa of empresas) {
      try {
        const { lead, jaExistia } = await crm.criarLead(req.admin, validar(esquemaLeadNovo, { ...empresa, origem: 'sdr' }));
        leads.push({ leadId: lead.id, jaExistia });
      } catch (erro) {
        if (!(erro instanceof ErroHttp)) throw erro; // falha inesperada: não esconde
        leads.push({ erro: erro.message, codigo: erro.codigo });
      }
    }
    const salvos = leads.filter((l) => l.leadId);
    if (salvos.length) acoes.registrar(req.admin, 'lista-ligacoes', { nicho: empresas[0]?.nicho, regiao: empresas[0]?.regiao, detalhes: { total: salvos.length, novas: salvos.filter((l) => !l.jaExistia).length } });
    res.json({ leads });
  });

  return r;
}
