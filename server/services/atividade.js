// Contador de tempo e atividade da equipe no painel.
//  · QUEM é medido: todo mundo que entra no painel, EXCETO o administrador principal (dono). O navegador avisa a pessoa (faixa fixa).
//  · O QUE se grava: entrada/saída (o servidor registra, não o navegador), troca de área, clique (nome do botão) e "ativo" (a cada 30 s com a aba
//    aberta e movimento na tela). Nunca o que foi digitado.
//  · QUEM vê: só o dono (as rotas conferem). Os eventos são apagados depois de `diasGuardados` dias.
//  · Tempo ativo = quantos intervalos distintos de 30 s tiveram um sinal "ativo" (duas abas abertas não dobram a conta).
import { LIMITES_ATIVIDADE, PASSO_ATIVO_S } from '../../shared/atividade.js';
import { hojeSP, localParaUtc, somarDias } from '../lib/tempo.js';

const PASSO_MS = PASSO_ATIVO_S * 1000;
const TOLERANCIA_ATRASO_MS = 15 * 60_000; // evento "velho" demais (relógio errado, aba suspensa) é carimbado com a hora em que chegou
const TOLERANCIA_FUTURO_MS = 60_000;
const UM_DIA_MS = 86_400_000;
const LACUNA_BLOCO = 3; // até 2 intervalos de 30 s sem sinal ainda contam como o mesmo bloco de atividade

export const monitorado = (usuario) => !!usuario && usuario.papel !== 'dono';
const diaDe = (ms) => hojeSP(new Date(ms));
const vazio = () => ({ cliques: 0, navegacoes: 0, entradas: 0, ativoSegundos: 0, primeira: null, ultima: null });

/**
 * Soma os eventos (já ordenados) em números por pessoa e por dia. Função pura: os testes conferem com eventos montados à mão.
 * Devolve Map email → { email, nome, total, porSecao: {secao: segundos}, porDia: Map dia → números }.
 */
export function somarAtividade(eventos) {
  const pessoas = new Map();
  const baldes = new Map(); // email → Map balde → secao
  for (const e of eventos) {
    const ms = Date.parse(e.em);
    let p = pessoas.get(e.email);
    if (!p) pessoas.set(e.email, (p = { email: e.email, nome: e.nome, total: vazio(), porSecao: {}, porDia: new Map() }));
    p.nome = e.nome;
    const dia = diaDe(ms);
    const d = p.porDia.get(dia) ?? vazio();
    p.porDia.set(dia, d);
    for (const x of [p.total, d]) {
      if (x.primeira === null || e.em < x.primeira) x.primeira = e.em;
      if (x.ultima === null || e.em > x.ultima) x.ultima = e.em;
    }
    const conta = (campo) => {
      p.total[campo] += 1;
      d[campo] += 1;
    };
    if (e.tipo === 'clique') conta('cliques');
    else if (e.tipo === 'navegacao') conta('navegacoes');
    else if (e.tipo === 'entrada') conta('entradas');
    else if (e.tipo === 'ativo') {
      const b = baldes.get(e.email) ?? new Map();
      baldes.set(e.email, b);
      const chave = Math.floor(ms / PASSO_MS);
      if (!b.has(chave)) b.set(chave, e.secao ?? null);
    }
  }
  for (const [email, b] of baldes) {
    const p = pessoas.get(email);
    for (const [chave, secao] of b) {
      const dia = p.porDia.get(diaDe(chave * PASSO_MS)) ?? p.porDia.get(diaDe(chave * PASSO_MS + PASSO_MS - 1));
      p.total.ativoSegundos += PASSO_ATIVO_S;
      if (dia) dia.ativoSegundos += PASSO_ATIVO_S;
      if (secao) p.porSecao[secao] = (p.porSecao[secao] ?? 0) + PASSO_ATIVO_S;
    }
  }
  return pessoas;
}

/** Sinais "ativo" → blocos contínuos de trabalho [{inicio, fim, segundos}] (para a linha do tempo). */
export function blocosDeAtividade(eventos) {
  const chaves = [...new Set(eventos.filter((e) => e.tipo === 'ativo').map((e) => Math.floor(Date.parse(e.em) / PASSO_MS)))].sort((a, b) => a - b);
  const blocos = [];
  for (const c of chaves) {
    const ultimo = blocos.at(-1);
    if (ultimo && c - ultimo.fimChave < LACUNA_BLOCO) {
      ultimo.fimChave = c;
      ultimo.segundos += PASSO_ATIVO_S;
    } else {
      blocos.push({ inicioChave: c, fimChave: c, segundos: PASSO_ATIVO_S });
    }
  }
  return blocos.map((b) => ({ inicio: new Date(b.inicioChave * PASSO_MS).toISOString(), fim: new Date((b.fimChave + 1) * PASSO_MS).toISOString(), segundos: b.segundos }));
}

