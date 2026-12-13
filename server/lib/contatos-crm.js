// "Esta empresa já está no nosso CRM?" Usado pela busca do SDR para NÃO mostrar quem já é cliente do CRM (evita contatar duas vezes).
// Compara por qualquer identificador forte, não só pela chave do cadastro: o mesmo negócio pode ter sido salvo pelo WhatsApp e aparecer
// na busca só com o telefone fixo, ou o contrário.
//  · WhatsApp e telefone (comparados com `chaveZap`: com ou sem o 9, com ou sem o 55);
//  · Instagram (sem @, minúsculo);
//  · a chave do cadastro (`chaveLead`: WhatsApp, Instagram ou nome + endereço sem acento).
// Função pura: os testes montam os clientes à mão.
import { chaveLead } from '../../shared/crm.js';
import { chaveZap } from '../../shared/zap.js';

const instagramDe = (v) => String(v ?? '').replace(/^@/, '').trim().toLowerCase();
const digitos = (v) => String(v ?? '').replace(/\D/g, '');

/** @param leads  linhas do CRM com { chave, whatsapp, telefone, instagram } */
export function criarIndiceDeContatos(leads) {
  const chaves = new Set();
  const zaps = new Set();
  const instagrams = new Set();
  for (const l of leads) {
    if (l.chave) chaves.add(l.chave);
    for (const numero of [l.whatsapp, l.telefone]) {
      const z = chaveZap(numero);
      if (z) zaps.add(z);
    }
    const ig = instagramDe(l.instagram);
    if (ig) instagrams.add(ig);
  }

  return {
    tamanho: leads.length,
    /** `e` é a empresa como a busca a entrega (whatsapp.link, telefone.digitos, instagram.usuario, nome, endereco). */
    tem(e) {
      if (!leads.length) return false;
      const zapDoLink = /wa\.me\/(\d{10,15})/.exec(e.whatsapp?.link ?? '')?.[1] ?? '';
      for (const numero of [zapDoLink, e.telefone?.digitos]) {
        const z = chaveZap(numero);
        if (z && zaps.has(z)) return true;
      }
      const ig = instagramDe(e.instagram?.usuario);
      if (ig && instagrams.has(ig)) return true;
      return chaves.has(chaveLead({ whatsapp: zapDoLink ? digitos(zapDoLink) : undefined, instagram: ig || undefined, nome: e.nome, endereco: e.endereco }));
    },
  };
}
