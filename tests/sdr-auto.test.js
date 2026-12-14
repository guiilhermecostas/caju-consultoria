// Modo SDR da SDR IA, de ponta a ponta: ligar → buscar → escolher uma empresa ABERTA → site pré-pronto → link curto → WhatsApp → videochamada.
// Tudo FALSO (Claude, gerador de sites do parceiro, WhatsApp): nenhum teste toca em rede, em número real nem gasta dinheiro.
// Relógio: quinta 10/12/2026, 12:00 em São Paulo.
import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { cliente, entrarComo, subir, ADMIN } from './ajuda.js';
import { esperar, whatsappFalso } from './zap-falso.js';
import { chaveUrl } from '../server/services/claude-leads.js';
import { ErroSites } from '../server/lib/parceiro-sites.js';
import { chaveZap } from '../shared/zap.js';

const MIN = 60_000;
const CHAVE_IA = 'sk-ant-chave-secreta-de-teste-que-nunca-pode-vazar';
const CHAVE_SITES = 'chave-secreta-do-parceiro-que-nunca-pode-vazar';
const ABERTA = Object.fromEntries(['seg', 'ter', 'qua', 'qui', 'sex', 'sab', 'dom'].map((d) => [d, '09:00-18:00']));
const FECHADA_AGORA = Object.fromEntries(['seg', 'ter', 'qua', 'qui', 'sex', 'sab', 'dom'].map((d) => [d, '18:00-23:00'])); // às 12h está fechada; às 18h30 abre
const BR = (n) => `55119${String(88880000 + n)}`;

/** Item como o Claude devolve (o servidor refaz toda a higienização). */
const item = (nome, n, extra = {}) => ({ nome, categoria: 'Barbearia', endereco: `Rua ${nome}, ${n}`, telefone: null, site: null, instagram: `@${nome.toLowerCase().replace(/[^a-z]/g, '')}`, whatsapp: BR(n), horarios: ABERTA, fontes: [`https://fonte.example/${encodeURIComponent(nome)}`], observacao: 'ok', ...extra });

function iaBusca(itens = []) {
  const ia = { itens, pedidos: [], buscar: async (pedido) => {
    ia.pedidos.push(pedido);
    const lista = ia.itens.splice(0);
    return { itens: lista, urls: new Set(lista.flatMap((x) => x.fontes).map(chaveUrl)), uso: { entrada: 1, saida: 1, pesquisas: 1 } };
  } };
  return ia;
}

function sitesFalso() {
  const f = {
    configurado: true,
    chamadas: [],
    publicados: [],
    falhar: 0,
    erro: null,
    async criarPorLink(d) {
      f.chamadas.push(d);
      if (f.falhar > 0) {
        f.falhar -= 1;
        throw f.erro ?? new ErroSites('rede', 'Não consegui falar com o gerador de sites.');
      }
      return `job${f.chamadas.length}`;
    },
    async aguardarSite(job) {
      return `slug-${job}`;
    },
    async publicar(slug, nome) {
      f.publicados.push({ slug, nome });
      return `https://${nome}.vercel.app`;
    },
  };
  return f;
}

async function montar({ itens = [], configExtra, agora, noAr = true, ia = null, semChaveSites = false, lugares = null } = {}) {
  const f = whatsappFalso();
  const busca = iaBusca(itens);
  const sites = sitesFalso();
  sites.configurado = !semChaveSites;
  const agendados = [];
  const noArFalso = { ok: noAr, chamadas: [] };
  const s = await subir({
    agora,
    whatsappDeps: f.deps,
    configExtra: { PROSPECCAO_ALVO: 'reuniao', ANTHROPIC_API_KEY: CHAVE_IA, ...(semChaveSites ? {} : { PAINEL_SITES_API_KEY: CHAVE_SITES }), ...configExtra },
    sdrDeps: { clienteIa: busca, ...(lugares ? { clienteMaps: lugares } : {}), baixarHtml: async () => ({ status: 200, html: '' }) },
    atendimentoDeps: { agendar: () => 0 },
    prospeccaoDeps: { ia, agendar: (fn, ms) => agendados.push({ fn, ms }), sortear: () => 0 },
    sdrAutoDeps: { sites, esperar: async () => {}, sortear: () => 0, aleatorio: () => 'abc123', baixarHtml: async (url) => (noArFalso.chamadas.push(url), { status: noArFalso.ok ? 200 : 502, html: '' }) },
  });
  const dono = await entrarComo(s);
  await dono.post('/api/admin/suporte/conectar', {});
  await esperar(() => f.atual());
  f.estadoAuth.registered = true;
  f.atual().user = { id: '5511999990000:7@s.whatsapp.net', name: 'Caju Atendimento' };
  f.atual().emitir('connection.update', { connection: 'open' });
  await esperar(async () => (await dono.get('/api/admin/suporte/estado')).json.estado === 'conectado');
  const sock = f.atual();
  const auto = s.servicos.sdrAuto;
  const prosp = s.servicos.prospeccao;
  let n = 0;
  const api = {
    s, dono, sock, auto, prosp, busca, sites, agendados, noAr: noArFalso,
    ligar: (corpo = {}) => dono.put('/api/admin/sdria/modo-sdr', { ligado: true, segmento: 'Barbearia', local: 'Tatuapé, São Paulo', ...corpo }),
    estado: async () => (await dono.get('/api/admin/sdria/modo-sdr')).json,
    /** Um ciclo do modo SDR e, em seguida, o ciclo da prospecção (que de fato manda a mensagem). */
    async ciclo() {
      const ok = await auto.tique();
      await prosp.tique();
      return ok;
    },
    enviadas: () => sock.enviados.map((e) => e.text),
    escrever(texto, numero) {
      sock.emitir('messages.upsert', { type: 'notify', messages: [{ key: { id: `IN${++n}`, remoteJid: `${numero}@s.whatsapp.net`, fromMe: false }, pushName: 'Cliente', messageTimestamp: Math.floor(+s.relogio.t / 1000), message: { conversation: texto } }] });
    },
    async responder(texto, numero) {
      api.escrever(texto, numero);
      for (const x of agendados.splice(0)) x.fn();
      await prosp.aguardar();
    },
    fila: (estados = ['espera', 'criando', 'site-pronto', 'enviada', 'descartada']) => s.repo.listarFilaSdrAuto({ estados }),
    fechar: () => s.fechar(),
  };
  return api;
}

