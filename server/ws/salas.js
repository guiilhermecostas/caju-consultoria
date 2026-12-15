// Sinalização das salas de vídeo (WebRTC em malha, até 4 pessoas). O servidor NÃO vê áudio nem vídeo: só repassa os
// "bilhetes" de conexão (offer/answer/ICE) entre os participantes, o chat e o estado de microfone/câmera.
//
// Segurança: a sala só abre com token válido de agendamento ativo e dentro da janela; Origin conferida; limites por IP;
// toda mensagem validada (zod) e com tamanho máximo; anfitrião = cookie de admin válido (nunca o que o cliente "diz").
import { randomBytes } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { z } from 'zod';
import { ehAnfitriao } from '../../shared/acesso.js';
import { LIMITES_APRESENTACAO } from '../../shared/apresentacao.js';
import { limpar } from '../lib/validacao.js';
import { lerCookie } from '../lib/seguranca.js';
import { NOME_COOKIE } from '../http/middleware.js';
import { criarProvedorIce } from '../services/ice.js';

const CAMINHO = /^\/ws\/reuniao\/([A-Za-z0-9_-]{1,80})$/;

export const CODIGOS = { INDISPONIVEL: 4001, CHEIA: 4002, REMOVIDO: 4003, ENCERRADA: 4004, PROTOCOLO: 4005 };

const bool = z.boolean();
const descricao = z.strictObject({ type: z.enum(['offer', 'answer']), sdp: z.string().max(30_000) });
const candidato = z.strictObject({
  candidate: z.string().max(2_000),
  sdpMid: z.string().max(100).nullish(),
  sdpMLineIndex: z.number().int().min(0).max(64).nullish(),
  usernameFragment: z.string().max(200).nullish(),
});
const mensagem = z.discriminatedUnion('tipo', [
  z.strictObject({ tipo: z.literal('entrar'), nome: z.string().max(200) }),
  z.strictObject({
    tipo: z.literal('signal'),
    para: z.string().max(64),
    dados: z.union([z.strictObject({ descricao }), z.strictObject({ candidato })]),
  }),
  z.strictObject({ tipo: z.literal('estado'), mic: bool, cam: bool, tela: bool }),
  z.strictObject({ tipo: z.literal('chat'), texto: z.string().max(4_000) }),
  z.strictObject({ tipo: z.literal('remover'), id: z.string().max(64) }),
  z.strictObject({ tipo: z.literal('renomear'), id: z.string().max(64), nome: z.string().max(200) }), // anfitrião corrige o nome de alguém
  z.strictObject({ tipo: z.literal('encerrar') }),
  z.strictObject({ tipo: z.literal('vendeu') }), // anfitrião: celebração para todos na sala
  // anfitrião: mostrar um PDF da biblioteca na sala, passar de página e parar. O cliente só recebe a página que está no palco.
  z.strictObject({ tipo: z.literal('apresentar'), id: z.uuid(), pagina: z.number().int().min(1).max(LIMITES_APRESENTACAO.paginaMax).optional() }),
  z.strictObject({ tipo: z.literal('pagina'), n: z.number().int().min(1).max(LIMITES_APRESENTACAO.paginaMax) }),
  z.strictObject({ tipo: z.literal('parar-apresentacao') }),
]);

