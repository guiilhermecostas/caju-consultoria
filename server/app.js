// Monta o app Express. Recebe tudo por parâmetro (repositório, e-mail, relógio): os testes trocam essas peças
// por versões em memória, e a produção usa Supabase + Resend.
import { existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import express from 'express';
import helmet from 'helmet';
import { podeAcessar } from '../shared/acesso.js';
import { ErroHttp } from './lib/erros.js';
import { lerCookie } from './lib/seguranca.js';
import { MIN, NOME_COOKIE, limitar, protegerEscrita, semCache } from './http/middleware.js';
import { rotasAdmin } from './http/rotas-admin.js';
import { rotasAgenda } from './http/rotas-agenda.js';
import { rotasContrato } from './http/rotas-contrato.js';
import { rotasReuniao } from './http/rotas-reuniao.js';
import { rotasTwilio } from './http/rotas-twilio.js';
import { criarServicoAdmin } from './services/admin.js';
import { criarServicoAbordagem } from './services/abordagem.js';
import { criarServicoAgenda } from './services/agenda.js';
import { criarServicoAtividade } from './services/atividade.js';
import { criarServicoCrm } from './services/crm.js';
import { criarServicoApresentacoes } from './services/apresentacoes.js';
import { criarServicoContratos } from './services/contratos.js';
import { criarServicoEquipe } from './services/equipe.js';
import { criarServicoReuniao } from './services/reuniao.js';
import { criarServicoSdr } from './services/sdr.js';
import { criarServicoWhatsapp } from './services/whatsapp.js';
import { criarServicoLembretes } from './services/lembretes.js';
import { criarAtendimentoRemarcar } from './services/atendimento-remarcar.js';
import { criarConversaIa } from './services/prospeccao-ia.js';
import { criarProspeccao } from './services/prospeccao.js';
import { criarServicoSdrAuto } from './services/sdr-auto.js';
import { criarServicoLinks } from './services/links.js';
import { criarClienteSites } from './lib/parceiro-sites.js';
import { rotasLinks } from './http/rotas-links.js';
import { criarFollowup } from './services/followup.js';
import { criarServicoResultados } from './services/resultados.js';
import { criarServicoAvisoRetornos } from './services/retornos-aviso.js';
import { criarServicoAvisoClienteRetornos } from './services/retornos-cliente.js';
import { criarServicoLigacoes } from './services/ligacoes.js';
import { criarServicoMetas } from './services/metas.js';
import { semEnderecoFalso } from './mailer/mailers.js';
import { criarServicoAcoes } from './services/acoes.js';
import { criarServicoDesempenho } from './services/desempenho.js';
import { criarServicoKpi } from './services/kpi.js';
import { criarServicoSdrIa } from './services/sdr-ia.js';

const LIMITE_JSON_SDRIA = '512kb'; // 100 000 letras (cirílico = 2 bytes, emoji = 4) + escapes do JSON
const LIMITES_PADRAO = { consulta: 60, reservas: 10, codigo: 5, entrar: 10, painel: 240, sdr: 8, abordagem: 6, conexaoWhatsapp: 6, envioWhatsapp: 30, crmEscrita: 90, crmArquivos: 40, atividade: 40, ligacoes: 12, contratos: 40, contratoPublico: 60, contratoAssinar: 8, apresentacoes: 60, apresentacoesEnvio: 20, apresentacaoPagina: 240, twilio: 600, kpi: 60, desempenho: 60, sdrIa: 12 };
// O envio de arquivo vai em base64 dentro do JSON: 5 MB de arquivo = ~7 MB de texto. Só esta rota aceita corpo grande (e só com sessão).
const LIMITE_JSON_AUDIO = '4400kb'; // recado de voz (até 3 MB) em base64
const LIMITE_JSON_ARQUIVO = '7200kb';
const LIMITE_JSON_CONTRATO = '8500kb'; // PDF do contrato (até 6 MB) em base64
const LIMITE_JSON_APRESENTACAO = '20600kb'; // PDF da apresentação (até 15 MB) em base64
const LIMITE_JSON_ASSINATURA = '6mb'; // 3 fotos (até 1,3 MB cada) + a assinatura desenhada, em base64

export function criarApp({ config, repo, mailer: mailerBruto, relogio = () => new Date(), log = console, pastaSite = null, limites = {}, sdrDeps = {}, whatsappDeps = {}, atendimentoDeps = {}, prospeccaoDeps = {}, sdrIaDeps = {}, followupDeps = {}, sdrAutoDeps = {} }) {
  const lim = { ...LIMITES_PADRAO, ...limites };
  const mailer = semEnderecoFalso(mailerBruto); // cliente que combinou só pelo WhatsApp tem um e-mail "falso": nada é enviado para ele
  const agenda = criarServicoAgenda({ repo, mailer, config, relogio, log });
  const admin = criarServicoAdmin({ repo, mailer, config, relogio, log });
  const reuniao = criarServicoReuniao({ repo, config, relogio });
  const sdr = criarServicoSdr({ config, relogio, log, ...sdrDeps }); // sdrDeps: só os testes trocam rede/Google por versões falsas
  const equipe = criarServicoEquipe({ repo, mailer, config, relogio, log });
  const acoes = criarServicoAcoes({ repo, relogio, log }); // registro das ações da equipe (base do KPI)
  const crm = criarServicoCrm({ repo, equipe, agenda, acoes, relogio, log });
  const apresentacoes = criarServicoApresentacoes({ repo, log }); // PDFs que o anfitrião mostra na sala + o palco de cada sala
  const contratos = criarServicoContratos({ repo, crm, mailer, config, relogio, log }); // contrato digital: anexar ao cliente, enviar por e-mail, assinatura do representante legal
  const kpi = criarServicoKpi({ repo, equipe, relogio });
  const desempenho = criarServicoDesempenho({ repo, equipe, relogio }); // Overview do dia e desempenho por pessoa/nicho
  const sdria = criarServicoSdrIa({ repo, config, kpi, relogio, log, ...sdrIaDeps }); // o chat da equipe com a IA do SDR e o conhecimento dela
  const atividade = criarServicoAtividade({ repo, equipe, relogio, log });
  const metas = criarServicoMetas({ repo, equipe, mailer, config, relogio, log });
  const whatsapp = criarServicoWhatsapp({ config, repo, relogio, log, ...whatsappDeps }); // whatsappDeps: os testes trocam o WhatsApp real por um falso
  const abordagem = criarServicoAbordagem({ repo, whatsapp, crm, acoes, config, relogio, log });
  // Prospecção por WhatsApp depois de ligação não atendida. A IA só existe com a chave da Anthropic; prospeccaoDeps: os testes trocam a IA, a espera e o sorteio.
  const iaProspeccao = config.sdr.anthropicKey && config.prospeccao.iaPorDia > 0 ? criarConversaIa({ chave: config.sdr.anthropicKey, modelo: config.prospeccao.iaModelo, esforco: config.prospeccao.iaEsforco, objetivo: config.prospeccao.alvo }) : null;
  const prospeccao = criarProspeccao({ repo, whatsapp, crm, agenda, mailer, config, acoes, relogio, log, ia: iaProspeccao, conhecimento: sdria, ...prospeccaoDeps }); // a IA que atende os clientes usa o que a equipe ensinou
  prospeccao.ligar();
  // Resultado da reunião (vendeu / não vendeu / venda agendada) e o follow-up da SDR IA para quem não fechou. Um precisa do outro: ligados depois de criados.
  const resultados = criarServicoResultados({ repo, crm, mailer, whatsapp, acoes, config, relogio, log });
  const followup = criarFollowup({ repo, whatsapp, crm, mailer, config, relogio, log, ia: iaProspeccao, conhecimento: sdria, resultados, ...followupDeps });
  resultados.ligarFollowup(followup);
  followup.ligar();
  // Modo SDR da SDR IA: busca sozinho, cria um site pré-pronto a partir do Instagram (gerador do parceiro), encurta o link e abre a conversa de prospecção.
  // sdrAutoDeps: os testes trocam o gerador de sites, a espera, o sorteio e a conferência do site por versões falsas.
  const links = criarServicoLinks({ repo, config });
  const { cliente: depsCliente = {}, sites: sitesFalso = null, ...depsModoSdr } = sdrAutoDeps;
  const sitesParceiro = sitesFalso ?? criarClienteSites({ baseUrl: config.sdrAuto.sitesUrl, chave: config.sdrAuto.sitesChave, dominios: config.sdrAuto.sitesDominios, ...depsCliente });
  const sdrAuto = criarServicoSdrAuto({ repo, sdr, crm, prospeccao, links, sites: sitesParceiro, whatsapp, equipe, acoes, config, relogio, log, ...depsModoSdr });
  const ligacoes = criarServicoLigacoes({ repo, crm, prospeccao, acoes, config, relogio, log });
  const lembretes = criarServicoLembretes({ repo, mailer, whatsapp, config, relogio, log });
  const atendimento = criarAtendimentoRemarcar({ whatsapp, agenda, repo, crm, mailer, config, relogio, log, ...atendimentoDeps }); // atendimentoDeps: os testes controlam a espera e o sorteio
  atendimento.ligar();
  const avisoRetornos = criarServicoAvisoRetornos({ repo, equipe, mailer, config, relogio, log });
  const avisoClienteRetornos = criarServicoAvisoClienteRetornos({ repo, whatsapp, crm, config, relogio, log }); // WhatsApp ao CLIENTE 30 min antes do retorno

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.confiarProxy);

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"], // o site usa style="--d:.." em atributos
          imgSrc: ["'self'", 'data:'],
          fontSrc: ["'self'"],
          // WebSocket da sala (ws:// em dev, wss:// em produção). Com ligações ativas, o SDK de voz fala com a Twilio (sinalização e sons).
          connectSrc: ["'self'", config.siteUrl.replace(/^http/, 'ws'), ...(config.twilio ? ['https://*.twilio.com', 'wss://*.twilio.com'] : [])],
          mediaSrc: ["'self'", 'blob:', ...(config.twilio ? ['https://*.twilio.com'] : [])],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
        },
      },
      strictTransportSecurity: config.producao ? { maxAge: 15_552_000, includeSubDomains: true } : false,
      crossOriginResourcePolicy: { policy: 'same-origin' },
    }),
  );
  app.use((req, res, next) => {
    res.set('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=()');
    next();
  });

  // ── API ──
  const api = express.Router();
  api.use(semCache);
  api.use('/twilio', rotasTwilio({ ligacoes, config, limites: lim })); // avisos da Twilio: formulário assinado, sem cookie (por isso antes do filtro de CSRF)
  api.use(protegerEscrita(config.origensPermitidas));
  // Envio de arquivo do CRM: confere a sessão ANTES de ler o corpo grande (quem não está logado não consegue nem fazer o servidor processar 7 MB).
  const exigirCrmAntesDoCorpo = async (req, res, next) => {
    const u = await admin.sessao(lerCookie(req.get('cookie'), NOME_COOKIE));
    if (!u) return next(new ErroHttp(401, 'NAO_AUTENTICADO', 'Faça login para continuar.'));
    if (!podeAcessar(u, 'crm')) return next(new ErroHttp(403, 'SEM_PERMISSAO', 'Você não tem acesso a esta área.'));
    next();
  };
  api.post('/admin/crm/leads/:id/arquivos', exigirCrmAntesDoCorpo, express.json({ limit: LIMITE_JSON_ARQUIVO }));
  api.post('/admin/crm/leads/:id/contratos', exigirCrmAntesDoCorpo, express.json({ limit: LIMITE_JSON_CONTRATO }));
  // PDF da apresentação: mesma ideia (sessão e permissão ANTES de ler o corpo grande).
  api.post(
    '/admin/apresentacoes',
    async (req, res, next) => {
      const u = await admin.sessao(lerCookie(req.get('cookie'), NOME_COOKIE));
      if (!u) return next(new ErroHttp(401, 'NAO_AUTENTICADO', 'Faça login para continuar.'));
      if (!podeAcessar(u, 'apresentacao')) return next(new ErroHttp(403, 'SEM_PERMISSAO', 'Você não tem acesso a esta área.'));
      next();
    },
    express.json({ limit: LIMITE_JSON_APRESENTACAO }),
  );
  // Recado de voz no Suporte: sessão e acesso à área ANTES de ler o corpo (até ~4 MB em base64).
  api.post(
    '/admin/suporte/conversas/:id/audios',
    async (req, res, next) => {
      const u = await admin.sessao(lerCookie(req.get('cookie'), NOME_COOKIE));
      if (!u) return next(new ErroHttp(401, 'NAO_AUTENTICADO', 'Faça login para continuar.'));
      if (!podeAcessar(u, 'suporte')) return next(new ErroHttp(403, 'SEM_PERMISSAO', 'Você não tem acesso a esta área.'));
      next();
    },
    express.json({ limit: LIMITE_JSON_AUDIO }),
  );
  // Assinatura do contrato (pública, só com o link): limite por IP, depois confere que o link ainda aceita assinatura, e só então lê o corpo grande.
  api.post(
    '/contrato/:token/assinar',
    limitar(15 * MIN, lim.contratoAssinar, 'Muitas tentativas de assinatura. Aguarde alguns minutos e tente de novo.'),
    async (req, res, next) => {
      await contratos.podeAssinar(req.params.token);
      next();
    },
    express.json({ limit: LIMITE_JSON_ASSINATURA }),
  );
  // Mensagem para a SDR IA: pode trazer a legenda de um vídeo (até LIMITES_SDRIA.mensagem letras, em qualquer idioma).
  // Mesma ideia do envio de arquivo: confere a sessão ANTES de ler o corpo maior.
  api.post(
    '/admin/sdria/mensagens',
    async (req, res, next) => {
      const u = await admin.sessao(lerCookie(req.get('cookie'), NOME_COOKIE));
      if (!u) return next(new ErroHttp(401, 'NAO_AUTENTICADO', 'Faça login para continuar.'));
      next();
    },
    express.json({ limit: LIMITE_JSON_SDRIA }),
  );
  api.use(express.json({ limit: '16kb' })); // quem já foi lido acima é pulado pelo body-parser
  api.get('/saude', (req, res) => res.json({ ok: true }));
  api.use(rotasAgenda({ agenda, limites: lim }));
  api.use('/contrato', rotasContrato({ contratos, limites: lim }));
  api.use('/admin', rotasAdmin({ admin, agenda, reuniao, apresentacoes, sdr, abordagem, crm, contratos, equipe, whatsapp, ligacoes, prospeccao, followup, resultados, atividade, metas, kpi, desempenho, sdria, sdrAuto, acoes, config, limites: lim, log }));
  api.use('/reuniao', rotasReuniao({ reuniao, admin, apresentacoes, limites: lim }));
  api.use((req, res) => res.status(404).json({ codigo: 'NAO_ENCONTRADO', mensagem: 'Recurso não encontrado.' }));
  app.use('/api', api);

  // ── link curto do site pré-pronto: /l/<código> só redireciona (GET público, sem login) ──
  app.use('/l', rotasLinks({ links, limites: lim }));

  // ── site estático (produção): dist/ + painel em /admin ──
  if (pastaSite) {
    const raiz = resolve(pastaSite);
    if (!existsSync(join(raiz, 'index.html'))) throw new Error(`Pasta do site não encontrada em ${raiz}. Rode "npm run build" antes.`);
    const naoIndexar = { 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' };
    // O painel é um app instalável (PWA) com escopo /admin/: quem abre /admin (links de e-mail, favoritos) é levado para /admin/ (a #parte continua).
    app.get('/admin', (req, res, next) => {
      if (req.path.endsWith('/')) return next();
      const consulta = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
      res.set('Cache-Control', 'no-store').redirect(302, `/admin/${consulta}`);
    });
    app.get('/admin/', (req, res) => res.set(naoIndexar).sendFile(join(raiz, 'admin', 'index.html')));
    // /reuniao/<token> abre sempre a mesma página; é ela que consulta a API para saber se a sala está aberta.
    app.get('/reuniao/:sala', (req, res) => res.set(naoIndexar).sendFile(join(raiz, 'reuniao', 'index.html')));
    // /assinar/<token>: a página de assinatura do contrato (o link do e-mail). Abre sempre o mesmo HTML; é ele que consulta a API.
    app.get('/assinar/:token', (req, res) => res.set({ ...naoIndexar, 'Referrer-Policy': 'no-referrer' }).sendFile(join(raiz, 'assinar', 'index.html')));
    app.use(
      express.static(raiz, {
        dotfiles: 'ignore',
        setHeaders(res, caminho) {
          if (caminho.includes(`${sep}assets${sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable'); // nome com hash
          else res.setHeader('Cache-Control', 'no-cache');
          if (caminho.includes(`${sep}admin${sep}`) || caminho.includes(`${sep}reuniao${sep}`) || caminho.includes(`${sep}assinar${sep}`)) res.set(naoIndexar);
        },
      }),
    );
    app.use((req, res) => res.status(404).type('text/plain; charset=utf-8').send('Página não encontrada.'));
  }

  // ── erros: mensagem amigável, sem stack trace e sem dados pessoais nos logs ──
  app.use((erro, req, res, next) => {
    if (res.headersSent) return next(erro);
    if (erro instanceof ErroHttp) {
      return res.status(erro.status).json({ codigo: erro.codigo, mensagem: erro.message, ...(erro.campos ? { campos: erro.campos } : {}) });
    }
    if (erro.type === 'entity.too.large') return res.status(413).json({ codigo: 'MUITO_GRANDE', mensagem: 'Dados grandes demais.' });
    if (erro.type === 'entity.parse.failed' || erro.status === 400) return res.status(400).json({ codigo: 'REQUISICAO_INVALIDA', mensagem: 'Requisição inválida.' });
    log.error(`[erro] ${req.method} ${req.path.replace(/(\/contrato\/)[^/]+/, '$1…')}:`, erro.message); // o link do contrato é segredo: nunca vai para o log
    res.status(500).json({ codigo: 'ERRO_INTERNO', mensagem: 'Algo deu errado do nosso lado. Tente de novo em instantes.' });
  });

  app.locals.servicos = { reuniao, admin, apresentacoes, contratos, whatsapp, lembretes, avisoRetornos, avisoClienteRetornos, atendimento, prospeccao, followup, resultados, ligacoes, agenda, crm, kpi, desempenho, sdria, sdrAuto, links, acoes };
  return app;
}