describe('o modo SDR começa desligado e só dono/acesso total mexem nele', () => {
  let a;
  after(() => a?.fechar());

  test('desligado por padrão: o painel mostra as regras fixas e nada acontece sozinho', async () => {
    a = await montar({ itens: [item('Barbearia Um', 1)] });
    const e = await a.estado();
    assert.equal(e.ligado, false);
    assert.equal(e.disponivel, true);
    assert.equal(e.podeGerir, true);
    assert.deepEqual(e.regrasFixas, ['Tem Instagram', 'Tem WhatsApp', 'Está aberta no momento do envio']);
    assert.equal(e.intervaloMin, 10);
    assert.equal(e.hoje.enviadas, 0);
    for (let i = 0; i < 3; i += 1) await a.ciclo();
    assert.equal(a.busca.pedidos.length, 0, 'sem busca (e sem gastar dinheiro)');
    assert.equal(a.sites.chamadas.length, 0);
    assert.equal(a.sock.enviados.length, 0);
    assert.equal((await a.fila()).length, 0);
  });

  test('colaborador comum vê o andamento, mas não liga, não desliga e não muda a busca; a chave do parceiro nunca aparece', async () => {
    await a.dono.post('/api/admin/equipe', { email: 'sara@exemplo.com', nome: 'Sara SDR', papel: 'membro', funcao: 'sdr', permissoes: ['sdr'] });
    const sara = await entrarComo(a.s, 'sara@exemplo.com');
    const ver = await sara.get('/api/admin/sdria/modo-sdr');
    assert.equal(ver.status, 200);
    assert.equal(ver.json.podeGerir, false);
    const tenta = await sara.put('/api/admin/sdria/modo-sdr', { ligado: true, segmento: 'Barbearia', local: 'Tatuapé' });
    assert.equal(tenta.status, 403);
    assert.equal((await a.estado()).ligado, false);
    assert.equal(JSON.stringify(ver.json).includes(CHAVE_SITES), false);
    assert.equal(JSON.stringify(await a.estado()).includes(CHAVE_SITES), false);
    assert.equal((await cliente(a.s.url).get('/api/admin/sdria/modo-sdr')).status, 401, 'sem login não vê nada');
  });

  test('a tela não consegue desligar as regras fixas: campo de Instagram/WhatsApp/funcionamento é recusado', async () => {
    for (const filtros of [{ instagram: 'qualquer' }, { whatsapp: 'sem' }, { funcionamento: 'qualquer' }]) {
      const r = await a.ligar({ filtros });
      assert.equal(r.status, 422, JSON.stringify(filtros));
    }
    assert.equal((await a.ligar({ segmento: '' })).status, 422, 'precisa de nicho');
    assert.equal((await a.ligar({ local: '' })).status, 422, 'precisa de região');
    assert.equal((await a.estado()).ligado, false);
  });

  test('sem a chave do gerador de sites o modo não liga e diz o que falta (e sem a chave do Claude também)', async () => {
    const b = await montar({ semChaveSites: true });
    try {
      const r = await b.ligar();
      assert.equal(r.status, 422);
      assert.equal(r.json.codigo, 'MODO_SDR_INDISPONIVEL');
      assert.match(r.json.mensagem, /PAINEL_SITES_API_KEY/);
      const e = await b.estado();
      assert.equal(e.disponivel, false);
      assert.equal(e.ligado, false);
      assert.match(e.pendencias[0], /PAINEL_SITES_API_KEY/);
    } finally {
      await b.fechar();
    }
    const c = await montar({ configExtra: { PROSPECCAO_ALVO: 'retorno' } });
    try {
      assert.match((await c.ligar()).json.mensagem, /PROSPECCAO_ALVO=reuniao/, 'o modo marca videochamada');
    } finally {
      await c.fechar();
    }
  });
});

