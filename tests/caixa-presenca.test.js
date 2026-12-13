// Caixa de entrada do WhatsApp: espera o cliente terminar de digitar/gravar áudio e responde tudo numa mensagem só; áudio; presença.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ESPERA_MAX_MS, MENSAGEM_AUDIO, criarCaixaDeEntrada } from '../server/lib/caixa-de-entrada.js';
import { CHAT, HORA, JID, MIN, ZAP, montar } from './reuniao-falsa.js';
import { chaveZap } from '../shared/zap.js';

/** Caixa isolada, com WhatsApp e relógio de mentira (sem servidor): o que importa aqui é só a lógica de espera. */
function caixaSolta({ aceita = () => true } = {}) {
  const t = { agora: 1_000_000 };
  const agendados = [];
  const processados = [];
  const enviados = [];
  const estado = { escrevendo: null, mensagens: [] };
  const whatsapp = {
    digitando: async () => {},
    escrevendo: () => estado.escrevendo,
    acompanhar: () => {},
    conversa: () => ({ mensagens: estado.mensagens }),
    responder: async (id, texto) => enviados.push([id, texto]),
  };
  let n = 0;
  const caixa = criarCaixaDeEntrada({ nome: 't', whatsapp, processar: async (chat, numero, texto) => processados.push(texto), aceita, agora: () => t.agora, agendar: (fn, ms) => agendados.push({ fn, ms }), sortear: () => 0, log: { error: () => {} } });
  const msg = (texto, extra = {}) => caixa.receber({ chatId: 'c-s', numero: '5511', texto, msgId: `m${++n}`, em: t.agora, ...extra });
  const rodar = async () => {
    for (const x of agendados.splice(0)) x.fn();
    await caixa.aguardar();
  };
  return { t, caixa, msg, rodar, processados, enviados, estado, agendados };
}

describe('caixa · espera o cliente terminar de escrever', () => {
  test('digitando: não responde; quando para, responde TUDO numa vez só (texto das mensagens juntas)', async () => {
    const c = caixaSolta();
    c.msg('oi, tudo bem?');
    c.estado.escrevendo = 'digitando';
    await c.rodar();
    assert.deepEqual(c.processados, [], 'ainda digitando: segura');
    assert.equal(c.agendados.length, 1, 'reavalia daqui a pouco');
    assert.ok(c.agendados[0].ms < ESPERA_MAX_MS);
    c.msg('queria saber o preço');
    c.msg('e o prazo');
    await c.rodar();
    assert.deepEqual(c.processados, []);
    c.estado.escrevendo = null;
    await c.rodar();
    assert.deepEqual(c.processados, ['oi, tudo bem? queria saber o preço e o prazo']);
    await c.rodar();
    assert.equal(c.processados.length, 1, 'uma rodada só');
  });

  test('gravando áudio segura do mesmo jeito', async () => {
    const c = caixaSolta();
    c.msg('um minuto');
    c.estado.escrevendo = 'gravando';
    await c.rodar();
    await c.rodar();
    assert.deepEqual(c.processados, []);
    c.estado.escrevendo = null;
    await c.rodar();
    assert.deepEqual(c.processados, ['um minuto']);
  });

  test('presença que "trava" não cala o atendimento: depois de 150 s responde mesmo assim', async () => {
    const c = caixaSolta();
    c.msg('oi');
    c.estado.escrevendo = 'digitando';
    await c.rodar();
    c.t.agora += 149_000;
    await c.rodar();
    assert.deepEqual(c.processados, []);
    c.t.agora += 2_000;
    await c.rodar();
    assert.deepEqual(c.processados, ['oi']);
  });

  test('sem informação de presença (WhatsApp não manda): comportamento de antes, responde na espera de 3 a 5 s', async () => {
    const c = caixaSolta();
    c.msg('oi');
    assert.ok(c.agendados[0].ms >= 3000 && c.agendados[0].ms <= 5000);
    await c.rodar();
    assert.deepEqual(c.processados, ['oi']);
  });
});

