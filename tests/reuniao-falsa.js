// Montagem comum dos testes do resultado da reunião e do follow-up: servidor real em memória, WhatsApp FALSO e IA FALSA
// (nenhum teste toca em rede, em número real nem gasta dinheiro). Relógio: quinta 10/12/2026, 12:00 em São Paulo.
import { entrarComo, subir } from './ajuda.js';
import { esperar, whatsappFalso } from './zap-falso.js';
import { chaveZap } from '../shared/zap.js';

export const ZAP = '5511988887777';
export const JID = `${ZAP}@s.whatsapp.net`;
export const CHAT = `${ZAP}-s`;
export const CHAVE = chaveZap(ZAP);
export const MIN = 60_000;
export const HORA = 3_600_000;

/** IA falsa do follow-up: devolve o que o teste mandar, na ordem; Error vira falha do provedor. */
export function iaFalsa(respostas = []) {
  const fila = [...respostas];
  const chamadas = [];
  return {
    chamadas,
    followup: async (d) => {
      chamadas.push(d);
      const r = fila.shift();
      if (r instanceof Error) throw r;
      return { intencao: 'indefinido', motivo: null, data: null, hora: null, periodo: null, texto: null, uso: {}, ...(r ?? {}) };
    },
  };
}

export async function montar({ ia = null, sorteio = 0, configExtra, conectar = true } = {}) {
  const f = whatsappFalso();
  const agendados = [];
  const s = await subir({ whatsappDeps: f.deps, configExtra, atendimentoDeps: { agendar: () => 0 }, prospeccaoDeps: { agendar: () => 0 }, followupDeps: { ia, agendar: (fn, ms) => agendados.push({ fn, ms }), sortear: () => sorteio } });
  const dono = await entrarComo(s);
  if (conectar) {
    await dono.post('/api/admin/suporte/conectar', {});
    await esperar(() => f.atual());
    f.estadoAuth.registered = true;
    f.atual().user = { id: '5511999990000:7@s.whatsapp.net', name: 'Caju Atendimento' };
    f.atual().emitir('connection.update', { connection: 'open' });
    await esperar(async () => (await dono.get('/api/admin/suporte/estado')).json.estado === 'conectado');
  }
  const sock = f.atual();
  const fu = s.servicos.followup;
  let n = 0;
  const api = {
    s,
    dono,
    sock,
    fu,
    ia,
    agendados,
    /** Inclui uma reunião hoje às 12:30 (encaixe) e avança o relógio até ela já ter começado. */
    async reuniaoQueComecou({ hora = '12:30', whatsapp = ZAP, nome = 'Maria da Padaria', empresa = 'Padaria Pão Quente', cliente = dono } = {}) {
      const r = await cliente.post('/api/admin/encaixes', { nome, empresa, email: 'maria@padaria.com', whatsapp, data: '2026-12-10', hora });
      if (r.status !== 201) throw new Error(`encaixe falhou: ${JSON.stringify(r.json)}`);
      const inicio = new Date(r.json.agendamento.inicio);
      if (+s.relogio.t < +inicio + 10 * MIN) s.relogio.t = new Date(+inicio + 10 * MIN);
      return r.json.agendamento;
    },
    resultado: (ag, corpo, cliente = dono) => cliente.put(`/api/admin/agendamentos/${ag.id}/resultado`, corpo),
    naoVendeu: (ag, extra = {}, cliente = dono) => cliente.put(`/api/admin/agendamentos/${ag.id}/resultado`, { resultado: 'nao-vendeu', motivo: 'Achou caro', followup: true, ...extra }),
    escrever(texto, { id = `IN${++n}`, de = ZAP } = {}) {
      sock.emitir('messages.upsert', { type: 'notify', messages: [{ key: { id, remoteJid: `${de}@s.whatsapp.net`, fromMe: false }, pushName: 'Maria da Padaria', messageTimestamp: Math.floor(+s.relogio.t / 1000), message: { conversation: texto } }] });
    },
    async passarEspera() {
      const prontos = agendados.splice(0);
      for (const x of prontos) x.fn();
      await fu.aguardar();
      return prontos.map((x) => x.ms);
    },
    async conversar(texto, opcoes) {
      api.escrever(texto, opcoes);
      return api.passarEspera();
    },
    respostas: (jid = JID) => sock.enviados.filter((e) => e.jid === jid).map((e) => e.text),
    ultima: (jid = JID) => api.respostas(jid).at(-1),
    followupAtual: () => s.repo.ultimoFollowup(CHAVE),
    /** Registra "não vendeu", deixa as 2 h passarem e a SDR IA mandar a primeira mensagem. */
    async abrirFollowup(extra) {
      const ag = await api.reuniaoQueComecou();
      const r = await api.naoVendeu(ag, extra);
      if (r.status !== 200) throw new Error(`resultado falhou: ${JSON.stringify(r.json)}`);
      s.avancar(125 * MIN);
      await fu.tique();
      return ag;
    },
    leadId: async () => (await s.repo.listarLeads())[0]?.id,
    historico: async () => (await s.repo.obterLead(await api.leadId())).historico.map((h) => h.texto).join(' | '),
    fechar: () => s.fechar(),
  };
  return api;
}
