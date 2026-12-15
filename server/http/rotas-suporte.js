import { Router } from 'express';
import { ErroHttp } from '../lib/erros.js';
import { esquemaChatId, esquemaEnviarMensagem, esquemaFiltroLigacoes, esquemaId, esquemaLigar, esquemaResultadoLigacao, validar } from '../lib/validacao.js';
import { chaveZap } from '../../shared/zap.js';
import { MIN, exigirGestor, limitar, limitarPorPessoa } from './middleware.js';

// Aba Suporte (WhatsApp conectado). Já dentro do roteador do admin: exige sessão E acesso à área "suporte".
// Conectar e desconectar o número são ações do time todo, então ficam com quem tem acesso total.
export function rotasSuporte({ whatsapp, crm, ligacoes, prospeccao, followup, limites }) {
  const r = Router();

  r.get('/estado', (req, res) => res.json(whatsapp.estado()));
  r.post('/conectar', exigirGestor, limitar(MIN, limites.conexaoWhatsapp), async (req, res) => res.json(await whatsapp.conectar()));
  r.post('/desconectar', exigirGestor, async (req, res) => res.json(await whatsapp.desconectar()));

  // As etiquetas vêm do CRM (cliente com o mesmo WhatsApp). Só nome e cor: nada mais do cartão do cliente sai por aqui.
  const comEtiquetas = (mapa, c) => ({ ...c, etiquetas: mapa.get(chaveZap(c.numero)) ?? [] });

  r.get('/conversas', async (req, res) => {
    const mapa = await crm.etiquetasPorWhatsapp();
    res.json({ estado: whatsapp.estado().estado, conversas: whatsapp.conversas().map((c) => comEtiquetas(mapa, c)) });
  });
  r.get('/conversas/:id', async (req, res) => {
    const id = validar(esquemaChatId, req.params.id);
    const c = whatsapp.conversa(id);
    res.json({ ...comEtiquetas(await crm.etiquetasPorWhatsapp(), c), prospeccao: (await prospeccao.porConversa(id)) ?? (await followup.porConversa(id)) }); // o cabeçalho mostra se o atendimento automático está ativo
  });
  // "Assumir": a pessoa da equipe para o atendimento automático desta conversa (ele também para sozinho quando alguém escreve).
  r.post('/conversas/:id/assumir', limitar(MIN, limites.envioWhatsapp), async (req, res) => {
    const id = validar(esquemaChatId, req.params.id);
    if (await followup.assumir(req.admin, id)) return res.json({ ok: true }); // follow-up depois da reunião
    res.json(await prospeccao.assumir(req.admin, id));
  });
  r.post('/conversas/:id/ler', (req, res) => res.json(whatsapp.marcarLida(validar(esquemaChatId, req.params.id))));
  r.post('/conversas/:id/mensagens', limitarPorPessoa(MIN, limites.envioWhatsapp, 'Muitas mensagens em pouco tempo. Aguarde um minuto.'), async (req, res) => {
    const id = validar(esquemaChatId, req.params.id);
    const { texto } = validar(esquemaEnviarMensagem, req.body);
    res.status(201).json(await whatsapp.enviar(id, texto));
  });

  // Ligar para o cliente da conversa. O número vem da conversa NO SERVIDOR (o navegador só diz qual conversa).
  r.post('/ligacoes', limitarPorPessoa(MIN, limites.ligacoes, 'Muitas ligações em pouco tempo. Aguarde um minuto.'), async (req, res) => {
    const { conversa } = validar(esquemaLigar, req.body);
    const c = whatsapp.conversa(conversa);
    if (!c.numero) throw new ErroHttp(422, 'NUMERO_INVALIDO', 'Esta conversa não mostra o telefone do contato, então não dá para ligar por aqui.');
    res.status(201).json(await ligacoes.preparar(req.admin, { numero: c.numero, nome: c.nome ?? '' }));
  });
  r.get('/ligacoes', async (req, res) => {
    const { conversa } = validar(esquemaFiltroLigacoes, { conversa: req.query.conversa });
    const c = whatsapp.conversa(conversa);
    res.json({ configurado: ligacoes.configurado, ligacoes: c.numero ? await ligacoes.recentes(c.numero) : [] });
  });

  // Compatibilidade: antes do deploy que moveu estas duas rotas para /api/admin/ligacoes, o painel já aberto num navegador continua
  // chamando os caminhos antigos (a ligação em andamento perdia o "Como foi?" com "Recurso não encontrado"). Mesmas regras e
  // mesmo serviço; a área Suporte continua obrigatória aqui. Podem sair quando não houver mais painel aberto da versão antiga.
  r.post('/ligacoes/:id/resultado', limitarPorPessoa(MIN, limites.ligacoes * 4), async (req, res) => {
    res.json(await ligacoes.registrarResultado(req.admin, validar(esquemaId, req.params.id), validar(esquemaResultadoLigacao, req.body)));
  });
  r.get('/ligacoes/:id', limitarPorPessoa(MIN, limites.ligacoes * 4), async (req, res) => {
    res.json(await ligacoes.obter(req.admin, validar(esquemaId, req.params.id)));
  });

  return r;
}