describe('caixa · cederSeEscrevendo (o cliente escreveu enquanto a IA pensava)', () => {
  test('mensagem nova na caixa: devolve a atual para a FRENTE e a resposta sai junta', async () => {
    const c = caixaSolta();
    c.msg('achei caro');
    await c.rodar(); // processa; vamos simular que, durante o processamento, chegou outra
    c.msg('e o prazo?'); // lote novo
    assert.equal(c.caixa.cederSeEscrevendo('c-s', '5511', 'achei caro'), true);
    await c.rodar();
    assert.deepEqual(c.processados.at(-1), 'achei caro e o prazo?');
  });

  test('cliente digitando (sem mensagem nova ainda): adia e reprocessa quando ele para', async () => {
    const c = caixaSolta();
    c.estado.escrevendo = 'digitando';
    assert.equal(c.caixa.cederSeEscrevendo('c-s', '5511', 'oi'), true);
    await c.rodar();
    assert.deepEqual(c.processados, []);
    c.estado.escrevendo = null;
    await c.rodar();
    assert.deepEqual(c.processados, ['oi']);
  });

  test('ninguém escrevendo: não cede', () => {
    const c = caixaSolta();
    assert.equal(c.caixa.cederSeEscrevendo('c-s', '5511', 'oi'), false);
  });

  test('no máximo 3 adiamentos seguidos: depois responde mesmo assim', async () => {
    const c = caixaSolta();
    c.estado.escrevendo = 'digitando';
    assert.deepEqual([1, 2, 3, 4].map(() => c.caixa.cederSeEscrevendo('c-s', '5511', 'oi')), [true, true, true, false]);
    c.estado.escrevendo = null;
    await c.rodar(); // processa o que ficou na caixa
    assert.equal(c.caixa.cederSeEscrevendo('c-s', '5511', 'oi'), false);
  });
});

describe('caixa · áudio', () => {
  test('só áudio: um aviso honesto (não ouve áudio, como pedir para parar); no máximo 2 por hora', async () => {
    const c = caixaSolta();
    for (let i = 0; i < 3; i += 1) {
      c.msg('', { audio: true });
      await c.rodar();
      c.t.agora += 60_000;
    }
    assert.deepEqual(c.enviados, [['c-s', MENSAGEM_AUDIO], ['c-s', MENSAGEM_AUDIO]]);
    assert.match(MENSAGEM_AUDIO, /não consigo ouvir áudios/);
    assert.match(MENSAGEM_AUDIO, /"pare"/);
    assert.deepEqual(c.processados, [], 'o atendimento nem é acionado com áudio puro');
    c.t.agora += 3_600_000;
    c.msg('', { audio: true });
    await c.rodar();
    assert.equal(c.enviados.length, 3, 'passou uma hora: avisa de novo');
  });

  test('vários áudios seguidos = um aviso só', async () => {
    const c = caixaSolta();
    c.msg('', { audio: true });
    c.msg('', { audio: true });
    c.msg('', { audio: true });
    await c.rodar();
    assert.equal(c.enviados.length, 1);
  });

  test('texto + áudio: o texto é atendido normalmente (um "pare" escrito é sempre obedecido) e não há aviso', async () => {
    const c = caixaSolta();
    c.msg('pare de me mandar mensagem');
    c.msg('', { audio: true });
    await c.rodar();
    assert.deepEqual(c.processados, ['pare de me mandar mensagem']);
    assert.deepEqual(c.enviados, []);
  });

  test('se alguém da equipe respondeu há pouco, o aviso de áudio não sai', async () => {
    const c = caixaSolta();
    c.estado.mensagens = [{ deMim: true, auto: false, em: c.t.agora - 60_000 }];
    c.msg('', { audio: true });
    await c.rodar();
    assert.deepEqual(c.enviados, []);
  });

  test('conversa que o atendimento não aceita: áudio é ignorado', async () => {
    const c = caixaSolta({ aceita: () => false });
    c.msg('', { audio: true });
    await c.rodar();
    assert.deepEqual([c.enviados, c.processados, c.agendados.length], [[], [], 0]);
  });
});

