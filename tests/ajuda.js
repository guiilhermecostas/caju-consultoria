// Utilitários de teste: sobe o app de verdade (HTTP real) com banco e e-mail em memória e um relógio controlável.
import { criarApp } from '../server/app.js';
import { carregarConfig } from '../server/config.js';
import { criarMailerMemoria } from '../server/mailer/mailers.js';
import { criarRepoMemoria } from '../server/repo/memoria.js';
import { ligarWebSocket } from '../server/ws/salas.js';

export const ADMIN = 'admin@exemplo.com';

export const configTeste = (extra = {}) =>
  carregarConfig({ NODE_ENV: 'test', SDR_CNPJ_URL: 'http://127.0.0.1:9', ADMIN_EMAIL: ADMIN, SESSION_SECRET: 'segredo-de-teste-com-mais-de-32-caracteres!!', ...extra });

const mudo = { info() {}, warn() {}, error() {} };

/** Quinta-feira 10/12/2026, 12:00 em São Paulo. Os dias agendáveis são 11 a 17 de dezembro. */
export const AGORA_PADRAO = '2026-12-10T15:00:00Z';

export async function subir({ limites, agora = AGORA_PADRAO, pastaSite = null, log = mudo, mailerExtra, limitesWs, iceFalso, configExtra, sdrDeps, whatsappDeps, atendimentoDeps, prospeccaoDeps, sdrIaDeps, followupDeps, sdrAutoDeps } = {}) {
  const relogio = { t: new Date(agora) };
  const hora = () => new Date(relogio.t);
  const repo = criarRepoMemoria({ relogio: hora });
  const mailer = criarMailerMemoria();
  const config = configTeste(configExtra);
  const app = criarApp({
    config,
    repo,
    mailer: typeof mailerExtra === 'function' ? mailerExtra(mailer) : (mailerExtra ?? mailer), // função: recebe o mailer de memória (para quem quer só estragar um tipo de e-mail)
    relogio: hora,
    log,
    pastaSite,
    limites: { consulta: 10_000, reservas: 10_000, codigo: 10_000, entrar: 10_000, painel: 10_000, sdr: 10_000, abordagem: 10_000, conexaoWhatsapp: 10_000, envioWhatsapp: 10_000, crmEscrita: 10_000, atividade: 10_000, crmArquivos: 10_000, contratos: 10_000, contratoPublico: 10_000, contratoAssinar: 10_000, ligacoes: 10_000, twilio: 10_000, ...limites },
    sdrDeps,
    whatsappDeps,
    atendimentoDeps,
    prospeccaoDeps,
    sdrIaDeps,
    followupDeps,
    sdrAutoDeps,
  });
  const servidor = await new Promise((ok) => {
    const s = app.listen(0, '127.0.0.1', () => ok(s));
  });
  const url = `http://127.0.0.1:${servidor.address().port}`;
  const salas = ligarWebSocket({ servidor, config, ...app.locals.servicos, relogio: hora, log, limites: limitesWs, ...(iceFalso ? { ice: iceFalso } : {}) });
  return {
    url,
    salas,
    repo,
    mailer,
    servicos: app.locals.servicos,
    config,
    relogio,
    avancar: (ms) => (relogio.t = new Date(+relogio.t + ms)),
    fechar: () => {
      salas.fechar();
      servidor.closeAllConnections?.();
      return new Promise((ok) => servidor.close(ok));
    },
  };
}

/** fetch que lembra o cookie de sessão, como um navegador. */
export function cliente(url) {
  let cookie = '';
  const chamar = async (metodo, caminho, corpo, cabecalhos = {}) => {
    const r = await fetch(url + caminho, {
      method: metodo,
      headers: { ...(corpo !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...cabecalhos },
      body: corpo !== undefined ? (typeof corpo === 'string' ? corpo : JSON.stringify(corpo)) : undefined,
    });
    const setCookie = r.headers.getSetCookie?.() ?? [];
    for (const c of setCookie) {
      const par = c.split(';')[0];
      cookie = par.endsWith('=') ? '' : par;
    }
    let json = null;
    try {
      json = await r.clone().json();
    } catch {}
    return { status: r.status, json, headers: r.headers, setCookie, resposta: r };
  };
  return {
    get: (c, h) => chamar('GET', c, undefined, h),
    post: (c, b = {}, h) => chamar('POST', c, b, h),
    patch: (c, b = {}, h) => chamar('PATCH', c, b, h),
    put: (c, b = {}, h) => chamar('PUT', c, b, h),
    apagar: (c, h) => chamar('DELETE', c, {}, h),
    temCookie: () => !!cookie,
    cookie: () => cookie,
  };
}

export const reserva = (extra = {}) => ({
  nome: 'Lúcia Ferreira',
  empresa: 'Studio Lúcia',
  instagram: '@studiolucia',
  equipe: '2-5',
  faturamento: '10k-30k',
  dor: 'Perco muito tempo respondendo clientes no WhatsApp.',
  data: '2026-12-11',
  hora: '14:30',
  email: 'lucia@exemplo.com',
  whatsapp: '(11) 98888-7777',
  ...extra,
});

/** Faz o login de verdade (pede o código, lê no e-mail da memória, entra) e devolve o cliente com o cookie. */
export async function entrarComo(s, email = ADMIN) {
  const c = cliente(s.url);
  await c.post('/api/admin/codigo', { email });
  await new Promise((ok) => setTimeout(ok, 25)); // o envio roda em segundo plano
  const codigo = s.mailer.enviados.filter((m) => m.para === email && /Código de acesso/.test(m.assunto)).at(-1)?.texto.match(/\b(\d{6})\b/)?.[1];
  if (!codigo) throw new Error(`sem código para ${email}`);
  const r = await c.post('/api/admin/entrar', { email, codigo });
  if (r.status !== 200) throw new Error(`login falhou (${r.status})`);
  return c;
}
