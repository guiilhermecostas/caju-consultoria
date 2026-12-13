// WhatsApp FALSO para os testes dos atendimentos automáticos: nenhum teste toca em rede nem em número real.
// `deps` vai em `whatsappDeps`; `atual()` é o socket falso (`enviados`, `digitando`, `emitir`) e `estadoAuth.registered` simula o pareamento.
export const esperar = async (cond, ms = 2000) => {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    if (await cond()) return;
    await new Promise((ok) => setTimeout(ok, 5));
  }
  throw new Error('tempo esgotado esperando a condição');
};

export function whatsappFalso() {
  const socks = [];
  const estadoAuth = { registered: false };
  const deps = {
    abrirAuth: async () => ({ state: { creds: estadoAuth, keys: {} }, salvarCreds: async () => {}, apagarTudo: async () => {} }),
    criarSocket: async () => {
      const ouvintes = {};
      const sock = {
        ev: { on: (ev, fn) => (ouvintes[ev] ??= []).push(fn) },
        user: null,
        enviados: [],
        digitando: [],
        assinaturas: [],
        emitir: (ev, dado) => (ouvintes[ev] ?? []).forEach((f) => f(dado)),
        async sendMessage(jid, c) {
          sock.enviados.push({ jid, ...c });
          return { key: { id: `BOT${sock.enviados.length}` } };
        },
        async sendPresenceUpdate(tipo, jid) {
          sock.digitando.push({ tipo, jid });
        },
        async presenceSubscribe(jid) {
          sock.assinaturas.push(jid);
        },
        async onWhatsApp(n) {
          return [{ jid: `${n}@s.whatsapp.net`, exists: true }];
        },
        async logout() {},
        end() {},
      };
      socks.push(sock);
      return sock;
    },
    gerarQr: async () => ({ tamanho: 3, linhas: ['101', '010', '101'] }),
    temSessaoGuardada: async () => estadoAuth.registered,
    apagarEmDisco: async () => {},
    agendar: () => 0,
    cancelar: () => {},
  };
  return { deps, atual: () => socks.at(-1), estadoAuth };
}
