// Modo SDR: regras puras (sem rede, sem banco, sem relógio próprio), para ficarem fáceis de testar.
//  · quem pode entrar na fila (Instagram + WhatsApp + horário conhecido + filtros extras da dona);
//  · se a empresa está ABERTA neste instante (relógio de São Paulo, decidido no servidor);
//  · a mensagem de abertura (texto fixo escrito aqui: a IA não escreve a primeira mensagem nem o link);
//  · o cartão da empresa → os campos do cliente no CRM.
import { statusFuncionamento } from '../../shared/funcionamento.js';
import { faixaAvaliacoesPadrao, faixaPadrao, passaFiltros } from '../../shared/sdr.js';
import { saudacaoSP } from './tempo.js';
import { emailValido } from './validacao.js';

const BR_WHATSAPP = /^55\d{2}9?\d{8}$/;
const USUARIO = /^[A-Za-z0-9._]{1,30}$/;

/** Número de WhatsApp (só dígitos, com 55) do cartão da empresa, ou null. */
export function numeroDaEmpresa(e) {
  const n = /wa\.me\/(\d{10,15})/.exec(e?.whatsapp?.link ?? '')?.[1];
  return n && BR_WHATSAPP.test(n) ? n : null;
}

export const usuarioDaEmpresa = (e) => (e?.instagram?.tem && USUARIO.test(String(e.instagram.usuario ?? '')) ? e.instagram.usuario : null);

/** De onde o modo busca (guardado junto dos filtros da configuração; sem nada guardado = só o Claude, como era antes). */
export function fontesDaConfig(filtros) {
  const guardadas = Array.isArray(filtros?.fontes) ? ['ia', 'maps'].filter((f) => filtros.fontes.includes(f)) : [];
  return guardadas.length ? guardadas : ['ia'];
}

/** Está aberta AGORA (true/false). `null` quando o horário não é conhecido. */
export const abertaAgora = (e, agora = new Date()) => statusFuncionamento(e?.horarios ?? null, agora).agoraAberta;

/**
 * Os filtros que valem na tela e no servidor. A dona só escolhe os extras (site próprio, seguidores, avaliações);
 * Instagram, WhatsApp e "aberta agora" são SEMPRE obrigatórios e não vêm do navegador.
 */
export function filtrosCompletos(extras = {}) {
  return {
    instagram: 'com',
    whatsapp: 'com',
    site: ['com', 'sem'].includes(extras.site) ? extras.site : 'qualquer',
    seguidores: { ...faixaPadrao(), ...(extras.seguidores ?? {}) },
    avaliacoes: { ...faixaAvaliacoesPadrao(), ...(extras.avaliacoes ?? {}) },
    funcionamento: 'agora',
    semHorario: false,
  };
}

/** Pode entrar na fila? Tem Instagram, WhatsApp brasileiro, horário conhecido e passa nos filtros extras (aberta ou fechada agora: isso é visto na hora de enviar). */
export function podeEntrarNaFila(e, extras = {}) {
  if (!usuarioDaEmpresa(e) || !numeroDaEmpresa(e)) return false;
  if (!statusFuncionamento(e.horarios ?? null).sabe) return false; // sem horário não dá para garantir que está aberta
  return passaFiltros(e, { ...filtrosCompletos(extras), funcionamento: 'qualquer' });
}

/**
 * Por que NINGUÉM da busca serviu? Conta o primeiro motivo que barrou cada empresa (na ordem em que o servidor confere).
 * Só números: vai ao log e ao aviso do painel para a dona saber o que afrouxar (nicho, "site próprio", seguidores…).
 */
export function motivosDeDescarte(empresas, extras = {}) {
  const m = { semInstagram: 0, semWhatsapp: 0, semHorario: 0, foraDosFiltros: 0 };
  for (const e of empresas) {
    if (!usuarioDaEmpresa(e)) m.semInstagram += 1;
    else if (!numeroDaEmpresa(e)) m.semWhatsapp += 1;
    else if (!statusFuncionamento(e.horarios ?? null).sabe) m.semHorario += 1;
    else if (!podeEntrarNaFila(e, extras)) m.foraDosFiltros += 1;
  }
  return m;
}

/** Texto curto do que barrou as empresas (omite o que for zero). */
export function resumoDosMotivos(m) {
  const partes = [[m.semInstagram, 'sem Instagram'], [m.semWhatsapp, 'sem WhatsApp brasileiro'], [m.semHorario, 'sem horário de funcionamento achado'], [m.foraDosFiltros, 'fora dos filtros (site próprio, seguidores, avaliações)']].filter(([n]) => n > 0).map(([n, t]) => `${n} ${t}`);
  return partes.join(', ');
}

