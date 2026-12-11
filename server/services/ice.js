// Servidores de conexão da sala de vídeo (ICE). STUN descobre o IP público; TURN retransmite o vídeo quando a rede
// do participante bloqueia a conexão direta (empresas, 4G de algumas operadoras).
// Com TURN da Cloudflare, o servidor gera credenciais TEMPORÁRIAS (12 h) usando a chave que só existe no .env;
// o navegador recebe apenas o usuário/senha temporários, nunca a chave.
const BASE = 'https://rtc.live.cloudflare.com/v1/turn/keys';
const TTL_SEGUNDOS = 12 * 3600;
const REUSO_MS = 60 * 60_000; // reaproveita as mesmas credenciais por 1 h (menos chamadas, ainda sobram 11 h de validade)
const RETENTAR_MS = 60_000; // se a Cloudflare falhar, não insiste a cada entrada

const textos = (v) => (Array.isArray(v) ? v : [v]).filter((x) => typeof x === 'string' && x.length <= 300).slice(0, 8);

/** Aceita só o formato esperado: nada que venha de fora vai direto para o navegador. */
function higienizar(lista) {
  if (!Array.isArray(lista)) return [];
  return lista
    .slice(0, 4)
    .map((s) => {
      const urls = textos(s?.urls).filter((u) => /^(stun|turn|turns):/.test(u));
      if (!urls.length) return null;
      const item = { urls };
      if (typeof s.username === 'string' && typeof s.credential === 'string') Object.assign(item, { username: s.username.slice(0, 300), credential: s.credential.slice(0, 600) });
      return item;
    })
    .filter(Boolean);
}

export function criarProvedorIce({ config, fetchFn = fetch, relogio = () => new Date(), log = console }) {
  const base = [{ urls: config.reuniao.stun }, ...(config.reuniao.turn ? [config.reuniao.turn] : [])];
  const cf = config.reuniao.cloudflare;
  let cache = null; // { ate, servidores }
  let pendente = null;

  async function gerar() {
    try {
      const r = await fetchFn(`${BASE}/${cf.keyId}/credentials/generate-ice-servers`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cf.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: TTL_SEGUNDOS }),
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const servidores = higienizar((await r.json()).iceServers);
      if (!servidores.some((s) => s.urls.some((u) => u.startsWith('turn')))) throw new Error('resposta sem servidor TURN');
      cache = { ate: +relogio() + REUSO_MS, servidores };
    } catch (e) {
      // Sem TURN a sala continua funcionando para a maioria das redes (só com STUN). Nunca loga a chave.
      log.error(`[ice] TURN da Cloudflare indisponível (${e.message}); usando só STUN por 1 min.`);
      cache = { ate: +relogio() + RETENTAR_MS, servidores: base };
    }
    return cache.servidores;
  }

  return {
    async obter() {
      if (!cf) return base;
      if (cache && cache.ate > +relogio()) return cache.servidores;
      pendente ??= gerar().finally(() => (pendente = null));
      return pendente;
    },
  };
}
