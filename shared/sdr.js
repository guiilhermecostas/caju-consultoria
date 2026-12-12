// SDR: regras que o front e o servidor compartilham (fonte única, como shared/opcoes.js).
// "Tem site" significa site PRÓPRIO: só Instagram/Facebook/Linktree no campo "site" do Google não conta.
import { passaFuncionamento } from './funcionamento.js';

export const LIMITES_SDR = { segmento: { min: 2, max: 80 }, local: { min: 2, max: 100 } };
export const ESTADOS_FILTRO = ['qualquer', 'com', 'sem'];

/** Os três filtros da tela. `tem(e)` diz se a empresa "tem" aquilo. */
export const FILTROS_SDR = [
  { chave: 'instagram', rotulo: 'Instagram', com: 'Com Instagram', sem: 'Sem Instagram', tem: (e) => e.instagram.tem },
  { chave: 'site', rotulo: 'Site próprio', com: 'Com site', sem: 'Sem site', tem: (e) => e.site.tipo === 'proprio' },
  { chave: 'whatsapp', rotulo: 'WhatsApp', com: 'Com WhatsApp', sem: 'Sem WhatsApp', tem: (e) => e.whatsapp.tem },
];

export const SEGUIDORES_MAX = 1_000_000_000;
/** Faixa de seguidores vazia = sem restrição. `semNumero` (ligado por padrão): incluir quem tem Instagram mas a pesquisa não achou o número de seguidores (a maioria dos perfis não mostra o número nos resultados da busca). */
export const faixaPadrao = () => ({ min: null, max: null, semNumero: true });
/** `funcionamento`: 'qualquer' | 'agora' | 'hoje' | 'sabado' | 'domingo' (ver shared/funcionamento.js). `semHorario` (ligado por padrão): incluir quem a pesquisa não achou o horário. */
export const filtrosPadrao = () => ({ ...Object.fromEntries(FILTROS_SDR.map((f) => [f.chave, 'qualquer'])), seguidores: faixaPadrao(), funcionamento: 'qualquer', semHorario: true });

/**
 * Texto digitado → número de seguidores. Aceita "500", "10k", "1,5k", "1.5k", "10 mil", "2m", "2 mi", "1.500" (milhar).
 * Vazio → null (sem limite). Texto que não é número → undefined (a tela avisa).
 */
export function lerSeguidores(texto) {
  const t = String(texto ?? '').trim().toLowerCase().replace(/\s+/g, '');
  if (!t) return null;
  const m = /^(\d+(?:[.,]\d+)*)(k|mil|m|mi|milhao|milhão|milhoes|milhões)?$/.exec(t);
  if (!m) return undefined;
  const [, bruto, sufixo] = m;
  let numero;
  if (!sufixo && /^\d{1,3}([.,]\d{3})+$/.test(bruto)) numero = Number(bruto.replace(/[.,]/g, '')); // 1.500 / 10.000 = milhar
  else if (/^\d+([.,]\d+)?$/.test(bruto)) numero = Number(bruto.replace(',', '.'));
  else return undefined;
  const fator = !sufixo ? 1 : sufixo === 'k' || sufixo === 'mil' ? 1e3 : 1e6;
  const valor = Math.round(numero * fator);
  return Number.isFinite(valor) && valor >= 0 && valor <= SEGUIDORES_MAX ? valor : undefined;
}

/** 12500 → "12,5k"; 1200000 → "1,2M"; 850 → "850". */
export function formatarSeguidores(n) {
  if (n == null) return '';
  const casas = (v) => v.toFixed(v < 100 ? 1 : 0).replace(/\.0$/, '').replace('.', ',');
  if (n >= 1e6) return `${casas(n / 1e6)}M`;
  if (n >= 1e3) return `${casas(n / 1e3)}k`;
  return String(n);
}

/** "10k a 50k", "a partir de 10k", "até 5k" ou "" (sem limite). */
export function descreverFaixa({ min, max }) {
  if (min != null && max != null) return `${formatarSeguidores(min)} a ${formatarSeguidores(max)}`;
  if (min != null) return `a partir de ${formatarSeguidores(min)}`;
  if (max != null) return `até ${formatarSeguidores(max)}`;
  return '';
}

export const faixaAtiva = (f) => f?.min != null || f?.max != null;

/**
 * `filtros` = { instagram, site, whatsapp: 'qualquer'|'com'|'sem', seguidores: { min, max, semNumero }, funcionamento, semHorario }. Valor desconhecido = "qualquer".
 * Faixa de seguidores só vale para quem TEM Instagram; quem tem Instagram mas sem número só passa se `semNumero` estiver ligado.
 */
export function passaFiltros(empresa, filtros, agora = new Date()) {
  const basicos = FILTROS_SDR.every(({ chave, tem }) => {
    const f = filtros?.[chave];
    if (f === 'com') return tem(empresa);
    if (f === 'sem') return !tem(empresa);
    return true;
  });
  if (!basicos) return false;
  if (!passaFuncionamento(empresa.horarios ?? null, filtros?.funcionamento, filtros?.semHorario ?? true, agora)) return false;
  const faixa = filtros?.seguidores;
  if (!faixaAtiva(faixa)) return true;
  if (!empresa.instagram?.tem) return false;
  const n = empresa.instagram.seguidores;
  if (n == null) return !!faixa.semNumero;
  return (faixa.min == null || n >= faixa.min) && (faixa.max == null || n <= faixa.max);
}

export const SEGMENTOS_SUGERIDOS = ['Clínica odontológica', 'Salão de beleza', 'Barbearia', 'Pet shop', 'Academia', 'Restaurante', 'Loja de roupas', 'Estética e depilação', 'Oficina mecânica', 'Escritório de advocacia', 'Imobiliária', 'Padaria'];

/* ───────── CNPJ ───────── */

/** Só os 14 dígitos de um CNPJ (com ou sem pontuação) que passe na conta dos dígitos verificadores; senão null. */
export function normalizarCnpj(valor) {
  const d = String(valor ?? '').replace(/\D/g, '');
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return null;
  const dv = (base) => {
    let soma = 0;
    let peso = base.length - 7;
    for (const n of base) {
      soma += Number(n) * peso--;
      if (peso < 2) peso = 9;
    }
    const r = soma % 11;
    return r < 2 ? 0 : 11 - r;
  };
  const d1 = dv(d.slice(0, 12));
  const d2 = dv(d.slice(0, 12) + d1);
  return d1 === Number(d[12]) && d2 === Number(d[13]) ? d : null;
}

/** 12345678000190 → "12.345.678/0001-90" (ou "" se não for um CNPJ de 14 dígitos). */
export const formatarCnpj = (d) => (/^\d{14}$/.test(String(d ?? '')) ? String(d).replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : '');
