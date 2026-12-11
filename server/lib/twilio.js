// Peças da Twilio que o servidor precisa, escritas com o crypto do Node (sem o pacote "twilio", que é grande):
//  1. token de acesso do navegador (JWT HS256 com a chave de API) para o SDK de voz discar;
//  2. conferência da assinatura (X-Twilio-Signature) dos avisos que a Twilio manda ao servidor;
//  3. TwiML (as instruções que dizem à Twilio o que fazer com a ligação), com tudo escapado.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const b64url = (buf) => Buffer.from(buf).toString('base64url');

/** Identidade do navegador de cada pessoa no Twilio: só letras/números/_ e sem expor o e-mail. */
export const identidadeDe = (email) => `caju_${createHash('sha256').update(String(email).toLowerCase()).digest('hex').slice(0, 24)}`;

/**
 * Token de acesso para o SDK de voz: permite SÓ discar (não receber) pelo app TwiML da Caju, como esta identidade.
 * Formato: https://www.twilio.com/docs/iam/access-tokens
 */
export function criarTokenVoz({ accountSid, apiKeySid, apiKeySecret, appSid }, { identidade, agora, validadeSeg }) {
  const iat = Math.floor(agora.getTime() / 1000);
  const cabecalho = { typ: 'JWT', alg: 'HS256', cty: 'twilio-fpa;v=1' };
  const corpo = {
    jti: `${apiKeySid}-${iat}`,
    iss: apiKeySid,
    sub: accountSid,
    iat,
    nbf: iat,
    exp: iat + validadeSeg,
    grants: { identity: identidade, voice: { outgoing: { application_sid: appSid } } },
  };
  const texto = `${b64url(JSON.stringify(cabecalho))}.${b64url(JSON.stringify(corpo))}`;
  return `${texto}.${b64url(createHmac('sha256', apiKeySecret).update(texto).digest())}`;
}

/** Assinatura esperada: base64(HMAC-SHA1(authToken, url + parâmetros em ordem alfabética, cada um como nome+valor)). */
export function assinaturaTwilio(authToken, url, params = {}) {
  const dados = Object.keys(params)
    .sort()
    .reduce((acc, k) => acc + k + [].concat(params[k]).sort().join(''), url);
  return createHmac('sha1', authToken).update(Buffer.from(dados, 'utf8')).digest('base64');
}

/** Confere a assinatura em tempo constante. Qualquer coisa fora do formato é "inválida", nunca erro. */
export function assinaturaValida(authToken, url, params, recebida) {
  if (typeof recebida !== 'string' || recebida.length > 100) return false;
  const esperada = Buffer.from(assinaturaTwilio(authToken, url, params));
  const lida = Buffer.from(recebida);
  return esperada.length === lida.length && timingSafeEqual(esperada, lida);
}

const escapar = (v) => String(v).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);
const ATRIBUTOS_OK = /^[A-Za-z]+$/;
const atributos = (obj) =>
  Object.entries(obj)
    .map(([k, v]) => {
      if (!ATRIBUTOS_OK.test(k)) throw new Error('atributo TwiML inválido');
      return ` ${k}="${escapar(v)}"`;
    })
    .join('');

const XML = '<?xml version="1.0" encoding="UTF-8"?>';

/** Disca para `numero` mostrando `callerId`. Sem gravação; avisa `action` quando termina. */
export function twimlDiscar({ numero, callerId, action, timeoutSeg, limiteSeg }) {
  return `${XML}<Response><Dial${atributos({ callerId, answerOnBridge: 'true', timeout: timeoutSeg, timeLimit: limiteSeg, record: 'do-not-record', action, method: 'POST' })}><Number>${escapar(numero)}</Number></Dial></Response>`;
}

/** Encerra a ligação do navegador sem discar nada (pedido inválido, usado ou vencido). */
export const twimlEncerrar = () => `${XML}<Response><Hangup/></Response>`;
/** Resposta vazia (a Twilio só quer saber que recebemos). */
export const twimlVazio = () => `${XML}<Response/>`;