/** Nome da empresa pronto para entrar numa frase: sem links, e-mails, @ e números longos (telefones), curto e numa linha só. */
export function nomeParaMensagem(nome) {
  const t = String(nome ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001F\u007F​-‏‪-‮⁦-⁩﻿]/g, ' ')
    .replace(/https?:\/\/\S+|www\.\S+|\S+@\S+|@\S+/gi, ' ')
    .replace(/\d{4,}/g, ' ')
    .replace(/[<>*_~`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
    .trim();
  return t.length >= 2 ? t : '';
}

const ABERTURAS = [
  ({ s, n, link }) => `Olá, ${s}! Aqui é o assistente virtual da Caju Consultoria 👋 Vi o Instagram de vocês${n} e já deixei um site pré-pronto para darem uma olhada, sem compromisso: ${link}\n\nSe gostarem, posso apresentar numa videochamada rápida, de no máximo 20 minutos, como ele pode ajudar o seu negócio. Qual o melhor dia e horário para você?`,
  ({ s, n, link }) => `Oi, ${s}! Sou o assistente virtual da Caju Consultoria. Dei uma olhada no Instagram${n} e montei um site pré-pronto para o seu negócio: ${link}\n\nDá uma olhada com calma! Posso te mostrar numa videochamada direta de no máximo 20 minutos como a Caju pode ajudar a vender mais? Me diz o melhor dia e horário 🙂`,
  ({ s, n, link }) => `Olá, ${s}! Aqui é o assistente virtual da Caju Consultoria. Preparamos um site pré-pronto para vocês${n}, feito a partir do Instagram, é só abrir: ${link}\n\nQuero te mostrar, em uma videochamada rápida de até 20 minutos, como ele funciona e como a gente ajuda o seu negócio. Qual o melhor dia e horário?`,
];
export const TOTAL_ABERTURAS = ABERTURAS.length;

/** A primeira mensagem. `sortear` (0–1) escolhe a variante: o texto não é o mesmo para todo mundo (protege o número). Sempre diz que é assistente virtual. */
export function montarAbertura({ nome, link, agora = new Date(), sortear = Math.random }) {
  const n = nomeParaMensagem(nome);
  const i = Math.min(ABERTURAS.length - 1, Math.floor(sortear() * ABERTURAS.length));
  return ABERTURAS[i]({ s: saudacaoSP(agora), n: n ? ` (${n})` : '', link });
}

const corta = (v, max) => {
  const t = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  return t || undefined;
};

/** O cartão da empresa → campos do cliente do CRM (mesmo que o navegador faz no "Salvar"; o servidor valida com esquemaLeadNovo). */
export function leadDaEmpresa(e, busca = {}) {
  const reg = e.registro?.status === 'ok' ? e.registro : null;
  const socios = (reg?.socios ?? []).slice(0, 12).map((s) => ({ nome: corta(s.nome, 120), ...(s.qualificacao ? { qualificacao: corta(s.qualificacao, 80) } : {}) })).filter((s) => s.nome);
  const campos = {
    nome: corta(e.nome, 160),
    categoria: corta(e.categoria, 120),
    endereco: corta(e.endereco, 300),
    whatsapp: numeroDaEmpresa(e) ?? undefined,
    telefone: corta(e.telefone?.texto, 40),
    email: emailValido(e.email) ?? undefined,
    instagram: usuarioDaEmpresa(e) ?? undefined,
    seguidores: Number.isInteger(e.instagram?.seguidores) ? e.instagram.seguidores : undefined,
    site: e.site?.tipo === 'proprio' && (e.site.url ?? '').length <= 300 ? e.site.url : undefined,
    cnpj: reg?.cnpj,
    razaoSocial: corta(reg?.razaoSocial, 200),
    socios: socios.length ? socios : undefined,
    googleStatus: ['on', 'off', 'desconhecido'].includes(e.google?.status) ? e.google.status : undefined,
    nicho: corta(busca.segmento, 80),
    regiao: corta(busca.local, 100),
    avaliacoes: Number.isInteger(e.avaliacoes) && e.avaliacoes >= 0 ? e.avaliacoes : undefined,
    nota: typeof e.nota === 'number' && e.nota >= 0 && e.nota <= 5 ? e.nota : undefined,
  };
  return Object.fromEntries(Object.entries(campos).filter(([, v]) => v !== undefined));
}

/** O que a empresa guarda na fila: só o que o modo usa depois (nada de texto livre grande). */
export function empresaParaFila(e) {
  return {
    id: e.id,
    nome: corta(e.nome, 160),
    categoria: corta(e.categoria, 120) ?? null,
    endereco: corta(e.endereco, 300) ?? null,
    telefone: e.telefone ? { texto: corta(e.telefone.texto, 40) ?? null } : null,
    email: emailValido(e.email),
    site: { tipo: e.site?.tipo ?? 'nenhum', url: e.site?.tipo === 'proprio' ? (corta(e.site.url, 300) ?? null) : null },
    instagram: { tem: true, usuario: usuarioDaEmpresa(e), url: `https://www.instagram.com/${usuarioDaEmpresa(e)}/`, seguidores: Number.isInteger(e.instagram?.seguidores) ? e.instagram.seguidores : null },
    whatsapp: { tem: true, nivel: e.whatsapp?.nivel === 'confirmado' ? 'confirmado' : 'provavel', link: `https://wa.me/${numeroDaEmpresa(e)}` },
    horarios: e.horarios ?? null,
    google: { status: ['on', 'off', 'desconhecido'].includes(e.google?.status) ? e.google.status : 'desconhecido' },
    avaliacoes: Number.isInteger(e.avaliacoes) ? e.avaliacoes : null,
    nota: typeof e.nota === 'number' ? e.nota : null,
    registro: e.registro?.status === 'ok' ? { status: 'ok', cnpj: e.registro.cnpj, razaoSocial: corta(e.registro.razaoSocial, 200), socios: (e.registro.socios ?? []).slice(0, 12) } : null,
  };
}

/** Informações verdadeiras que a busca já trouxe, para o gerador de sites usar (nada que a gente tenha deduzido). */
export function bioParaSite(e) {
  const partes = [corta(e.nome, 120), corta(e.categoria, 80), e.endereco ? `Endereço: ${corta(e.endereco, 200)}` : null].filter(Boolean);
  return partes.join('. ');
}
