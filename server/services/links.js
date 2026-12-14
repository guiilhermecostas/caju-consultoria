// Encurtador próprio: `<site>/l/<código>` leva ao site pré-pronto. O que vai ao cliente é só este link curto.
//  · só o SERVIDOR cria links (o destino nunca vem do navegador de quem usa o painel) e só para https;
//  · o código tem 8 letras e números sorteados com crypto (≈ 218 trilhões de combinações: não dá para adivinhar o link de outro cliente);
//  · abrir o link só redireciona; cliques de robôs de pré-visualização (WhatsApp, Facebook, buscadores) não entram na contagem.
import { randomInt } from 'node:crypto';
import { CODIGO_LINK } from '../../shared/sdr-auto.js';

const ALFABETO = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const TAMANHO = 8;
const TENTATIVAS = 6;
const ROBO = /bot|crawler|spider|preview|facebookexternalhit|whatsapp|telegram|slack|curl|wget|python|http-client|headless/i;

export const ehRobo = (userAgent) => !userAgent || ROBO.test(String(userAgent));

export function criarServicoLinks({ repo, config, sortear = randomInt }) {
  const novoCodigo = () => Array.from({ length: TAMANHO }, () => ALFABETO[sortear(ALFABETO.length)]).join('');
  const enderecoDe = (codigo) => `${config.siteUrl}/l/${codigo}`;

  /** Cria o link curto para um endereço https e devolve { codigo, url }. */
  async function criar(destino) {
    if (typeof destino !== 'string' || destino.length > 300 || !/^https:\/\/[^\s/]+/.test(destino)) throw new Error('destino do link inválido');
    for (let i = 0; i < TENTATIVAS; i += 1) {
      const codigo = novoCodigo();
      if (await repo.criarLinkCurto({ codigo, destino })) return { codigo, url: enderecoDe(codigo) };
    }
    throw new Error('não consegui sortear um código de link livre');
  }

  /** Para onde o código leva (ou null). Só conta o clique de pessoa de verdade (`contar`). */
  async function abrir(codigo, { contar = false } = {}) {
    if (!CODIGO_LINK.test(String(codigo ?? ''))) return null;
    return repo.abrirLinkCurto(codigo, { contar });
  }

  return { criar, abrir, enderecoDe };
}