/** IP real do cliente: com proxy confiável, usa o endereço colocado pelo proxy (contando de trás para frente). */
export function ipDe(req, confiarProxy) {
  const direto = req.socket.remoteAddress ?? 'desconhecido';
  if (!confiarProxy) return direto;
  const lista = String(req.headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return lista[lista.length - confiarProxy] ?? direto;
}

export function ligarWebSocket({ servidor, config, reuniao, admin, apresentacoes, relogio = () => new Date(), log = console, ice = criarProvedorIce({ config, log }), limites = {} }) {
  let avisoSemTurn = 0; // quando foi o último aviso de "sala sem TURN" no log (no máximo um a cada 10 min)
  const lim = { porIp: 10, entradasPorMin: 40, chatPor10s: 8, msgsPor10s: 400, festaMs: 6000, vivoMs: 30_000, verificaMs: 30_000, ...limites };
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });
  const salas = new Map(); // sala -> Map(id -> participante)
  const encerradas = new Set(); // salas encerradas pelo anfitrião (ninguém mais entra)
  const festas = new Map(); // sala -> horário da última celebração (evita repetir em sequência)
  const porIp = new Map(); // ip -> conexões abertas
  const entradas = new Map(); // ip -> horários das últimas tentativas
  const origens = new Set([config.siteUrl, ...config.origensPermitidas]);

  const enviar = (p, obj) => {
    if (p.ws.readyState !== 1) return;
    if (p.ws.bufferedAmount > 2_000_000) return p.ws.close(1013, 'lento'); // cliente não está consumindo
    p.ws.send(JSON.stringify(obj));
  };
  const publico = (p) => ({ id: p.id, nome: p.nome, papel: p.papel, mic: p.mic, cam: p.cam, tela: p.tela });
  const paraTodos = (sala, obj, menos) => {
    for (const p of salas.get(sala)?.values() ?? []) if (p.id !== menos) enviar(p, obj);
  };
  /** Manda o estado do palco a cada pessoa da sala: o anfitrião vê também o título; o cliente, só a página e o total. */
  const anunciarApresentacao = (sala) => {
    const e = apresentacoes.estado(sala);
    for (const q of salas.get(sala)?.values() ?? []) enviar(q, { tipo: 'apresentacao', estado: apresentacoes.visao(e, q.papel === 'anfitriao') });
  };
  /** Comandos do anfitrião para a apresentação rodam um depois do outro (o primeiro consulta o banco; o segundo não pode passar na frente). */
  const emFila = (p, tarefa) => {
    p.comandos = (p.comandos ?? Promise.resolve())
      .then(tarefa)
      .catch((e) => {
        if (e?.status !== 404) log.error('[ws] apresentação:', e?.message);
        enviar(p, { tipo: 'erro', codigo: e?.status === 404 ? 'apresentacao-inexistente' : 'apresentacao' });
      });
  };
  const origemOk = (req) => {
    const o = req.headers.origin;
    if (!o) return false; // navegadores sempre mandam; ferramentas de linha de comando não
    try {
      const u = new URL(o);
      return u.host === req.headers.host || origens.has(u.origin);
    } catch {
      return false;
    }
  };
  const negar = (socket, status, texto) => {
    socket.write(`HTTP/1.1 ${status} ${texto}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  };

  servidor.on('upgrade', (req, socket, head) => {
    const m = CAMINHO.exec((req.url ?? '').split('?')[0]);
    if (!m) return negar(socket, 404, 'Not Found');
    if (!origemOk(req)) return negar(socket, 403, 'Forbidden');
    const ip = ipDe(req, config.confiarProxy);
    const agora = Date.now();
    const recentes = (entradas.get(ip) ?? []).filter((t) => agora - t < 60_000);
    if (recentes.length >= lim.entradasPorMin || (porIp.get(ip) ?? 0) >= lim.porIp) return negar(socket, 429, 'Too Many Requests');
    recentes.push(agora);
    entradas.set(ip, recentes);
    socket.on('error', () => {});
    wss.handleUpgrade(req, socket, head, (ws) => aceitar(ws, req, m[1], ip));
  });

  async function aceitar(ws, req, sala, ip) {
    porIp.set(ip, (porIp.get(ip) ?? 0) + 1);
    const p = { id: randomBytes(8).toString('hex'), ws, sala, ip, nome: '', papel: 'convidado', mic: false, cam: false, tela: false, dentro: false, vivo: true, chat: [], msgs: [] };
    ws.on('pong', () => (p.vivo = true));
    ws.on('error', () => {});
    ws.on('close', () => {
      porIp.set(ip, Math.max(0, (porIp.get(ip) ?? 1) - 1));
      sair(p);
    });

    // Fila: mensagens que chegam enquanto a verificação (banco) ainda roda não podem se perder nem passar na frente.
    let pronto = false;
    const fila = [];
    const prazo = setTimeout(() => !p.dentro && ws.close(CODIGOS.PROTOCOLO, 'sem entrar'), 10_000);
    ws.on('message', (dados, binario) => {
      if (binario) return ws.close(1003, 'só texto');
      if (!pronto) return fila.push(dados);
      tratar(p, dados);
    });
    ws.on('close', () => clearTimeout(prazo));

    try {
      const s = await reuniao.situacao(sala);
      if (s.estado !== 'aberta' || encerradas.has(sala)) {
        enviar(p, { tipo: 'erro', codigo: encerradas.has(sala) ? 'encerrada' : s.estado });
        return ws.close(CODIGOS.INDISPONIVEL, 'indisponivel');
      }
      const sessao = await admin.sessao(lerCookie(req.headers.cookie, NOME_COOKIE));
      if (ehAnfitriao(sessao)) p.papel = 'anfitriao';
      p.ice = await ice.obter(); // pronto antes de a pessoa mandar "entrar" (credenciais TURN temporárias)
    } catch (e) {
      log.error('[ws] falha ao validar a sala:', e.message);
      return ws.close(1011, 'erro');
    }
    pronto = true;
    for (const d of fila.splice(0)) tratar(p, d);
  }

  function tratar(p, dados) {
    const agora = Date.now();
    p.msgs = p.msgs.filter((t) => agora - t < 10_000);
    if (p.msgs.push(agora) > lim.msgsPor10s) return p.ws.close(1008, 'excesso de mensagens');

    let msg;
    try {
      msg = mensagem.parse(JSON.parse(dados.toString('utf8')));
    } catch {
      return p.ws.close(CODIGOS.PROTOCOLO, 'mensagem inválida');
    }
    if (msg.tipo === 'entrar') return entrar(p, msg);
    if (!p.dentro) return p.ws.close(CODIGOS.PROTOCOLO, 'entre primeiro');
    const sala = salas.get(p.sala);

    switch (msg.tipo) {
      case 'signal': {
        const alvo = sala?.get(msg.para);
        if (alvo && alvo.id !== p.id) enviar(alvo, { tipo: 'signal', de: p.id, dados: msg.dados });
        break;
      }
      case 'estado':
        Object.assign(p, { mic: msg.mic, cam: msg.cam, tela: msg.tela });
        paraTodos(p.sala, { tipo: 'estado', id: p.id, mic: p.mic, cam: p.cam, tela: p.tela }, p.id);
        break;
      case 'chat': {
        p.chat = p.chat.filter((t) => agora - t < 10_000);
        const texto = limpar(msg.texto, true);
        if (!texto) break;
        if (p.chat.length >= lim.chatPor10s) return enviar(p, { tipo: 'erro', codigo: 'ritmo' });
        p.chat.push(agora);
        paraTodos(p.sala, { tipo: 'chat', de: p.id, nome: p.nome, texto: texto.slice(0, 1000), em: relogio().toISOString() });
        break;
      }
      case 'remover': {
        if (p.papel !== 'anfitriao') return enviar(p, { tipo: 'erro', codigo: 'sem-permissao' });
        const alvo = sala?.get(msg.id);
        if (alvo && alvo.id !== p.id) {
          enviar(alvo, { tipo: 'removido' });
          alvo.ws.close(CODIGOS.REMOVIDO, 'removido');
        }
        break;
      }
      case 'renomear': {
        if (p.papel !== 'anfitriao') return enviar(p, { tipo: 'erro', codigo: 'sem-permissao' });
        const alvo = sala?.get(msg.id);
        const nome = limpar(msg.nome).slice(0, 40);
        if (!alvo || nome.length < 1) break;
        alvo.nome = nome;
        paraTodos(p.sala, { tipo: 'renomeado', id: alvo.id, nome }); // todos, inclusive quem foi renomeado
        break;
      }
      case 'vendeu': {
        if (p.papel !== 'anfitriao') return enviar(p, { tipo: 'erro', codigo: 'sem-permissao' });
        if (agora - (festas.get(p.sala) ?? 0) < lim.festaMs) return enviar(p, { tipo: 'erro', codigo: 'ritmo' });
        festas.set(p.sala, agora);
        paraTodos(p.sala, { tipo: 'vendeu', de: p.id }); // todos, inclusive quem clicou
        break;
      }
      case 'apresentar': {
        if (p.papel !== 'anfitriao') return enviar(p, { tipo: 'erro', codigo: 'sem-permissao' });
        if (agora - (p.apresentouEm ?? 0) < 700) return enviar(p, { tipo: 'erro', codigo: 'ritmo' });
        p.apresentouEm = agora;
        emFila(p, async () => {
          if (salas.get(p.sala)?.get(p.id) !== p) return; // saiu enquanto o banco respondia
          await apresentacoes.iniciar(p.sala, msg.id, msg.pagina);
          anunciarApresentacao(p.sala);
        });
        break;
      }
      case 'pagina': {
        if (p.papel !== 'anfitriao') return enviar(p, { tipo: 'erro', codigo: 'sem-permissao' });
        emFila(p, async () => {
          const antes = apresentacoes.estado(p.sala)?.versao;
          const novo = apresentacoes.ir(p.sala, msg.n);
          if (!novo) return enviar(p, { tipo: 'erro', codigo: antes === undefined ? 'sem-apresentacao' : 'pagina-invalida' });
          if (novo.versao !== antes) anunciarApresentacao(p.sala);
        });
        break;
      }
      case 'parar-apresentacao':
        if (p.papel !== 'anfitriao') return enviar(p, { tipo: 'erro', codigo: 'sem-permissao' });
        emFila(p, async () => {
          if (apresentacoes.parar(p.sala)) anunciarApresentacao(p.sala);
        });
        break;
      case 'encerrar':
        if (p.papel !== 'anfitriao') return enviar(p, { tipo: 'erro', codigo: 'sem-permissao' });
        encerradas.add(p.sala);
        fecharSala(p.sala, 'encerrada');
        break;
    }
  }

  function entrar(p, msg) {
    if (p.dentro) return p.ws.close(CODIGOS.PROTOCOLO, 'já entrou');
    const nome = limpar(msg.nome).slice(0, 40);
    if (nome.length < 1) return p.ws.close(CODIGOS.PROTOCOLO, 'nome');
    let sala = salas.get(p.sala);
    if (sala && sala.size >= config.reuniao.maxPessoas) {
      enviar(p, { tipo: 'erro', codigo: 'cheia' });
      return p.ws.close(CODIGOS.CHEIA, 'cheia');
    }
    if (!sala) salas.set(p.sala, (sala = new Map()));
    p.nome = nome;
    p.dentro = true;
    const outros = [...sala.values()].map(publico);
    sala.set(p.id, p);
    const comTurn = p.ice.some((i) => i.urls.some((u) => /^turns?:/.test(u)));
    if (!comTurn && +relogio() - avisoSemTurn > 10 * 60_000) {
      avisoSemTurn = +relogio();
      log.warn?.('[reuniao] sala SEM servidor TURN: quem estiver em rede restrita (4G, empresa) pode não ouvir nem ver. Confira CLOUDFLARE_TURN_KEY_ID/CLOUDFLARE_TURN_API_TOKEN no servidor.');
    }
    enviar(p, { tipo: 'bemvindo', id: p.id, papel: p.papel, iceServers: p.ice, turn: comTurn, pares: outros, max: config.reuniao.maxPessoas, apresentacao: apresentacoes.visao(apresentacoes.estado(p.sala), p.papel === 'anfitriao') });
    paraTodos(p.sala, { tipo: 'entrou', par: publico(p) }, p.id);
  }

  function sair(p) {
    const sala = salas.get(p.sala);
    if (!sala || !p.dentro || sala.get(p.id) !== p) return;
    sala.delete(p.id);
    if (sala.size === 0) {
      salas.delete(p.sala);
      festas.delete(p.sala);
      apresentacoes.parar(p.sala); // sala vazia: o palco não fica para trás na memória
    } else {
      paraTodos(p.sala, { tipo: 'saiu', id: p.id });
      // Sem anfitrião não há quem passe as páginas: o palco fecha (quem volta a entrar retoma de onde parou).
      if (p.papel === 'anfitriao' && ![...sala.values()].some((q) => q.papel === 'anfitriao') && apresentacoes.parar(p.sala)) anunciarApresentacao(p.sala);
    }
  }

  function fecharSala(sala, motivo) {
    apresentacoes.parar(sala);
    for (const p of [...(salas.get(sala)?.values() ?? [])]) {
      enviar(p, { tipo: 'encerrada', motivo });
      p.ws.close(CODIGOS.ENCERRADA, motivo);
    }
  }

  // Batida de coração: derruba conexões mortas (celular que perdeu sinal) para liberar a vaga.
  const todos = () => [...salas.values()].flatMap((s) => [...s.values()]);
  const pulso = setInterval(() => {
    for (const p of todos()) {
      if (!p.vivo) {
        p.ws.terminate();
        continue;
      }
      p.vivo = false;
      p.ws.ping();
    }
    const agora = Date.now();
    for (const [ip, ts] of entradas) if (!ts.some((t) => agora - t < 60_000)) entradas.delete(ip);
  }, lim.vivoMs);

  // A janela da sala pode fechar (fim + 60 min) ou o agendamento ser cancelado com gente dentro.
  const vigia = setInterval(async () => {
    for (const sala of [...salas.keys()]) {
      try {
        const s = await reuniao.situacao(sala);
        if (s.estado !== 'aberta') fecharSala(sala, s.estado);
      } catch (e) {
        log.error('[ws] vigia:', e.message);
      }
    }
  }, lim.verificaMs);
  pulso.unref();
  vigia.unref();

  return {
    pessoas: (sala) => salas.get(sala)?.size ?? 0,
    fechar() {
      clearInterval(pulso);
      clearInterval(vigia);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
    },
  };
}