const paraApi = (n) => ({ cliques: n.cliques, navegacoes: n.navegacoes, entradas: n.entradas, ativoSegundos: n.ativoSegundos, primeira: n.primeira, ultima: n.ultima });

export function criarServicoAtividade({ repo, equipe, relogio = () => new Date(), log = console }) {
  let ultimaLimpeza = 0;

  function limparAntigos() {
    const agora = +relogio();
    if (agora - ultimaLimpeza < UM_DIA_MS) return;
    ultimaLimpeza = agora;
    repo.apagarAtividadeAntes(new Date(agora - LIMITES_ATIVIDADE.diasGuardados * UM_DIA_MS)).catch((e) => log.error('[atividade] limpeza falhou:', e.message));
  }

  /** Entrada/saída: quem chama é o servidor (login e logout), nunca o navegador. */
  async function registrarMarco(usuario, tipo) {
    if (!monitorado(usuario)) return;
    await repo.registrarAtividade([{ email: usuario.email, nome: usuario.nome, tipo, secao: null, alvo: null, em: relogio() }]);
    limparAntigos();
  }

  /** Eventos que o navegador manda em lote (navegação, clique, ativo). Devolve quantos foram aceitos. */
  async function registrar(usuario, eventos) {
    if (!monitorado(usuario)) return { registrados: 0, monitorado: false };
    const agora = +relogio();
    const hoje = localParaUtc(hojeSP(relogio()), '00:00');
    const jaHoje = await repo.contarAtividade(usuario.email, hoje);
    const cabem = Math.max(0, LIMITES_ATIVIDADE.eventosPorDiaPorPessoa - jaHoje); // teto diário: um navegador com defeito não enche o banco
    const lista = eventos.slice(0, cabem).map((e) => {
      const t = Date.parse(e.em ?? '');
      const em = Number.isFinite(t) && t >= agora - TOLERANCIA_ATRASO_MS && t <= agora + TOLERANCIA_FUTURO_MS ? t : agora;
      return {
        email: usuario.email,
        nome: usuario.nome,
        tipo: e.t,
        secao: e.secao ?? null,
        alvo: e.t === 'clique' ? e.alvo || 'controle' : null,
        em: new Date(em),
      };
    });
    await repo.registrarAtividade(lista);
    limparAntigos();
    return { registrados: lista.length, monitorado: true };
  }

  /** Quadro por pessoa no período (datas 'AAAA-MM-DD' de São Paulo, `ate` incluso). Inclui quem não entrou (zeros). */
  async function resumo({ de, ate }) {
    const eventos = await repo.listarAtividade({ de: localParaUtc(de, '00:00'), ate: localParaUtc(somarDias(ate, 1), '00:00') });
    const somas = somarAtividade(eventos);
    const equipeAtiva = (await equipe.pessoas()).filter((p) => p.papel !== 'dono');
    const info = new Map(equipeAtiva.map((p) => [p.email, p]));
    const linhas = [];
    for (const [email, s] of somas) {
      const p = info.get(email);
      linhas.push({
        email,
        nome: p?.nome ?? s.nome,
        funcao: p?.funcao ?? null,
        ativa: !!p,
        ...paraApi(s.total),
        diasComAtividade: s.porDia.size,
        porSecao: s.porSecao,
        dias: [...s.porDia].map(([dia, n]) => ({ dia, ...paraApi(n) })).sort((a, b) => a.dia.localeCompare(b.dia)),
      });
    }
    for (const p of equipeAtiva) if (!somas.has(p.email)) linhas.push({ email: p.email, nome: p.nome, funcao: p.funcao, ativa: true, ...paraApi(vazio()), diasComAtividade: 0, porSecao: {}, dias: [] });
    linhas.sort((a, b) => b.ativoSegundos - a.ativoSegundos || a.nome.localeCompare(b.nome, 'pt-BR'));
    return { de, ate, pessoas: linhas };
  }

  /** Linha do tempo de uma pessoa num dia: marcos (entrada, áreas, cliques) e blocos de atividade. */
  async function linhaDoDia({ email, dia }) {
    const eventos = await repo.listarAtividade({ de: localParaUtc(dia, '00:00'), ate: localParaUtc(somarDias(dia, 1), '00:00'), email, limite: 20_000 });
    const soma = [...somarAtividade(eventos).values()][0];
    return {
      email,
      dia,
      nome: soma?.nome ?? null,
      total: soma ? paraApi(soma.total) : paraApi(vazio()),
      porSecao: soma?.porSecao ?? {},
      blocos: blocosDeAtividade(eventos),
      eventos: eventos.filter((e) => e.tipo !== 'ativo').slice(0, 3000).map((e) => ({ tipo: e.tipo, secao: e.secao, alvo: e.alvo, em: e.em })),
    };
  }

  return { registrar, registrarMarco, resumo, linhaDoDia };
}
