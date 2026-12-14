// Ponto de entrada: `npm run api` (desenvolvimento) ou `npm start` (produção, serve também o site em dist/).
import { criarApp } from './app.js';
import { carregarConfig } from './config.js';
import { criarMailerConsole, criarMailerResend } from './mailer/mailers.js';
import { criarRepoMemoria } from './repo/memoria.js';
import { ligarWebSocket } from './ws/salas.js';
import { criarPoolPostgres, criarRepoPostgres } from './repo/postgres.js';

const config = carregarConfig();

const pool = config.databaseUrl ? criarPoolPostgres({ url: config.databaseUrl, ssl: config.databaseSsl }) : null;
const repo = pool ? criarRepoPostgres(pool) : criarRepoMemoria(); // sem DATABASE_URL só fora de produção (config.js exige em produção)

const mailer = config.resendKey
  ? criarMailerResend({ chave: config.resendKey, remetente: config.remetente, responderPara: config.adminEmail })
  : criarMailerConsole();

if (repo.nome === 'memoria') console.warn('[aviso] DATABASE_URL ausente: usando banco EM MEMÓRIA (os dados somem ao reiniciar).');
if (mailer.nome === 'console') console.warn('[aviso] RESEND_API_KEY ausente: e-mails aparecem só no terminal.');

const app = criarApp({ config, repo, mailer, pastaSite: config.producao || process.env.SERVIR_SITE === '1' ? config.pastaSite : null });

const servidor = app.listen(config.porta, config.producao ? '0.0.0.0' : '127.0.0.1', () => {
  console.info(`Caju API em http://127.0.0.1:${config.porta} (${config.producao ? 'produção' : 'desenvolvimento'} · banco: ${repo.nome} · e-mail: ${mailer.nome} · ligações: ${config.twilio ? 'Twilio' : 'desativadas'})`);
});

const salas = ligarWebSocket({ servidor, config, ...app.locals.servicos });
app.locals.servicos.lembretes.iniciar(); // lembretes de reunião (3 h, 1 h e 20 min antes)
app.locals.servicos.prospeccao.iniciar(); // WhatsApp para quem não atendeu a ligação: abertura, lembretes e leitura do "visto"
app.locals.servicos.followup.iniciarCiclo(); // follow-up da SDR IA para quem teve reunião e não fechou
app.locals.servicos.resultados.iniciar(); // dia de fechar a venda agendada: aviso e vencimento
app.locals.servicos.sdrAuto.iniciar(); // Modo SDR da SDR IA (desligado até alguém ligar na aba SDR IA)
app.locals.servicos.avisoClienteRetornos.iniciar(); // WhatsApp ao cliente 30 min antes do retorno combinado
app.locals.servicos.avisoRetornos.iniciar(); // e-mail "hora de ligar" 5 min antes de cada retorno do CRM
app.locals.servicos.whatsapp.retomar().catch((e) => console.error('[whatsapp] não consegui retomar a sessão:', e.message)); // reconecta sozinho se já houver aparelho pareado

const encerrar = () => {
  salas.fechar();
  app.locals.servicos.lembretes.parar();
  app.locals.servicos.prospeccao.parar();
  app.locals.servicos.followup.parar();
  app.locals.servicos.resultados.parar();
  app.locals.servicos.sdrAuto.parar();
  app.locals.servicos.avisoRetornos.parar();
  app.locals.servicos.avisoClienteRetornos.parar();
  // termina as gravações de conversas pendentes ANTES de fechar o banco
  app.locals.servicos.whatsapp.encerrar().catch(() => {}).finally(() => servidor.close(() => (pool ? pool.end() : Promise.resolve()).finally(() => process.exit(0))));
};
process.on('SIGTERM', encerrar);
process.on('SIGINT', encerrar);
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e?.message ?? e));
