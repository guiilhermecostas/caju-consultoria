// Contrato digital: regras que o servidor e as telas (painel e página de assinatura) usam do mesmo jeito.
// Fonte única de limites, estados e validações. O servidor sempre decide; a tela só adianta o aviso.

/** Quem assina pela Caju. O nome e o cargo de quem assina ficam na configuração (aba Contrato do CRM). */
export const EMPRESA_CAJU = Object.freeze({ nome: 'Caju Consultoria', cnpj: '68.316.349/0001-70' });

export const LIMITES_CONTRATO = Object.freeze({
  pdfBytes: 6 * 1024 * 1024, // PDF do contrato (base64 no envio: ~8 MB)
  paginas: 150,
  porCliente: 10, // contratos por cliente do CRM
  imagemBytes: 1_300_000, // cada foto (RG frente, RG verso, selfie), já reduzida pelo navegador para JPEG
  assinaturaBytes: 300_000, // PNG da assinatura desenhada
  validadeDias: 14, // o link para assinar vale por 14 dias
  baixarAposAssinarDias: 7, // depois de assinar, o cliente ainda baixa a cópia pelo mesmo link por 7 dias
  envios: 15, // quantas vezes o mesmo contrato pode ser (re)enviado
  copias: 20, // cópias assinadas enviadas por e-mail
  nomeSignatario: { min: 5, max: 120 },
});

export const STATUS_CONTRATO = Object.freeze(['rascunho', 'enviado', 'assinado', 'cancelado']);
/** O que a tela mostra. "expirado" não é gravado: é um envio cujo prazo passou (ver `situacaoContrato`). */
export const ROTULO_SITUACAO = Object.freeze({
  rascunho: 'Rascunho · não enviado',
  enviado: 'Enviado · aguardando assinatura',
  expirado: 'Link expirado',
  assinado: 'Assinado',
  cancelado: 'Cancelado',
});

/** Estado de verdade do contrato agora: um envio com o prazo vencido vira "expirado". */
export function situacaoContrato(contrato, agora = new Date()) {
  if (contrato.status === 'enviado' && contrato.expira_em && new Date(contrato.expira_em) <= new Date(agora)) return 'expirado';
  return contrato.status;
}

/** Qualidade de quem assina pela empresa do cliente. */
export const CARGOS_SIGNATARIO = Object.freeze([
  { id: 'socio-administrador', rotulo: 'Sócio(a) administrador(a)' },
  { id: 'administrador', rotulo: 'Administrador(a)' },
  { id: 'socio', rotulo: 'Sócio(a)' },
  { id: 'diretor', rotulo: 'Diretor(a)' },
  { id: 'titular', rotulo: 'Titular (empresário individual / MEI)' },
  { id: 'procurador', rotulo: 'Procurador(a) com poderes' },
]);
export const IDS_CARGOS = Object.freeze(CARGOS_SIGNATARIO.map((c) => c.id));
export const rotuloCargo = (id) => CARGOS_SIGNATARIO.find((c) => c.id === id)?.rotulo ?? '';

/** As fotos que o representante legal envia (e onde ficam guardadas). */
export const PROVAS = Object.freeze(['rg-frente', 'rg-verso', 'selfie', 'assinatura']);
export const ROTULO_PROVA = Object.freeze({ 'rg-frente': 'RG · frente', 'rg-verso': 'RG · verso', selfie: 'Verificação facial', assinatura: 'Assinatura desenhada' });

export const soDigitos = (t) => String(t ?? '').replace(/\D/g, '');

/** CPF com os dois dígitos verificadores corretos (e não todos iguais). */
export function cpfValido(valor) {
  const d = soDigitos(valor);
  if (!/^\d{11}$/.test(d) || /^(\d)\1{10}$/.test(d)) return false;
  const digito = (base) => {
    let soma = 0;
    for (let i = 0; i < base; i += 1) soma += Number(d[i]) * (base + 1 - i);
    const resto = (soma * 10) % 11;
    return resto === 10 ? 0 : resto;
  };
  return digito(9) === Number(d[9]) && digito(10) === Number(d[10]);
}

export const formatarCpf = (valor) => {
  const d = soDigitos(valor);
  return d.length === 11 ? `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}` : String(valor ?? '');
};
/** 123.456.789-09 → ***.456.789-** (para histórico, e-mail e quem não precisa do número inteiro). */
export const mascararCpf = (valor) => {
  const d = soDigitos(valor);
  return d.length === 11 ? `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**` : '';
};

/** Nome completo: pelo menos duas palavras, só letras (com acento), espaço, apóstrofo, ponto e hífen. */
export function nomeCompletoValido(nome) {
  const n = String(nome ?? '').replace(/\s+/g, ' ').trim();
  const { min, max } = LIMITES_CONTRATO.nomeSignatario;
  if (n.length < min || n.length > max) return false;
  if (!/^[\p{L}][\p{L}\p{M}'’.\- ]*$/u.test(n)) return false;
  return n.split(' ').filter((p) => p.replace(/[^\p{L}]/gu, '').length >= 2).length >= 2;
}

/** O código do documento que aparece na folha de assinaturas e no e-mail (parte do id, só para conferência humana). */
export const codigoDoContrato = (id) => `CJ-${String(id ?? '').replace(/-/g, '').slice(0, 8).toUpperCase()}`;

/** E-mail de quem recebe o link: `ana@empresa.com` → `a**@empresa.com` (a página de assinatura nunca mostra o endereço inteiro). */
export function mascararEmail(email) {
  const [usuario = '', dominio = ''] = String(email ?? '').split('@');
  if (!usuario || !dominio) return '';
  return `${usuario[0]}${'*'.repeat(Math.min(Math.max(usuario.length - 1, 2), 6))}@${dominio}`;
}

/** Um token de link é base64url de 32 bytes (43 letras). Qualquer outra coisa nem vai ao banco. */
export const TOKEN_CONTRATO = /^[A-Za-z0-9_-]{43}$/;
