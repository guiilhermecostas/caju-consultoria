import { Router } from 'express';
import { ErroHttp } from '../lib/erros.js';
import { prepararAudioParaEnvio } from '../lib/audio-ogg.js';
import { esquemaAbrirConversa, esquemaChatId, esquemaEnviarAudio, esquemaEnviarMensagem, esquemaMsgId, esquemaFiltroLigacoes, esquemaId, esquemaLigar, esquemaResultadoLigacao, validar } from '../lib/validacao.js';
import { AUDIO_SUPORTE } from '../../shared/audio-suporte.js';
import { numeroParaLigar } from '../../shared/ligacao.js';
import { chaveZap } from '../../shared/zap.js';
import { MIN, exigirGestor, limitar, limitarPorPessoa } from './middleware.js';

// Aba Suporte (WhatsApp conectado). Já dentro do roteador do admin: exige sessão E acesso à área "suporte".
// Conectar e desconectar o número são ações do time todo, então ficam com quem tem acesso total.
export const TEXTO_ABERTURA = 'Opa';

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
  // "+": abrir conversa com um número novo e mandar o "Opa". O texto é fixo aqui; o navegador só diz o número (brasileiro, com DDD).
  r.post('/conversas', limitarPorPessoa(MIN, limites.envioWhatsapp, 'Muitas mensagens em pouco tempo. Aguarde um minuto.'), async (req, res) => {
    const { numero } = validar(esquemaAbrirConversa, req.body);
    const n = numeroParaLigar(numero);
    if (!n) throw new ErroHttp(422, 'NUMERO_INVALIDO', 'Digite um número brasileiro com DDD, por exemplo (11) 91234-5678.');
    const r2 = await whatsapp.abrirConversa(n.digitos, TEXTO_ABERTURA);
    res.status(r2.enviada ? 201 : 200).json(r2);
  });
  r.post('/conversas/:id/ler', (req, res) => res.json(whatsapp.marcarLida(validar(esquemaChatId, req.params.id))));
  r.post('/conversas/:id/mensagens', limitarPorPessoa(MIN, limites.envioWhatsapp, 'Muitas mensagens em pouco tempo. Aguarde um minuto.'), async (req, res) => {
    const id = validar(esquemaChatId, req.params.id);
    const { texto } = validar(esquemaEnviarMensagem, req.body);
    res.status(201).json(await whatsapp.enviar(id, texto));
  });

  // Recados de voz. O corpo grande (até ~4 MB em base64) só é lido DEPOIS de conferir sessão e acesso a Suporte (ver app.js).
  r.post('/conversas/:id/audios', limitarPorPessoa(MIN, limites.envioWhatsapp, 'Muitas mensagens em pouco tempo. Aguarde um minuto.'), async (req, res) => {
    const id = validar(esquemaChatId, req.params.id);
    const { audio, ondas } = validar(esquemaEnviarAudio, req.body);
    const bytes = Buffer.from(audio, 'base64');
    if (bytes.length > AUDIO_SUPORTE.maxBytesEnvio) throw new ErroHttp(413, 'AUDIO_GRANDE', 'O áudio é grande demais. Grave um recado mais curto.');
    const { ogg, segundos } = prepararAudioParaEnvio(bytes);
    if (segundos > AUDIO_SUPORTE.maxSegundos + 2) throw new ErroHttp(422, 'AUDIO_LONGO', 'O áudio passa de 5 minutos. Grave um recado mais curto.');
    res.status(201).json(await whatsapp.enviarAudio(id, { ogg, segundos, ondas }));
  });
  // Tocar o áudio de uma mensagem (do cliente ou da equipe). Aceita `Range` para o navegador poder avançar/voltar.
  r.get('/conversas/:id/mensagens/:msgId/audio', async (req, res) => {
    const id = validar(esquemaChatId, req.params.id);
    const msgId = validar(esquemaMsgId, req.params.msgId);
    const { mime, bytes } = await whatsapp.obterAudio(id, msgId);
    res.set({ 'Content-Type': mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store', 'Content-Disposition': 'inline; filename="audio"', 'Accept-Ranges': 'bytes' });
    const faixa = /^bytes=(\d*)-(\d*)$/.exec(req.get('range') ?? '');
    if (!faixa || (faixa[1] === '' && faixa[2] === '')) return res.status(200).set('Content-Length', String(bytes.length)).end(bytes);
    const total = bytes.length;
    const ini = faixa[1] === '' ? Math.max(0, total - Number(faixa[2])) : Number(faixa[1]);
    const fim = faixa[1] === '' || faixa[2] === '' ? total - 1 : Math.min(Number(faixa[2]), total - 1);
    if (ini > fim || ini >= total) return res.status(416).set('Content-Range', `bytes */${total}`).end();
    res.status(206).set({ 'Content-Range': `bytes ${ini}-${fim}/${total}`, 'Content-Length': String(fim - ini + 1) }).end(bytes.subarray(ini, fim + 1));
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