describe('ligado: busca, escolhe uma empresa aberta, cria o site, encurta o link e manda o WhatsApp', () => {
  let a;
  after(() => a?.fechar());

  test('a busca pede Instagram + WhatsApp + aberta agora; só entram na fila quem tem os dois e horário conhecido; quem já é do CRM nem entra', async () => {
    a = await montar({
      itens: [
        item('Aberta Um', 1),
        item('Fechada Dois', 2, { horarios: FECHADA_AGORA }),
        item('Sem Insta Tres', 3, { instagram: null }),
        item('Sem Zap Quatro', 4, { whatsapp: null }),
        item('Sem Horario Cinco', 5, { horarios: null }),
        item('Ja No Crm Seis', 6),
      ],
    });
    await a.dono.post('/api/admin/crm/leads', { nome: 'Cliente antigo', whatsapp: BR(6) });
    const r = await a.ligar({ filtros: { site: 'qualquer' } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.ligado, true);
    assert.equal(r.json.segmento, 'Barbearia');
    assert.equal(a.busca.pedidos.length, 0, 'ligar não gasta busca: quem faz isso é o ciclo');

    assert.equal(await a.auto.tique(), true);
    assert.equal(a.busca.pedidos.length, 1);
    const pedido = a.busca.pedidos[0];
    assert.equal(pedido.segmento, 'Barbearia');
    assert.equal(pedido.local, 'Tatuapé, São Paulo');
    assert.deepEqual([pedido.filtros.instagram, pedido.filtros.whatsapp, pedido.filtros.funcionamento, pedido.filtros.semHorario], ['com', 'com', 'agora', false]);

    const nomes = (await a.fila()).map((i) => [i.nome, i.estado]);
    assert.deepEqual(nomes.sort(), [['Aberta Um', 'enviada'], ['Fechada Dois', 'espera']]);
  });

  test('o site é criado a partir do Instagram da empresa (só dados verdadeiros) e publicado com nome único', () => {
    assert.equal(a.sites.chamadas.length, 1, 'um site só, para quem foi escolhido');
    const c = a.sites.chamadas[0];
    assert.equal(c.usuario, 'abertaum');
    assert.equal(c.whatsapp, '(11) 98888-0001');
    assert.equal(c.bio, 'Aberta Um. Barbearia. Endereço: Rua Aberta Um, 1');
    assert.deepEqual(a.sites.publicados.map((p) => p.nome), ['aberta-um-abc123']);
  });

  test('o cliente vai para o CRM em "Primeiro contato", com nicho e região, e o modo vira o SDR dele', async () => {
    const leads = await a.s.repo.listarLeads();
    const lead = leads.find((l) => l.whatsapp === BR(1));
    assert.ok(lead);
    assert.deepEqual([lead.etapa, lead.origem, lead.nicho, lead.regiao, lead.instagram, lead.sdr_email], ['primeiro-contato', 'sdr', 'Barbearia', 'Tatuapé, São Paulo', 'abertaum', ADMIN]);
  });

  test('a mensagem sai pelo WhatsApp: assistente virtual, só o link CURTO (nunca o endereço longo), convite para a videochamada', async () => {
    assert.equal(a.sock.enviados.length, 0, 'ainda não saiu: quem manda é a prospecção');
    await a.prosp.tique();
    assert.equal(a.sock.enviados.length, 1);
    const [m] = a.sock.enviados;
    assert.equal(m.jid, `${BR(1)}@s.whatsapp.net`);
    assert.match(m.text, /assistente virtual da Caju/i);
    assert.match(m.text, /videochamada/i);
    const links = m.text.match(/https?:\/\/\S+/g);
    assert.equal(links.length, 1);
    assert.match(links[0], /^http:\/\/127\.0\.0\.1:5173\/l\/[0-9A-Za-z]{8}$/, 'link curto do próprio site');
    assert.doesNotMatch(m.text, /vercel\.app/);
    const p = await a.s.repo.ultimaProspeccao(chaveZap(BR(1)));
    assert.equal(p.ligacao_id, null);
    assert.equal(p.contexto.origem, 'sdr-auto');
    assert.equal(p.estado, 'aguardando');
    assert.equal(p.responsavel_email, ADMIN);
  });

  test('o primeiro contato conta nos números do SDR e no histórico do cliente', async () => {
    const { linhas } = await a.s.repo.listarAcoesSdr();
    const abordagem = linhas.find((l) => l.tipo === 'abordagem-whatsapp');
    assert.ok(abordagem);
    assert.equal(abordagem.membro_email, ADMIN);
    assert.equal(abordagem.detalhes.automatico, true);
    assert.equal(abordagem.nicho, 'Barbearia');
    const lead = (await a.s.repo.listarLeads()).find((l) => l.whatsapp === BR(1));
    assert.ok(lead.abordado_em);
    assert.match(lead.historico.map((h) => h.texto).join(' | '), /Modo SDR/);
    assert.ok(linhas.some((l) => l.tipo === 'busca' && l.detalhes.automatico === true));
  });

  test('o link curto leva ao site pré-pronto, conta o clique de uma pessoa e ignora robôs de pré-visualização', async () => {
    const codigo = /\/l\/([0-9A-Za-z]{8})/.exec(a.sock.enviados[0].text)[1];
    const sem = { redirect: 'manual' };
    const pessoa = await fetch(`${a.s.url}/l/${codigo}`, { ...sem, headers: { 'user-agent': 'Mozilla/5.0 (iPhone) Safari' } });
    assert.equal(pessoa.status, 302);
    assert.equal(pessoa.headers.get('location'), 'https://aberta-um-abc123.vercel.app');
    assert.match(pessoa.headers.get('cache-control'), /no-store/);
    assert.equal(pessoa.headers.get('referrer-policy'), 'no-referrer');
    assert.match(pessoa.headers.get('x-robots-tag'), /noindex/);
    await fetch(`${a.s.url}/l/${codigo}`, { ...sem, headers: { 'user-agent': 'WhatsApp/2.23.20 A' } });
    await fetch(`${a.s.url}/l/${codigo}`, { ...sem, headers: { 'user-agent': 'facebookexternalhit/1.1' } });
    await fetch(`${a.s.url}/l/${codigo}`, { ...sem, method: 'HEAD', headers: { 'user-agent': 'Mozilla/5.0 Safari' } });
    const [l] = await a.s.repo.linksCurtos([codigo]);
    assert.equal(l.cliques, 1, 'só a visita da pessoa conta');
    assert.equal((await fetch(`${a.s.url}/l/ZZZZZZZZ`, sem)).status, 404);
    assert.equal((await fetch(`${a.s.url}/l/..%2Fadmin`, sem)).status, 404, 'código fora do formato');
    assert.equal((await fetch(`${a.s.url}/l/abc`, sem)).status, 404);
  });

  test('o painel mostra o andamento: contagem do dia, fila e a empresa com o link curto e o clique', async () => {
    const e = await a.estado();
    assert.equal(e.hoje.enviadas, 1);
    assert.equal(e.fila.espera, 1, 'a fechada continua esperando');
    const r = e.recentes.find((x) => x.nome === 'Aberta Um');
    assert.deepEqual([r.situacao, r.rotulo, r.cliques, r.instagram], ['enviada', 'Mensagem enviada', 1, 'abertaum']);
    assert.match(r.link, /\/l\/[0-9A-Za-z]{8}$/);
    assert.equal(JSON.stringify(e).includes('vercel.app'), false, 'o painel também só mostra o link curto');
  });
});

describe('a cadência de 10 minutos e o horário', () => {
  let a;
  after(() => a?.fechar());

  test('uma empresa por vez: o segundo ciclo logo em seguida não faz nada; só 10 minutos depois entra a próxima', async () => {
    a = await montar({ itens: [item('Um Aberta', 1), item('Dois Aberta', 2), item('Tres Aberta', 3)] });
    await a.ligar();
    assert.equal(await a.ciclo(), true);
    assert.equal(a.sock.enviados.length, 1);
    assert.equal(await a.ciclo(), false);
    a.s.avancar(9 * MIN);
    assert.equal(await a.ciclo(), false, '9 minutos ainda não');
    assert.equal(a.sock.enviados.length, 1);
    assert.match((await a.estado()).fase, /próximo horário/);
    a.s.avancar(MIN + 31_000);
    assert.equal(await a.ciclo(), true);
    assert.equal(a.sock.enviados.length, 2);
    assert.equal(a.busca.pedidos.length, 1, 'a fila ainda tinha empresas: não gastou outra busca');
    a.s.avancar(10 * MIN + 31_000);
    assert.equal(await a.ciclo(), true);
    assert.equal(a.sock.enviados.length, 3);
    const destinos = a.sock.enviados.map((e) => e.jid);
    assert.equal(new Set(destinos).size, 3, 'cada empresa recebe uma vez só');
  });

  test('dois ciclos ao mesmo tempo não preparam a mesma empresa nem mandam duas mensagens', async () => {
    const b = await montar({ itens: [item('Corrida Um', 1), item('Corrida Dois', 2)] });
    try {
      await b.ligar();
      const [x, y] = await Promise.all([b.auto.tique(), b.auto.tique()]);
      assert.equal([x, y].filter(Boolean).length, 1);
      await b.prosp.tique();
      assert.equal(b.sock.enviados.length, 1);
      assert.equal(b.sites.chamadas.length, 1);
    } finally {
      await b.fechar();
    }
  });

  test('empresa fechada fica esperando (sem gastar outra busca nem criar site) e é chamada quando abre', async () => {
    const b = await montar({ itens: [item('So Noite', 1, { horarios: FECHADA_AGORA })] });
    try {
      await b.ligar();
      assert.equal(await b.ciclo(), false);
      assert.equal(b.sites.chamadas.length, 0, 'não cria site de empresa fechada');
      assert.equal(b.sock.enviados.length, 0);
      assert.match((await b.estado()).fase, /abrir/);
      b.s.avancar(11 * MIN);
      await b.ciclo();
      assert.equal(b.busca.pedidos.length, 1, 'tinha empresa na fila: não repete a busca');
      b.s.relogio.t = new Date('2026-12-10T21:30:00Z'); // 18:30: abriu
      assert.equal(await b.ciclo(), true);
      assert.equal(b.sock.enviados.length, 1);
    } finally {
      await b.fechar();
    }
  });

  test('só trabalha entre 8h e 20h (relógio de São Paulo) e com o WhatsApp conectado', async () => {
    const b = await montar({ itens: [item('Noite Um', 1)], agora: '2026-12-11T01:00:00Z' }); // 22:00 em SP
    try {
      await b.ligar();
      assert.equal(await b.ciclo(), false);
      assert.equal(b.busca.pedidos.length, 0, 'de noite não gasta busca');
      assert.match((await b.estado()).fase, /fora do horário/);
      b.s.relogio.t = new Date('2026-12-11T12:00:00Z'); // sexta 09:00 em SP (a sessão do painel dura 12 h)
      assert.equal((await b.dono.post('/api/admin/suporte/desconectar', {})).status, 200);
      assert.equal(await b.ciclo(), false);
      assert.equal(b.busca.pedidos.length, 0, 'WhatsApp desconectado: nada de busca nem de site');
      assert.equal(b.sites.chamadas.length, 0);
      const e = await b.estado();
      assert.match(e.fase, /WhatsApp/);
      assert.match(e.aviso.texto, /WhatsApp/);
    } finally {
      await b.fechar();
    }
  });

  test('teto de empresas por dia: depois dele, espera o dia seguinte', async () => {
    const b = await montar({ itens: [item('Teto Um', 1), item('Teto Dois', 2)], configExtra: { SDRAUTO_POR_DIA: '1' } });
    try {
      await b.ligar();
      assert.equal(await b.ciclo(), true);
      b.s.avancar(11 * MIN);
      assert.equal(await b.ciclo(), false);
      assert.equal(b.sock.enviados.length, 1);
      const e = await b.estado();
      assert.match(e.fase, /amanhã/);
      assert.match(e.aviso.texto, /SDRAUTO_POR_DIA/);
      assert.deepEqual([e.hoje.enviadas, e.hoje.limite], [1, 1]);
    } finally {
      await b.fechar();
    }
  });

  test('teto de buscas por dia: fila vazia não gasta mais que o combinado', async () => {
    const b = await montar({ itens: [], configExtra: { SDRAUTO_BUSCAS_POR_DIA: '2' } });
    try {
      await b.ligar();
      for (let i = 0; i < 6; i += 1) {
        await b.auto.tique();
        b.s.avancar(11 * MIN);
      }
      assert.equal(b.busca.pedidos.filter((p) => !p.ampliar).length, 2, 'duas buscas e pronto (a 2ª tentativa mais aberta de uma busca vazia é da própria busca)');
      assert.match((await b.estado()).aviso.texto, /2 buscas de hoje/);
    } finally {
      await b.fechar();
    }
  });
});

describe('nunca chama quem não pode ser chamado', () => {
  test('quem pediu para parar, quem tem reunião, quem foi procurado há pouco e quem já é do CRM saem da fila e nenhum site é criado para eles', async () => {
    const b = await montar({ itens: [item('Parou Um', 1), item('Reuniao Dois', 2), item('Recente Tres', 3), item('Livre Quatro', 4)] });
    try {
      // 1) pediu para parar (bloqueio permanente); 2) reunião marcada; 3) procurado há 1 dia; 4) livre
      const p1 = await b.s.repo.criarProspeccao({ chave: chaveZap(BR(1)), numero: BR(1), leadId: null, nome: 'Parou', responsavel: ADMIN, contexto: {} });
      await b.s.repo.atualizarProspeccao(p1.id, { estado: 'encerrado', motivo_fim: 'pediu-parar' });
      const ag = await b.s.repo.criarAgendamento({ inicio: '2026-12-12T17:00:00.000Z', fim: '2026-12-12T17:30:00.000Z', nome: 'Reuniao Dois', empresa: 'R2', email: 'r2@exemplo.com', whatsapp: BR(2), sala: 'a'.repeat(64), origem: 'encaixe' });
      assert.ok(ag);
      const p3 = await b.s.repo.criarProspeccao({ chave: chaveZap(BR(3)), numero: BR(3), leadId: null, nome: 'Recente', responsavel: ADMIN, contexto: {} });
      await b.s.repo.atualizarProspeccao(p3.id, { estado: 'encerrado', motivo_fim: 'sem-resposta' });

      await b.ligar();
      assert.equal(await b.ciclo(), true);
      const motivos = Object.fromEntries((await b.fila()).map((i) => [i.nome, i.motivo ?? i.estado]));
      assert.equal(motivos['Parou Um'], 'bloqueado');
      assert.equal(motivos['Reuniao Dois'], 'reuniao-marcada');
      assert.equal(motivos['Recente Tres'], 'contatada-recentemente');
      assert.equal(motivos['Livre Quatro'], 'enviada');
      assert.equal(b.sites.chamadas.length, 1, 'só a empresa livre ganhou site');
      assert.deepEqual(b.sock.enviados.map((e) => e.jid), [`${BR(4)}@s.whatsapp.net`]);
    } finally {
      await b.fechar();
    }
  });

  test('empresa que entrou no CRM depois de ir para a fila é descartada na hora de chamar', async () => {
    const a = await montar({ itens: [item('Entrou Um', 1, { horarios: FECHADA_AGORA }), item('Entrou Dois', 2, { horarios: FECHADA_AGORA })] });
    try {
      await a.ligar();
      await a.ciclo(); // só enfileira (as duas estão fechadas)
      await a.dono.post('/api/admin/crm/leads', { nome: 'Entrou Um', whatsapp: BR(1) });
      a.s.relogio.t = new Date('2026-12-10T21:30:00Z');
      assert.equal(await a.ciclo(), true);
      const f = Object.fromEntries((await a.fila()).map((i) => [i.nome, i.motivo ?? i.estado]));
      assert.deepEqual(f, { 'Entrou Um': 'no-crm', 'Entrou Dois': 'enviada' });
    } finally {
      await a.fechar();
    }
  });

  test('a mesma empresa não volta numa busca seguinte (nem a descartada)', async () => {
    const a = await montar({ itens: [item('Repete Um', 1)], configExtra: { SDRAUTO_BUSCAS_POR_DIA: '5' } });
    try {
      await a.ligar();
      assert.equal(await a.ciclo(), true);
      a.busca.itens.push(item('Repete Um', 1), item('Nova Dois', 2));
      a.s.avancar(11 * MIN);
      assert.equal(await a.ciclo(), true, 'a fila estava vazia: nova busca, só a nova entra');
      assert.equal(a.busca.pedidos.length, 2);
      assert.deepEqual(a.busca.pedidos[1].excluir, ['Repete Um'], 'a IA é avisada de quem já foi sugerido');
      assert.deepEqual((await a.fila()).map((i) => i.nome).sort(), ['Nova Dois', 'Repete Um']);
      assert.equal(a.sock.enviados.length, 2);
    } finally {
      await a.fechar();
    }
  });
});

describe('quando algo falha', () => {
  test('o gerador de sites falha: nada é enviado, a empresa volta à fila, e depois de 2 tentativas ela é descartada e o ciclo segue com outra', async () => {
    const a = await montar({ itens: [item('Falha Um', 1), item('Segue Dois', 2)] });
    try {
      a.sites.falhar = 2;
      await a.ligar();
      assert.equal(await a.ciclo(), false);
      assert.equal(a.sock.enviados.length, 0, 'sem site, sem mensagem');
      const um = (await a.fila()).find((i) => i.nome === 'Falha Um');
      assert.deepEqual([um.estado, um.tentativas], ['espera', 1]);
      assert.match((await a.estado()).aviso.texto, /Falha Um/);
      a.s.avancar(11 * MIN);
      assert.equal(await a.ciclo(), false);
      assert.equal((await a.fila()).find((i) => i.nome === 'Falha Um').motivo, 'falha-site');
      a.s.avancar(11 * MIN);
      assert.equal(await a.ciclo(), true, 'a seguinte da fila é preparada');
      assert.deepEqual(a.sock.enviados.map((e) => e.jid), [`${BR(2)}@s.whatsapp.net`]);
    } finally {
      await a.fechar();
    }
  });

  test('chave do parceiro recusada: aviso claro na tela, sem a chave, e o servidor continua de pé', async () => {
    const a = await montar({ itens: [item('Chave Um', 1)] });
    try {
      a.sites.falhar = 1;
      a.sites.erro = new ErroSites('autenticacao', 'O gerador de sites recusou a chave de acesso.', 401);
      await a.ligar();
      assert.equal(await a.ciclo(), false);
      const e = await a.estado();
      assert.match(e.aviso.texto, /PAINEL_SITES_API_KEY/);
      assert.equal(JSON.stringify(e).includes(CHAVE_SITES), false);
      assert.equal(e.ligado, true, 'continua ligado: corrigir a chave basta');
    } finally {
      await a.fechar();
    }
  });

  test('o site recém-publicado ainda não abre: não manda link morto; no ciclo seguinte reaproveita o site (não cria outro)', async () => {
    const a = await montar({ itens: [item('Lento Um', 1)], noAr: false });
    try {
      await a.ligar();
      assert.equal(await a.ciclo(), false);
      assert.equal(a.sock.enviados.length, 0);
      assert.equal(a.noAr.chamadas.length, 3, 'tentou 3 vezes');
      const i = (await a.fila())[0];
      assert.deepEqual([i.estado, i.tentativas], ['site-pronto', 1]);
      a.noAr.ok = true;
      a.s.avancar(11 * MIN);
      assert.equal(await a.ciclo(), true);
      assert.equal(a.sites.chamadas.length, 1, 'o mesmo site, sem criar outro (e sem gastar do parceiro)');
      assert.equal(a.sock.enviados.length, 1);
    } finally {
      await a.fechar();
    }
  });

  test('a empresa fechou enquanto o site era criado: o site fica guardado e a mensagem só sai quando ela abrir', async () => {
    const a = await montar({ itens: [item('Fecha Um', 1, { horarios: Object.fromEntries(['seg', 'ter', 'qua', 'qui', 'sex', 'sab', 'dom'].map((d) => [d, '09:00-12:30'])) })] });
    try {
      await a.ligar();
      // o gerador demora: quando termina já passou das 12:30
      const original = a.sites.aguardarSite;
      a.sites.aguardarSite = async (job) => {
        a.s.relogio.t = new Date('2026-12-10T15:45:00Z');
        return original(job);
      };
      assert.equal(await a.ciclo(), false);
      assert.equal(a.sock.enviados.length, 0, 'fechada na hora de escrever: não escreve');
      const i = (await a.fila())[0];
      assert.equal(i.estado, 'site-pronto');
      assert.ok(i.site_url && i.link_codigo, 'o site e o link já existem');
    } finally {
      await a.fechar();
    }
  });

  test('servidor reiniciado no meio do preparo: a empresa "criando" há muito tempo volta para a fila', async () => {
    const a = await montar({ itens: [item('Preso Um', 1)] });
    try {
      await a.ligar();
      const criado = await a.s.repo.criarItemSdrAuto({ chave: chaveZap(BR(9)), nome: 'Preso', empresa: { nome: 'Preso' } });
      await a.s.repo.reservarItemSdrAuto(criado.id, ['espera'], 'criando');
      a.s.avancar(30 * MIN);
      await a.auto.tique();
      assert.equal((await a.s.repo.obterItemSdrAuto(criado.id)).estado, 'espera');
    } finally {
      await a.fechar();
    }
  });
});

describe('desligar e mudar a busca', () => {
  test('desligado, o servidor para de buscar e de chamar; mudar a busca descarta a fila antiga mas guarda o que já tem site pronto', async () => {
    const a = await montar({ itens: [item('Fecha Agora Um', 1, { horarios: FECHADA_AGORA }), item('Fecha Agora Dois', 2, { horarios: FECHADA_AGORA })] });
    try {
      await a.ligar();
      await a.ciclo();
      assert.equal((await a.fila(['espera'])).length, 2);
      const mudou = await a.ligar({ segmento: 'Pet shop' });
      assert.equal(mudou.status, 200);
      assert.deepEqual((await a.fila(['descartada'])).map((i) => i.motivo), ['busca-mudou', 'busca-mudou']);
      assert.equal((await a.estado()).fila.espera, 0);

      const off = await a.dono.put('/api/admin/sdria/modo-sdr', { ligado: false, segmento: 'Pet shop', local: 'Tatuapé, São Paulo' });
      assert.equal(off.json.ligado, false);
      a.busca.itens.push(item('Nao Deve Vir', 3));
      a.s.avancar(30 * MIN);
      for (let i = 0; i < 3; i += 1) await a.ciclo();
      assert.equal(a.busca.pedidos.length, 1, 'desligado: nenhuma busca nova');
      assert.equal(a.sock.enviados.length, 0);
    } finally {
      await a.fechar();
    }
  });
});

describe('a conversa depois da mensagem: o objetivo é marcar a videochamada', () => {
  test('o cliente responde um dia e horário: a videochamada é marcada na agenda, o cliente vai para "Reunião agendada" e o link da sala vai pelo WhatsApp', async () => {
    const a = await montar({ itens: [item('Marca Um', 1)] });
    try {
      await a.ligar();
      await a.ciclo();
      assert.equal(a.sock.enviados.length, 1);
      await a.responder('Gostei! Pode ser amanhã às 15h', BR(1));
      const resposta = a.sock.enviados.at(-1).text;
      assert.match(resposta, /videochamada/i);
      assert.match(resposta, /\/reuniao\/[A-Za-z0-9_-]{20,}/, 'link da sala própria');
      const reunioes = await a.s.repo.listarAgendamentos({ filtro: 'proximos', agora: a.s.relogio.t, limite: 20 });
      assert.equal(reunioes.length, 1);
      assert.equal(reunioes[0].whatsapp, BR(1));
      assert.match(new Date(reunioes[0].inicio).toISOString(), /^2026-12-11T18:00:00/, 'amanhã às 15h de São Paulo');
      const lead = (await a.s.repo.listarLeads()).find((l) => l.whatsapp === BR(1));
      assert.equal(lead.etapa, 'reuniao-agendada');
      const p = await a.s.repo.ultimaProspeccao(chaveZap(BR(1)));
      assert.equal(p.estado, 'agendado');
      assert.equal((await a.estado()).recentes.find((r) => r.nome === 'Marca Um').situacao, 'reuniao');
    } finally {
      await a.fechar();
    }
  });

  test('quem manda "pare" é obedecido na hora e nunca mais é procurado; o painel mostra o motivo', async () => {
    const a = await montar({ itens: [item('Para Um', 1), item('Para Dois', 2)] });
    try {
      await a.ligar();
      await a.ciclo();
      await a.responder('Não me mande mais mensagem', BR(1));
      assert.match(a.sock.enviados.at(-1).text, /não vou mais te procurar/i);
      const p = await a.s.repo.ultimaProspeccao(chaveZap(BR(1)));
      assert.deepEqual([p.estado, p.motivo_fim], ['encerrado', 'pediu-parar']);
      const r = (await a.estado()).recentes.find((x) => x.nome === 'Para Um');
      assert.deepEqual([r.situacao, r.motivo], ['encerrada', 'Pediu para parar']);
      assert.equal(await a.s.repo.numeroBloqueado(chaveZap(BR(1)), new Date(+a.s.relogio.t - 30 * 86_400_000)), true);
    } finally {
      await a.fechar();
    }
  });

  test('a IA da conversa sabe que foi o modo SDR (site pré-pronto) que abriu a conversa, e a pergunta "é robô?" recebe a verdade', async () => {
    const chamadas = [];
    const ia = {
      responder: async (d) => (chamadas.push(d), { intencao: 'pergunta', data: null, hora: null, periodo: null, texto: 'Claro, o site foi montado a partir do perfil de vocês no Instagram', uso: {} }),
      lembrar: async (d) => (chamadas.push(d), { texto: null, uso: {} }),
    };
    const a = await montar({ itens: [item('Ia Um', 1)], ia, configExtra: { ANTHROPIC_API_KEY: CHAVE_IA } });
    try {
      await a.ligar();
      await a.ciclo();
      await a.responder('Quem é você? Como vocês fizeram esse site?', BR(1));
      assert.equal(chamadas.length, 1);
      assert.equal(chamadas[0].origem, 'sdr-auto');
      assert.match(a.sock.enviados.at(-1).text, /Valeria uma conversa rápida para te mostrar o site/, 'a pergunta (de interesse, não de horário) é sempre do servidor');
      assert.doesNotMatch(a.sock.enviados.at(-1).text, /dia e horário/, 'sem conversa antes, nada de pedir horário');
      assert.doesNotMatch(a.sock.enviados.at(-1).text, /https?:/, 'a IA não manda link');
    } finally {
      await a.fechar();
    }
  });
});

/** Google Maps falso: devolve os lugares combinados e guarda os pedidos. */
function mapsBusca(lugares = []) {
  const m = { lugares, pedidos: [], buscar: async (pedido) => (m.pedidos.push(pedido), m.lugares.splice(0)) };
  return m;
}
const DIAS_MAPS = ['segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado', 'domingo'];
/** Lugar como o Apify devolve, aberto todo dia das 9h às 18h. */
const lugar = (nome, n, extra = {}) => ({ title: nome, categoryName: 'Barbearia', address: `Rua ${nome}, ${n}`, phone: null, phoneUnformatted: `+${BR(n)}`, website: null, totalScore: 4.7, reviewsCount: 80, placeId: `p-${n}`, url: `https://www.google.com/maps/search/?api=1&query=${n}&query_place_id=p-${n}`, openingHours: DIAS_MAPS.map((day) => ({ day, hours: '09:00 to 18:00' })), ...extra });

describe('o modo SDR com o Google Maps (Apify) como fonte', () => {
  test('por padrão só o Claude; sem o token do Apify a opção aparece indisponível e escolher o Maps é recusado sem mexer na configuração', async () => {
    const a = await montar({ itens: [item('Aberta Um', 1)] });
    try {
      const e = await a.estado();
      assert.deepEqual(e.filtros.fontes, ['ia']);
      assert.deepEqual(e.fontesDisponiveis, { ia: true, maps: false });
      const r = await a.ligar({ filtros: { fontes: ['ia', 'maps'] } });
      assert.equal(r.status, 422);
      assert.equal(r.json.codigo, 'MODO_SDR_INDISPONIVEL');
      assert.match(r.json.mensagem, /APIFY_API_TOKEN/);
      assert.equal((await a.estado()).ligado, false);
      assert.deepEqual((await a.estado()).filtros.fontes, ['ia']);
      assert.equal((await a.ligar()).status, 200);
      await a.auto.tique();
      assert.deepEqual(a.busca.pedidos[0].fontes, undefined, 'o pedido ao Claude não leva a lista de fontes: só o serviço do SDR a usa');
    } finally {
      await a.fechar();
    }
  });

  test('fontes inválidas (vazia, repetida, desconhecida) são recusadas pelo servidor', async () => {
    const a = await montar({ lugares: mapsBusca() });
    try {
      for (const fontes of [[], ['ia', 'ia'], ['google'], 'maps']) {
        const r = await a.ligar({ filtros: { fontes } });
        assert.equal(r.status, 422, JSON.stringify(fontes));
      }
      assert.equal((await a.estado()).ligado, false);
    } finally {
      await a.fechar();
    }
  });

  test('Claude + Maps: as duas buscam; a mesma empresa vira uma ficha (Maps traz horário e telefone, Claude traz o Instagram) e entra na fila; as regras fixas continuam valendo', async () => {
    const maps = mapsBusca([lugar('Aberta Um', 1), lugar('Só Maps Sem Insta', 2), lugar('Maps Com Insta', 3, { website: 'https://www.instagram.com/mapscominsta/' })]);
    const a = await montar({ lugares: maps, itens: [item('Aberta Um', 1, { horarios: null })] }); // o Claude não achou o horário; o Maps achou
    try {
      const ligar = await a.ligar({ filtros: { fontes: ['ia', 'maps'] } });
      assert.equal(ligar.status, 200, JSON.stringify(ligar.json));
      assert.deepEqual(ligar.json.filtros.fontes, ['ia', 'maps']);
      assert.equal(ligar.json.fontesDisponiveis.maps, true);
      await a.auto.tique();
      assert.equal(a.busca.pedidos.length, 1, 'o Claude foi chamado');
      assert.equal(maps.pedidos.length, 1, 'o Maps também');
      assert.deepEqual(maps.pedidos[0], { segmento: 'Barbearia', local: 'Tatuapé, São Paulo', limite: 20 });
      const nomes = (await a.fila()).map((i) => i.nome).sort();
      assert.deepEqual(nomes, ['Aberta Um', 'Maps Com Insta'], 'só entram quem tem Instagram + WhatsApp + horário; "Só Maps Sem Insta" fica de fora');
      const aberta = (await a.fila()).find((i) => i.nome === 'Aberta Um');
      assert.equal(aberta.empresa.instagram.usuario, 'abertaum', 'Instagram veio do Claude');
      assert.ok(aberta.empresa.horarios?.seg, 'horário veio do Maps');
    } finally {
      await a.fechar();
    }
  });

  test('só o Maps funciona quando o "site" da ficha é o Instagram; sem ninguém que sirva, o aviso explica e sugere ligar o Claude', async () => {
    const maps = mapsBusca([lugar('Maps Com Insta', 3, { website: 'https://www.instagram.com/mapscominsta/' }), lugar('Sem Insta', 4)]);
    const a = await montar({ lugares: maps });
    try {
      assert.equal((await a.ligar({ filtros: { fontes: ['maps'] } })).status, 200);
      await a.auto.tique();
      assert.equal(a.busca.pedidos.length, 0, 'o Claude não foi chamado (nem cobrado)');
      assert.deepEqual((await a.fila()).map((i) => i.nome), ['Maps Com Insta']);

      maps.lugares.push(lugar('Sem Insta Dois', 5));
      a.s.avancar(10 * MIN);
      await a.auto.tique();
      const e = await a.estado();
      assert.match(e.aviso?.texto ?? '', /sem Instagram/);
      assert.match(e.aviso.texto, /ligue também o Claude/);
    } finally {
      await a.fechar();
    }
  });

  test('mudar de onde buscar é mudar a busca: a fila que esperava é descartada ("busca-mudou"); se o Apify sair da configuração, o modo segue só com o Claude', async () => {
    const maps = mapsBusca();
    const a = await montar({ lugares: maps, itens: [item('Fecha Agora Um', 1, { horarios: FECHADA_AGORA })] });
    try {
      await a.ligar();
      await a.ciclo();
      assert.equal((await a.fila(['espera'])).length, 1);
      assert.equal((await a.ligar({ filtros: { fontes: ['ia', 'maps'] } })).status, 200);
      assert.deepEqual((await a.fila(['descartada'])).map((i) => i.motivo), ['busca-mudou']);
      assert.equal((await a.ligar({ filtros: { fontes: ['ia', 'maps'] } })).status, 200);
      assert.equal((await a.fila(['descartada'])).length, 1, 'salvar igual não descarta de novo');
    } finally {
      await a.fechar();
    }
    // Configuração antiga com "maps" guardado, mas o servidor não tem mais o token: busca só com o Claude e não quebra.
    const b = await montar({ itens: [item('Aberta Um', 1)] });
    try {
      await b.ligar();
      await b.s.repo.salvarSdrAuto({ filtros: { fontes: ['maps'], site: 'qualquer' } });
      assert.equal(await b.auto.tique(), true);
      assert.equal(b.busca.pedidos.length, 1, 'caiu para o Claude');
      assert.deepEqual((await b.fila()).map((i) => i.nome), ['Aberta Um']);
    } finally {
      await b.fechar();
    }
  });

  test('configuração antiga (sem "fontes" guardado) continua valendo como só o Claude, e salvar a mesma busca não descarta a fila', async () => {
    const a = await montar({ itens: [item('Fecha Agora Um', 1, { horarios: FECHADA_AGORA })] });
    try {
      await a.ligar();
      await a.s.repo.salvarSdrAuto({ filtros: { site: 'qualquer', seguidores: { min: null, max: null, semNumero: true }, avaliacoes: { min: null, max: null, semNumero: true } } }); // como era antes desta versão
      assert.deepEqual((await a.estado()).filtros.fontes, ['ia']);
      await a.ciclo();
      assert.equal((await a.fila(['espera'])).length, 1);
      assert.equal((await a.ligar()).status, 200);
      assert.equal((await a.fila(['descartada'])).length, 0);
    } finally {
      await a.fechar();
    }
  });
});