describe('WhatsApp + follow-up · presença e áudio de ponta a ponta', () => {
  const presenca = (a, tipo) => a.sock.emitir('presence.update', { id: JID, presences: { [JID]: { lastKnownPresence: tipo } } });
  const audio = (a, id) => a.sock.emitir('messages.upsert', { type: 'notify', messages: [{ key: { id, remoteJid: JID, fromMe: false }, pushName: 'Maria', messageTimestamp: Math.floor(+a.s.relogio.t / 1000), message: { audioMessage: { ptt: true, seconds: 7 } } }] });
  const comFollowup = async (opcoes, corpo) => {
    const a = await montar(opcoes);
    try {
      await a.abrirFollowup();
      await corpo(a);
    } finally {
      await a.fechar();
    }
  };

  test('depois da nossa mensagem o servidor pede ao WhatsApp a presença do cliente', () =>
    comFollowup({}, async (a) => {
      assert.ok(a.sock.assinaturas.includes(JID));
    }));

  test('o cliente digita em duas mensagens com pausas: UMA resposta só, depois que ele para', () =>
    comFollowup({}, async (a) => {
      const antes = a.respostas().length;
      a.escrever('achei caro');
      presenca(a, 'composing');
      await a.passarEspera();
      assert.equal(a.respostas().length, antes, 'está digitando: não responde');
      a.escrever('mas gostei do projeto');
      await a.passarEspera();
      assert.equal(a.respostas().length, antes);
      presenca(a, 'paused');
      await a.passarEspera();
      assert.equal(a.respostas().length, antes + 1, 'uma resposta só');
      assert.match(a.ultima(), /investimento/);
    }));

  test('gravando áudio por mais de um minuto: continua esperando; o áudio chega e só ele gera um aviso honesto', () =>
    comFollowup({}, async (a) => {
      const antes = a.respostas().length;
      presenca(a, 'recording');
      a.s.avancar(70_000);
      audio(a, 'AUD1');
      await a.passarEspera();
      presenca(a, 'recording'); // gravando outro
      await a.passarEspera();
      assert.equal(a.respostas().length, antes, 'ainda gravando');
      presenca(a, 'paused');
      await a.passarEspera();
      assert.equal(a.respostas().length, antes + 1);
      assert.match(a.ultima(), /não consigo ouvir áudios/);
      assert.equal((await a.followupAtual()).estado, 'aguardando', 'o áudio não mexe no estado da conversa');
    }));

  test('presença que nunca "parou": depois do prazo o atendimento responde mesmo assim', () =>
    comFollowup({}, async (a) => {
      const antes = a.respostas().length;
      a.escrever('achei caro');
      presenca(a, 'composing');
      await a.passarEspera();
      a.s.avancar(50_000); // "digitando" vence sozinho
      await a.passarEspera();
      assert.equal(a.respostas().length, antes + 1);
    }));

  test('o cliente manda outra mensagem enquanto a IA pensa: o que foi pensado é descartado e a resposta sai junta, uma só', () => {
    let a;
    const chamadas = [];
    const ia = {
      chamadas,
      followup: async (d) => {
        chamadas.push(d.mensagem);
        if (chamadas.length === 1) a.escrever('e quanto tempo leva?', { id: 'DURANTE' }); // chega enquanto a IA pensa
        return { intencao: 'motivo', motivo: 'preco', data: null, hora: null, periodo: null, texto: null, uso: {} };
      },
    };
    return (async () => {
      a = await montar({ ia });
      try {
        await a.abrirFollowup();
        const antes = a.respostas().length;
        a.escrever('achei caro', { id: 'ANTES' });
        await a.passarEspera(); // a IA pensa; no meio chega a segunda
        assert.equal(a.respostas().length, antes, 'nada saiu ainda');
        await a.passarEspera();
        assert.equal(a.respostas().length, antes + 1, 'uma resposta só');
        assert.equal(chamadas.length, 2);
        assert.equal(chamadas[1], 'achei caro e quanto tempo leva?', 'a segunda rodada viu as duas, na ordem');
        assert.equal((await a.s.repo.followupAtivo(chaveZap(ZAP))).contexto.fase, 'proxima');
      } finally {
        await a.fechar();
      }
    })();
  });

  test('a equipe respondeu há pouco: áudio não gera aviso do robô', () =>
    comFollowup({}, async (a) => {
      // o follow-up acabou de abrir; a equipe escreve e o automático se cala (encerra); áudio depois não tem resposta automática
      a.s.avancar(1000);
      const r = await a.dono.post(`/api/admin/suporte/conversas/${CHAT}/mensagens`, { texto: 'Oi Maria, aqui é o Lucas' });
      assert.equal(r.status, 201);
      const antes = a.sock.enviados.length;
      audio(a, 'AUD2');
      await a.passarEspera();
      assert.equal(a.sock.enviados.length, antes);
    }));
});

void [HORA, MIN];
