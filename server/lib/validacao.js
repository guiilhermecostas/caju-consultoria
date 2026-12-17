// Validação e saneamento de TODA entrada vinda do navegador. Nada chega ao banco ou ao e-mail sem passar por aqui.
// Regras iguais às do front (shared/opcoes.js), porque o front pode ser burlado: o servidor é quem manda.
import { z } from 'zod';
import { EQUIPES, FATURAMENTOS, SERVICOS } from '../../shared/opcoes.js';
import { IDS_FUNCOES, IDS_SECOES } from '../../shared/acesso.js';
import { LIMITES_ATIVIDADE, limparAlvo } from '../../shared/atividade.js';
import { CORES_ETIQUETA, IDS_ETAPAS, LIMITES_ETIQUETAS, semEmailReal } from '../../shared/crm.js';
import { IDS_FORMAS, LIMITES_VENDA } from '../../shared/vendas.js';
import { dataValida, somarDias } from './tempo.js';
import { IDS_FUNCIONAMENTO } from '../../shared/funcionamento.js';
import { AVALIACOES_MAX, ESTADOS_FILTRO, LIMITES_SDR, SEGUIDORES_MAX, normalizarCnpj } from '../../shared/sdr.js';
import { ErroHttp } from './erros.js';
import { IDS_TIPOS_META, LIMITES_META } from '../../shared/metas.js';
import { LIMITES_RETORNO } from '../../shared/retornos.js';
import { IDS_RESULTADOS, LIMITES_LIGACAO } from '../../shared/ligacao.js';
import { IDS_PERIODOS_DESEMPENHO } from '../../shared/desempenho.js';
import { IDS_PERIODOS_KPI, LIMITES_KPI } from '../../shared/kpi.js';
import { IDS_TIPOS_CONHECIMENTO, LIMITES_SDRIA } from '../../shared/sdr-ia.js';
import { IDS_CARGOS, LIMITES_CONTRATO, PROVAS, cpfValido, nomeCompletoValido, soDigitos } from '../../shared/contrato.js';
import { LIMITES_APRESENTACAO } from '../../shared/apresentacao.js';
import { IDS_MOTIVOS_CLIENTE, LIMITES_RESULTADO, IDS_RESULTADOS as IDS_RESULTADOS_REUNIAO } from '../../shared/resultados.js';

// Remove caracteres de controle e os que invertem o sentido do texto (spoofing). `quebras` mantém \n.
export const limpar = (s, quebras = false) => {
  const base = s.normalize('NFC').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩﻿]/g, '');
  return quebras ? base.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim() : base.replace(/\s+/g, ' ').trim();
};

const texto = (min, max, msg) =>
  z
    .string({ error: msg.vazio })
    .transform((s) => limpar(s))
    .pipe(z.string().min(min, { error: msg.curto }).max(max, { error: msg.longo }));

const instagram = z
  .string({ error: 'Informe o @ do Instagram ou marque N/A.' })
  .transform((s) => {
    const v = limpar(s).replace(/^@/, '').toLowerCase();
    return /^n\/?a$/.test(v) ? 'N/A' : v;
  })
  .refine((v) => v === 'N/A' || /^(?!\.)[a-z0-9._]{1,30}$/.test(v), { error: 'Use só letras, números, ponto e sublinhado, sem espaços.' });

const whatsapp = z
  .string({ error: 'Informe o seu WhatsApp com DDD.' })
  .transform((s) => {
    let d = s.replace(/\D/g, '');
    if ((d.length === 12 || d.length === 13) && d.startsWith('55')) d = d.slice(2);
    return d.length === 10 || d.length === 11 ? `55${d}` : '#invalido';
  })
  .refine((v) => /^55[1-9]\d\d{8,9}$/.test(v), { error: 'Informe o WhatsApp com DDD, por exemplo (11) 98888-7777.' });

const email = z
  .string({ error: 'Informe o seu e-mail.' })
  .transform((s) => limpar(s).toLowerCase())
  .pipe(z.string().max(254, { error: 'E-mail longo demais.' }).pipe(z.email({ error: 'Esse e-mail não parece válido.' })));

export const esquemaAgendamento = z.strictObject({
  nome: texto(3, 120, { vazio: 'Informe seu nome e sobrenome.', curto: 'Informe seu nome e sobrenome.', longo: 'Nome longo demais.' }).refine((s) => /\S+ \S+/.test(s), {
    error: 'Informe nome e sobrenome.',
  }),
  empresa: texto(2, 120, { vazio: 'Informe o nome da empresa.', curto: 'Informe o nome da empresa.', longo: 'Nome da empresa longo demais.' }),
  instagram,
  equipe: z.enum(EQUIPES.map((o) => o.valor), { error: 'Escolha o tamanho da equipe.' }),
  faturamento: z.enum(FATURAMENTOS.map((o) => o.valor), { error: 'Escolha a faixa de faturamento.' }),
  dor: z
    .string({ error: 'Conte qual é a sua maior dor hoje.' })
    .transform((s) => limpar(s, true))
    .pipe(z.string().min(10, { error: 'Conte um pouco mais (mínimo de 10 letras).' }).max(1000, { error: 'Resuma em até 1000 caracteres.' })),
  data: z.string({ error: 'Escolha um dia.' }).regex(/^\d{4}-\d{2}-\d{2}$/, { error: 'Escolha um dia.' }),
  hora: z.string({ error: 'Escolha um horário.' }).regex(/^\d{2}:\d{2}$/, { error: 'Escolha um horário.' }),
  email,
  whatsapp,
  interesse: z.enum(SERVICOS).optional().catch(undefined),
  site: z.string().max(200).optional(), // isca anti-robô: humanos nunca preenchem
});

// Encaixe (painel): reunião incluída por quem atende, inclusive para hoje. Sem o questionário do site.
export const esquemaEncaixe = z.strictObject({
  nome: texto(2, 120, { vazio: 'Informe o nome do cliente.', curto: 'Informe o nome do cliente.', longo: 'Nome longo demais.' }),
  empresa: z
    .string({ error: 'Empresa inválida.' })
    .transform((v) => limpar(v))
    .pipe(z.string().max(120, { error: 'Nome da empresa longo demais.' }))
    .optional()
    .transform((v) => (v && v.length >= 2 ? v : undefined)),
  email,
  whatsapp,
  data: z.string({ error: 'Escolha um dia.' }).regex(/^\d{4}-\d{2}-\d{2}$/, { error: 'Escolha um dia.' }),
  hora: z.string({ error: 'Escolha um horário.' }).regex(/^\d{2}:\d{2}$/, { error: 'Escolha um horário.' }),
  observacao: z
    .string({ error: 'Observação inválida.' })
    .transform((v) => limpar(v, true))
    .pipe(z.string().max(1000, { error: 'Resuma em até 1000 caracteres.' }))
    .optional()
    .transform((v) => v || undefined)
    .refine((v) => v === undefined || v.length >= 10, { error: 'Escreva ao menos 10 letras ou deixe em branco.' }),
});
/**
 * Reunião marcada pelo cartão do cliente do CRM. O que vem em branco (nome, empresa, WhatsApp) é completado com o cadastro do cliente
 * e tudo passa pelo `esquemaEncaixe` no serviço; aqui só se limita o tamanho e se recusa campo desconhecido.
 */
const textoLivre = (max) => z.string({ error: 'Texto inválido.' }).max(max, { error: 'Texto longo demais.' }).optional();
export const esquemaReuniaoDoCliente = z.strictObject({
  nome: textoLivre(200),
  empresa: textoLivre(200),
  email: z.string({ error: 'Informe o e-mail do cliente.' }).max(300, { error: 'E-mail longo demais.' }).optional(), // vazio: vale o e-mail do cadastro do cliente
  whatsapp: textoLivre(40),
  data: z.string({ error: 'Escolha um dia.' }).regex(/^\d{4}-\d{2}-\d{2}$/, { error: 'Escolha um dia.' }),
  hora: z.string({ error: 'Escolha um horário.' }).regex(/^\d{2}:\d{2}$/, { error: 'Escolha um horário.' }),
  observacao: textoLivre(2000),
});
export const esquemaDiaEncaixe = z.strictObject({ data: z.string({ error: 'Escolha um dia.' }).regex(/^\d{4}-\d{2}-\d{2}$/, { error: 'Escolha um dia.' }) });
/** Remarcar uma reunião pelo painel: só o dia e o horário novos (o resto da reunião não muda). As regras de negócio ficam em `agenda.remarcarPelaEquipe`. */
export const esquemaRemarcarReuniao = z.strictObject({
  data: z.string({ error: 'Escolha um dia.' }).regex(/^\d{4}-\d{2}-\d{2}$/, { error: 'Escolha um dia.' }),
  hora: z.string({ error: 'Escolha um horário.' }).regex(/^\d{2}:\d{2}$/, { error: 'Escolha um horário.' }),
});

export const esquemaPedirCodigo = z.strictObject({ email });
export const esquemaEntrar = z.strictObject({ email, codigo: z.string().regex(/^\d{6}$/, { error: 'O código tem 6 números.' }) });
export const esquemaId = z.uuid({ error: 'Identificador inválido.' });
/** Nome com que o convidado aparece na sala (o painel corrige quando o cadastro veio errado). O banco exige 3 a 120 letras; na sala vale até 40. */
export const esquemaRenomearConvidado = z.strictObject({ nome: texto(3, 40, { vazio: 'Informe o nome.', curto: 'O nome precisa ter ao menos 3 letras.', longo: 'Nome longo demais (até 40 letras).' }) });

export const esquemaFiltro = z.enum(['proximos', 'passados', 'cancelados']).catch('proximos');

/** Valida e devolve o dado limpo, ou lança ErroHttp 422 com a mensagem de cada campo. */
export function validar(esquema, entrada) {
  const r = esquema.safeParse(entrada);
  if (r.success) return r.data;
  const campos = {};
  for (const problema of r.error.issues) {
    const campo = String(problema.path[0] ?? '_');
    campos[campo] ??= problema.message;
  }
  throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', campos);
}

// SDR: busca de empresas. strict: campo desconhecido é recusado. O token de página só tem os caracteres que o Google usa.
export const esquemaBuscaSdr = z.strictObject({
  segmento: texto(LIMITES_SDR.segmento.min, LIMITES_SDR.segmento.max, { vazio: 'Diga o que você procura.', curto: 'Diga o que você procura (mínimo de 2 letras).', longo: 'Descreva em até 80 letras.' }),
  local: texto(LIMITES_SDR.local.min, LIMITES_SDR.local.max, { vazio: 'Diga a região.', curto: 'Diga a região (bairro, cidade ou estado).', longo: 'Região longa demais (até 100 letras).' }),
  verificarSites: z.boolean({ error: 'Valor inválido.' }).default(true),
  // De onde vêm as empresas: 'ia' (Claude + busca na web), 'maps' (Google Maps pelo Apify) ou as duas juntas (a mesma empresa vira uma ficha só).
  fontes: z.array(z.enum(['ia', 'maps'], { error: 'Fonte inválida.' }), { error: 'Escolha de onde buscar.' }).min(1, { error: 'Escolha ao menos uma fonte de busca.' }).max(2, { error: 'Fontes demais.' }).refine((l) => new Set(l).size === l.length, { error: 'Fonte repetida.' }).default(['ia']),
  fonte: z.enum(['ia'], { error: 'Fonte inválida.' }).optional(), // antigo: painéis abertos antes desta versão ainda mandam; vale como fontes ['ia']
  filtros: z
    .strictObject({
      ...Object.fromEntries(['instagram', 'site', 'whatsapp'].map((k) => [k, z.enum(ESTADOS_FILTRO).default('qualquer')])),
      seguidores: z
        .strictObject({
          min: z.number().int({ error: 'Seguidores inválido.' }).min(0).max(SEGUIDORES_MAX).nullable().default(null),
          max: z.number().int({ error: 'Seguidores inválido.' }).min(0).max(SEGUIDORES_MAX).nullable().default(null),
          semNumero: z.boolean().default(false),
        })
        .refine((f) => f.min == null || f.max == null || f.min <= f.max, { error: 'O mínimo de seguidores não pode ser maior que o máximo.' })
        .optional(),
      avaliacoes: z
        .strictObject({
          min: z.number().int({ error: 'Avaliações inválido.' }).min(0).max(AVALIACOES_MAX).nullable().default(null),
          max: z.number().int({ error: 'Avaliações inválido.' }).min(0).max(AVALIACOES_MAX).nullable().default(null),
          semNumero: z.boolean().default(false),
        })
        .refine((f) => f.min == null || f.max == null || f.min <= f.max, { error: 'O mínimo de avaliações não pode ser maior que o máximo.' })
        .optional(),
      funcionamento: z.enum(IDS_FUNCIONAMENTO, { error: 'Funcionamento inválido.' }).default('qualquer'),
      semHorario: z.boolean().default(true),
    })
    .optional(),
  excluir: z.array(texto(1, 120, { vazio: 'Nome inválido.', curto: 'Nome inválido.', longo: 'Nome longo demais.' })).max(60, { error: 'Itens demais.' }).optional(),
  // "Carregar mais": 2ª, 3ª… rodada (a IA explora outros bairros). A tela limita a 3; aqui só impede valor absurdo.
  rodada: z.number({ error: 'Rodada inválida.' }).int({ error: 'Rodada inválida.' }).min(1, { error: 'Rodada inválida.' }).max(5, { error: 'Rodada inválida.' }).default(1),
});

// Modo SDR da SDR IA: liga/desliga e o que buscar. Só os filtros EXTRAS vêm do navegador: Instagram, WhatsApp e "aberta agora" são sempre
// obrigatórios e decididos no servidor (por isso o schema é estrito: um campo `instagram` ou `whatsapp` aqui é recusado).
const faixaModo = (nome, maximo) =>
  z
    .strictObject({
      min: z.number({ error: `${nome} inválido.` }).int({ error: `${nome} inválido.` }).min(0).max(maximo).nullable().default(null),
      max: z.number({ error: `${nome} inválido.` }).int({ error: `${nome} inválido.` }).min(0).max(maximo).nullable().default(null),
      semNumero: z.boolean().default(true),
    })
    .refine((f) => f.min == null || f.max == null || f.min <= f.max, { error: `O mínimo de ${nome.toLowerCase()} não pode ser maior que o máximo.` });
const textoModo = (max, msg) => z.string({ error: msg }).transform((s) => limpar(s)).pipe(z.string().max(max, { error: msg }));
export const esquemaModoSdr = z
  .strictObject({
    ligado: z.boolean({ error: 'Valor inválido.' }),
    segmento: textoModo(LIMITES_SDR.segmento.max, 'Descreva o nicho em até 80 letras.'),
    local: textoModo(LIMITES_SDR.local.max, 'Região longa demais (até 100 letras).'),
    filtros: z
      .strictObject({
        site: z.enum(ESTADOS_FILTRO, { error: 'Filtro inválido.' }).default('qualquer'),
        // De onde o modo busca: Claude, Google Maps ou os dois (Instagram, WhatsApp e "aberta agora" valem para qualquer fonte).
        fontes: z.array(z.enum(['ia', 'maps'], { error: 'Fonte inválida.' }), { error: 'Escolha de onde buscar.' }).min(1, { error: 'Escolha ao menos uma fonte.' }).max(2).refine((l) => new Set(l).size === l.length, { error: 'Fonte repetida.' }).default(['ia']),
        seguidores: faixaModo('Seguidores', SEGUIDORES_MAX).optional(),
        avaliacoes: faixaModo('Avaliações', AVALIACOES_MAX).optional(),
      })
      .optional(),
  })
  .refine((d) => !d.ligado || d.segmento.length >= LIMITES_SDR.segmento.min, { path: ['segmento'], error: 'Diga o nicho (mínimo de 2 letras).' })
  .refine((d) => !d.ligado || d.local.length >= LIMITES_SDR.local.min, { path: ['local'], error: 'Diga a região (bairro, cidade ou estado).' });

// SDR · procurar o CNPJ de empresas já listadas (segunda etapa, cada pedido custa uma pesquisa na web). Só o que identifica a empresa;
// o servidor refaz toda a higienização (nada daqui vira link ou comando). `id` é o que o próprio servidor gerou na busca.
const textoOpcional = (max) =>
  z
    .string({ error: 'Texto inválido.' })
    .transform((s) => limpar(s))
    .pipe(z.string().max(max, { error: 'Texto longo demais.' }))
    .nullish()
    .transform((v) => v || undefined);
export const esquemaProcurarCnpj = z.strictObject({
  local: texto(LIMITES_SDR.local.min, LIMITES_SDR.local.max, { vazio: 'Diga a região.', curto: 'Diga a região.', longo: 'Região longa demais.' }),
  empresas: z
    .array(
      z.strictObject({
        id: z.string({ error: 'Empresa inválida.' }).regex(/^ia-[0-9a-f]{16}$/, { error: 'Empresa inválida.' }),
        nome: texto(2, 120, { vazio: 'Nome inválido.', curto: 'Nome inválido.', longo: 'Nome longo demais.' }),
        endereco: textoOpcional(200),
        site: textoOpcional(300),
        instagram: textoOpcional(40),
        telefone: textoOpcional(40),
      }),
      { error: 'Lista de empresas inválida.' },
    )
    .min(1, { error: 'Escolha ao menos uma empresa.' })
    .max(8, { error: 'No máximo 8 empresas por vez.' }),
});

// ───────── equipe do painel ─────────
const nomePessoa = texto(2, 80, { vazio: 'Informe o nome.', curto: 'Informe o nome (mínimo de 2 letras).', longo: 'Nome longo demais (até 80 letras).' });
const listaPermissoes = z.array(z.enum(IDS_SECOES, { error: 'Área inválida.' }), { error: 'Áreas inválidas.' }).max(IDS_SECOES.length);

export const esquemaConvite = z.strictObject({
  email,
  nome: nomePessoa,
  papel: z.enum(['admin', 'membro'], { error: 'Escolha o tipo de acesso.' }),
  funcao: z.enum(IDS_FUNCOES, { error: 'Escolha a função.' }),
  permissoes: listaPermissoes.default([]),
});

export const esquemaEditarMembro = z
  .strictObject({
    nome: nomePessoa.optional(),
    papel: z.enum(['admin', 'membro'], { error: 'Tipo de acesso inválido.' }).optional(),
    funcao: z.enum(IDS_FUNCOES, { error: 'Função inválida.' }).optional(),
    permissoes: listaPermissoes.optional(),
    ativo: z.boolean({ error: 'Valor inválido.' }).optional(),
  })
  .refine((o) => Object.keys(o).length > 0, { error: 'Nada para alterar.' });

// ───────── CRM ─────────
const opcional = (max) =>
  z
    .string({ error: 'Texto inválido.' })
    .transform((s) => limpar(s))
    .pipe(z.string().max(max, { error: `Use até ${max} letras.` }))
    .transform((s) => s || null)
    .nullable()
    .optional();

const zapDigitos = z
  .string({ error: 'WhatsApp inválido.' })
  .transform((s) => {
    const d = s.replace(/\D/g, '');
    return d.length === 10 || d.length === 11 ? `55${d}` : d; // número só com DDD vira brasileiro (+55): é a mesma chave da busca do SDR
  })
  .pipe(z.string().regex(/^\d{10,15}$/, { error: 'WhatsApp inválido (use DDD + número).' }))
  .nullable()
  .optional();

const instagramLead = z
  .string({ error: 'Instagram inválido.' })
  .transform((s) => limpar(s).replace(/^@/, '').toLowerCase())
  .pipe(z.string().regex(/^[a-z0-9._]{1,30}$/, { error: 'Instagram inválido.' }))
  .nullable()
  .optional();

const siteLead = z
  .string({ error: 'Endereço do site inválido.' })
  .transform((s) => limpar(s))
  .pipe(
    z
      .string()
      .max(300, { error: 'Endereço do site longo demais.' })
      .refine(
        (v) => {
          try {
            const u = new URL(v);
            return /^https?:$/.test(u.protocol) && !u.username && !u.password;
          } catch {
            return false;
          }
        },
        { error: 'Endereço do site inválido.' },
      ),
  )
  .nullable()
  .optional();

const cnpjLead = z
  .string({ error: 'CNPJ inválido.' })
  .transform((s) => normalizarCnpj(s) ?? '#invalido')
  .pipe(z.string().regex(/^\d{14}$/, { error: 'CNPJ inválido.' }))
  .nullable()
  .optional();

const emailPessoa = email.nullable().optional();
/** E-mail do cliente no CRM: vazio vira nulo; o endereço "sem e-mail" do WhatsApp (shared/crm.js) nunca é um e-mail de verdade. */
const emailCliente = z
  .string({ error: 'E-mail inválido.' })
  .transform((s) => limpar(s).toLowerCase())
  .pipe(z.string().max(254, { error: 'E-mail longo demais.' }).pipe(z.email({ error: 'Esse e-mail não parece válido.' })).refine((v) => !semEmailReal(v), { error: 'Esse e-mail não parece válido.' }))
  .nullable()
  .optional();
/** Endereço de e-mail válido (já em minúsculas) ou null: usado nos textos lidos da web, que nunca podem derrubar uma gravação. */
export function emailValido(texto) {
  const r = emailCliente.safeParse(texto);
  return r.success && r.data ? r.data : null;
}
const notasLead = z.string({ error: 'Notas inválidas.' }).transform((s) => limpar(s, true)).pipe(z.string().max(4000, { error: 'Notas longas demais (até 4000 letras).' }));

const camposContato = {
  nome: texto(1, 160, { vazio: 'Informe o nome da empresa.', curto: 'Informe o nome da empresa.', longo: 'Nome longo demais (até 160 letras).' }),
  categoria: opcional(120),
  endereco: opcional(300),
  whatsapp: zapDigitos,
  telefone: opcional(40),
  email: emailCliente,
  instagram: instagramLead,
  seguidores: z.number({ error: 'Seguidores inválido.' }).int().min(0).max(2_000_000_000).nullable().optional(),
  site: siteLead,
  cnpj: cnpjLead,
  razaoSocial: opcional(200),
  socios: z.array(z.strictObject({ nome: texto(1, 120, { vazio: 'Sócio inválido.', curto: 'Sócio inválido.', longo: 'Nome de sócio longo demais.' }), qualificacao: opcional(80) })).max(12).optional(),
  googleStatus: z.enum(['on', 'off', 'desconhecido'], { error: 'Valor inválido.' }).nullable().optional(),
  // Dados da busca do SDR que alimentam os KPIs (nicho explorado, região e o tamanho da empresa no Google).
  nicho: opcional(LIMITES_KPI.nicho),
  regiao: opcional(LIMITES_KPI.regiao),
  avaliacoes: z.number({ error: 'Avaliações inválido.' }).int().min(0).max(AVALIACOES_MAX).nullable().optional(),
  nota: z.number({ error: 'Nota inválida.' }).min(0).max(5).nullable().optional(),
};

export const esquemaLeadNovo = z.strictObject({
  ...camposContato,
  origem: z.enum(['sdr', 'manual']).default('manual'),
  etapa: z.enum(IDS_ETAPAS, { error: 'Etapa inválida.' }).optional(),
  notas: notasLead.optional(),
  sdr: emailPessoa,
  closer: emailPessoa,
});

export const esquemaLeadEditar = z
  .strictObject({
    ...Object.fromEntries(['nome', 'categoria', 'endereco', 'whatsapp', 'telefone', 'email', 'instagram', 'site'].map((k) => [k, k === 'nome' ? camposContato.nome.optional() : camposContato[k]])),
    notas: notasLead.optional(),
    sdr: emailPessoa,
    closer: emailPessoa,
  })
  .refine((o) => Object.keys(o).length > 0, { error: 'Nada para alterar.' });

export const esquemaLeadMover = z.strictObject({
  etapa: z.enum(IDS_ETAPAS, { error: 'Etapa inválida.' }),
  antesDe: z.uuid({ error: 'Identificador inválido.' }).nullable().optional(), // fica antes deste cartão; vazio = no fim da coluna
});

// ───────── WhatsApp (Suporte) ─────────
export const esquemaChatId = z.string({ error: 'Conversa inválida.' }).regex(/^\d{5,20}-[sl]$/, { error: 'Conversa inválida.' });
// Recado de voz gravado no navegador (WebM/Opus ou Ogg/Opus em base64; o servidor confere os bytes de verdade, ver lib/audio-ogg.js).
export const esquemaEnviarAudio = z.strictObject({
  audio: z.string({ error: 'Áudio inválido.' }).min(100, { error: 'Áudio inválido.' }).max(4_200_000, { error: 'Áudio grande demais.' }).regex(/^[A-Za-z0-9+/]+={0,2}$/, { error: 'Áudio inválido.' }),
  ondas: z.array(z.number().int().min(0).max(100)).max(64).optional(),
});
// "+" do Suporte: só o número (com DDD). O texto do primeiro recado é fixo, decidido no servidor.
export const esquemaAbrirConversa = z.strictObject({ numero: z.string({ error: 'Digite o número com DDD.' }).trim().min(8, { error: 'Digite o número com DDD.' }).max(30, { error: 'Número inválido.' }) });
export const esquemaMsgId = z.string({ error: 'Mensagem inválida.' }).regex(/^[\w.:-]{1,64}$/, { error: 'Mensagem inválida.' });
export const esquemaEnviarMensagem = z.strictObject({
  texto: z.string({ error: 'Escreva a mensagem.' }).transform((s) => limpar(s, true)).pipe(z.string().min(1, { error: 'Escreva a mensagem.' }).max(4000, { error: 'Mensagem longa demais (até 4000 letras).' })),
});
// Abordagem pelo SDR: o cartão da empresa (campos de contato) — o texto enviado é fixo, decidido no servidor.
export const esquemaAbordar = z.strictObject({ empresa: z.strictObject(camposContato) });
// Lista de ligações do SDR: várias empresas de uma vez para o CRM (no máx. 50 por pedido; a tela manda em blocos).
export const esquemaSalvarLote = z.strictObject({
  empresas: z.array(z.strictObject(camposContato), { error: 'Lista de empresas inválida.' }).min(1, { error: 'Escolha ao menos uma empresa.' }).max(50, { error: 'No máximo 50 empresas por vez.' }),
});

// ───────── CRM: comentários, etiquetas, anexos, checklists e vendas ─────────
const idUuid = z.uuid({ error: 'Identificador inválido.' });
export const esquemaComentario = z.strictObject({
  texto: z.string({ error: 'Escreva o comentário.' }).transform((s) => limpar(s, true)).pipe(z.string().min(1, { error: 'Escreva o comentário.' }).max(2000, { error: 'Comentário longo demais (até 2000 letras).' })),
});

const nomeEtiqueta = texto(1, LIMITES_ETIQUETAS.nome, { vazio: 'Dê um nome à etiqueta.', curto: 'Dê um nome à etiqueta.', longo: `Use até ${LIMITES_ETIQUETAS.nome} letras.` });
const corEtiqueta = z.enum(CORES_ETIQUETA, { error: 'Cor inválida.' });
export const esquemaEtiqueta = z.strictObject({ nome: nomeEtiqueta, cor: corEtiqueta.default('cinza') });
export const esquemaEtiquetaEditar = z.strictObject({ nome: nomeEtiqueta.optional(), cor: corEtiqueta.optional() }).refine((o) => Object.keys(o).length > 0, { error: 'Nada para alterar.' });
export const esquemaEtiquetasDoLead = z.strictObject({ ids: z.array(idUuid).max(LIMITES_ETIQUETAS.porLead, { error: `Use até ${LIMITES_ETIQUETAS.porLead} etiquetas por cliente.` }) });

// Arquivo em base64 dentro do JSON (a rota de envio tem limite maior que o das demais; ver app.js). O conteúdo é conferido em lib/anexos.js.
export const esquemaAnexo = z.strictObject({
  nome: z.string({ error: 'Arquivo sem nome.' }).min(1, { error: 'Arquivo sem nome.' }).max(300, { error: 'Nome do arquivo longo demais.' }),
  conteudo: z.string({ error: 'Arquivo vazio.' }).min(4, { error: 'Arquivo vazio.' }).regex(/^[A-Za-z0-9+/]+={0,2}$/, { error: 'Arquivo inválido.' }),
});

// ───────── apresentação da reunião (PDFs mostrados na sala) ─────────
/** Subir o PDF: nome + arquivo em base64 (a rota de envio tem limite maior que o das demais; ver app.js). O conteúdo é conferido no serviço. */
export const esquemaApresentacaoNova = esquemaAnexo;
export const esquemaApresentacaoTitulo = z.strictObject({
  titulo: texto(LIMITES_APRESENTACAO.titulo.min, LIMITES_APRESENTACAO.titulo.max, { vazio: 'Informe o título.', curto: `O título precisa ter ao menos ${LIMITES_APRESENTACAO.titulo.min} letras.`, longo: `Título longo demais (até ${LIMITES_APRESENTACAO.titulo.max} letras).` }),
});

// ───────── contrato digital ─────────
const base64 = (max, vazio) => z.string({ error: vazio }).min(4, { error: vazio }).max(Math.ceil((max * 4) / 3) + 8, { error: 'Arquivo grande demais.' }).regex(/^[A-Za-z0-9+/]+={0,2}$/, { error: 'Arquivo inválido.' });
const emailDestino = z
  .string({ error: 'Informe o e-mail.' })
  .transform((s) => limpar(s).toLowerCase())
  .pipe(z.string().min(1, { error: 'Informe o e-mail.' }).max(254, { error: 'E-mail longo demais.' }).pipe(z.email({ error: 'Esse e-mail não parece válido.' })).refine((v) => !semEmailReal(v), { error: 'Esse e-mail não parece válido.' }));
/** Anexar o contrato: mesmo formato do anexo comum (nome + PDF em base64). */
export const esquemaContratoNovo = esquemaAnexo;
export const esquemaContratoEnvio = z.strictObject({ email: emailDestino });
export const esquemaContratoConfig = z.strictObject({
  nome: texto(3, 120, { vazio: 'Informe o nome de quem assina pela Caju.', curto: 'O nome precisa ter ao menos 3 letras.', longo: 'Nome longo demais (até 120 letras).' }),
  cargo: texto(2, 80, { vazio: 'Informe o cargo.', curto: 'Informe o cargo.', longo: 'Cargo longo demais (até 80 letras).' }),
  assinatura: base64(LIMITES_CONTRATO.assinaturaBytes, 'Desenhe a assinatura.'),
});
export const esquemaProvaContrato = z.enum(PROVAS, { error: 'Documento inválido.' });
export const esquemaBaixarContrato = z.object({ tipo: z.enum(['original']).optional() });
/** O que o representante legal manda ao assinar (rota pública): tudo é conferido de novo no servidor. */
export const esquemaAssinarContrato = z.strictObject({
  nome: z.string({ error: 'Informe o nome completo.' }).transform((s) => limpar(s)).refine(nomeCompletoValido, { error: 'Informe o nome completo, como está no documento.' }),
  cpf: z.string({ error: 'Informe o CPF.' }).transform(soDigitos).refine(cpfValido, { error: 'Esse CPF não é válido. Confira os números.' }),
  cargo: z.enum(IDS_CARGOS, { error: 'Escolha a sua qualidade na empresa.' }),
  aceite: z.literal(true, { error: 'Confirme que leu o contrato.' }),
  consentimento: z.literal(true, { error: 'Autorize o uso dos seus dados para assinar.' }),
  rgFrente: base64(LIMITES_CONTRATO.imagemBytes, 'Envie a foto da frente do RG.'),
  rgVerso: base64(LIMITES_CONTRATO.imagemBytes, 'Envie a foto do verso do RG.'),
  selfie: base64(LIMITES_CONTRATO.imagemBytes, 'Faça a verificação facial.'),
  assinatura: base64(LIMITES_CONTRATO.assinaturaBytes, 'Desenhe a sua assinatura.'),
});

export const esquemaChecklist = z.strictObject({ titulo: texto(1, 60, { vazio: 'Dê um título à lista.', curto: 'Dê um título à lista.', longo: 'Título longo demais (até 60 letras).' }) });
const textoTarefa = texto(1, 200, { vazio: 'Escreva a tarefa.', curto: 'Escreva a tarefa.', longo: 'Tarefa longa demais (até 200 letras).' });
export const esquemaTarefa = z.strictObject({ texto: textoTarefa });
export const esquemaTarefaEditar = z.strictObject({ texto: textoTarefa.optional(), feito: z.boolean({ error: 'Valor inválido.' }).optional() }).refine((o) => Object.keys(o).length > 0, { error: 'Nada para alterar.' });

const dataIso = z.string({ error: 'Informe a data.' }).refine((d) => dataValida(d) && d >= '2020-01-01' && d <= '2100-12-31', { error: 'Data inválida.' });
const centavos = z.number({ error: 'Informe o valor.' }).int({ error: 'Valor inválido.' }).min(1, { error: 'O valor precisa ser maior que zero.' }).max(LIMITES_VENDA.maxCentavos, { error: 'Valor alto demais.' });
export const esquemaVenda = z.strictObject({
  descricao: opcional(120),
  valorCentavos: centavos,
  forma: z.enum(IDS_FORMAS, { error: 'Escolha a forma de pagamento.' }),
  vendidoEm: dataIso.optional(),
  parcelas: z.array(z.strictObject({ valorCentavos: centavos, vencimento: dataIso }), { error: 'Informe as parcelas.' }).min(1, { error: 'Informe ao menos uma parcela.' }).max(LIMITES_VENDA.maxParcelas, { error: `No máximo ${LIMITES_VENDA.maxParcelas} parcelas.` }),
});
export const esquemaPagarParcela = z.strictObject({ pago: z.boolean({ error: 'Valor inválido.' }), data: dataIso.optional() });

// ───────── retornos: ligar de novo ao cliente no dia e horário combinados (relógio de São Paulo, resolvido no servidor) ─────────
const horaRetorno = z.string({ error: 'Informe o horário.' }).regex(/^([01]\d|2[0-3]):[0-5]\d$/, { error: 'Horário inválido (use HH:MM).' });
const notaRetorno = z.string({ error: 'Texto inválido.' }).transform((s) => limpar(s, true)).pipe(z.string().max(LIMITES_RETORNO.nota, { error: `Use até ${LIMITES_RETORNO.nota} letras.` }));
export const esquemaRetornoNovo = z.strictObject({ data: dataIso, hora: horaRetorno, nota: notaRetorno.optional(), responsavel: email.optional() });
export const esquemaRetornoEditar = z
  .strictObject({ data: dataIso.optional(), hora: horaRetorno.optional(), nota: notaRetorno.optional(), responsavel: email.optional() })
  .refine((o) => Object.keys(o).length > 0, { error: 'Nada para alterar.' })
  .refine((o) => (o.data === undefined) === (o.hora === undefined), { error: 'Informe o dia e o horário juntos.', path: ['hora'] });
export const esquemaRetornoFeito = z.strictObject({ feito: z.boolean({ error: 'Valor inválido.' }).default(true) });
export const esquemaFiltroRetornos = z.strictObject({ situacao: z.enum(['pendentes', 'feitos'], { error: 'Filtro inválido.' }).default('pendentes') });

// ───────── metas da equipe ─────────
const tituloMeta = texto(LIMITES_META.tituloMin, LIMITES_META.titulo, { vazio: 'Escreva o título da meta.', curto: 'O título precisa de ao menos 3 letras.', longo: `Título longo demais (até ${LIMITES_META.titulo} letras).` });
const alvoMeta = z.number({ error: 'Informe o alvo da meta.' }).int({ error: 'O alvo precisa ser um número inteiro.' }).min(1, { error: 'O alvo precisa ser ao menos 1.' }).max(LIMITES_META.alvoMax, { error: 'Alvo alto demais.' });
const descricaoMeta = z.string({ error: 'Texto inválido.' }).transform((s) => limpar(s, true)).pipe(z.string().max(LIMITES_META.descricao, { error: `Use até ${LIMITES_META.descricao} letras.` }));
const camposMeta = {
  titulo: tituloMeta,
  descricao: descricaoMeta,
  responsavelEmail: email,
  tipo: z.enum(IDS_TIPOS_META, { error: 'Escolha o tipo da meta.' }),
  alvo: alvoMeta,
  nicho: opcional(LIMITES_META.nicho),
  regiao: opcional(LIMITES_META.regiao),
  inicio: dataIso,
  prazo: dataIso,
};
export const esquemaMetaNova = z.strictObject({ ...camposMeta, descricao: descricaoMeta.optional(), inicio: dataIso.optional() });
export const esquemaMetaEditar = z
  .strictObject({ ...Object.fromEntries(Object.entries(camposMeta).map(([k, v]) => [k, v.optional()])), cancelada: z.boolean({ error: 'Valor inválido.' }).optional() })
  .refine((o) => Object.keys(o).length > 0, { error: 'Nada para alterar.' });
export const esquemaProgressoMeta = z
  .strictObject({
    valor: z.number({ error: 'Valor inválido.' }).int({ error: 'Use um número inteiro.' }).min(0, { error: 'Não pode ser negativo.' }).max(LIMITES_META.alvoMax, { error: 'Número alto demais.' }).optional(),
    incremento: z.number({ error: 'Valor inválido.' }).int({ error: 'Use um número inteiro.' }).min(-1000).max(1000).optional(),
  })
  .refine((o) => (o.valor === undefined) !== (o.incremento === undefined), { error: 'Informe o valor ou o incremento.' });


// ───────── atividade da equipe no painel ─────────
const SECOES_RASTREADAS = [...IDS_SECOES, 'overview', 'apresentacao', 'equipe', 'metas', 'kpi', 'sdria', 'atividade'];
// "entrada" e "saída" não vêm do navegador: o servidor as registra no login e no logout.
export const esquemaAtividade = z.strictObject({
  eventos: z
    .array(
      z.strictObject({
        t: z.enum(['navegacao', 'clique', 'ativo'], { error: 'Evento inválido.' }),
        em: z.string().max(40).optional(),
        secao: z.enum(SECOES_RASTREADAS, { error: 'Área inválida.' }).nullable().optional(),
        alvo: z.string().max(300).transform((t) => limparAlvo(limpar(t))).optional(), // só o NOME do controle clicado, sem números longos
      }),
      { error: 'Eventos inválidos.' },
    )
    .min(1, { error: 'Sem eventos.' })
    .max(LIMITES_ATIVIDADE.eventosPorEnvio, { error: 'Eventos demais de uma vez.' }),
});

const dataConsulta = z.string({ error: 'Informe a data.' }).refine(dataValida, { error: 'Data inválida.' });
export const esquemaPeriodoAtividade = z
  .strictObject({ de: dataConsulta, ate: dataConsulta })
  .refine((p) => p.ate >= p.de, { error: 'A data final não pode ser antes da inicial.', path: ['ate'] })
  .refine((p) => somarDias(p.de, LIMITES_ATIVIDADE.diasPorConsulta - 1) >= p.ate, { error: `Escolha no máximo ${LIMITES_ATIVIDADE.diasPorConsulta} dias.`, path: ['ate'] });
export const esquemaDiaAtividade = z.strictObject({ email, dia: dataConsulta });

// ───────── SDR IA (só dono e acesso total) ─────────
export const esquemaSdrIaMensagem = z.strictObject({
  conversaId: z.uuid({ error: 'Conversa inválida.' }).nullable().optional(),
  texto: z.string({ error: 'Escreva a mensagem.' }).transform((s) => limpar(s, true)).pipe(z.string().min(1, { error: 'Escreva a mensagem.' }).max(LIMITES_SDRIA.mensagem, { error: `Mensagem longa demais (até ${LIMITES_SDRIA.mensagem} letras).` })),
});
const tipoConhecimento = z.enum(IDS_TIPOS_CONHECIMENTO, { error: 'Tipo inválido.' });
const tituloConhecimento = texto(3, LIMITES_SDRIA.titulo, { vazio: 'Dê um título.', curto: 'O título precisa ter ao menos 3 letras.', longo: `Título longo demais (até ${LIMITES_SDRIA.titulo} letras).` });
const textoConhecimento = z.string({ error: 'Escreva o conteúdo.' }).transform((s) => limpar(s, true)).pipe(z.string().min(10, { error: 'Escreva ao menos 10 letras.' }).max(LIMITES_SDRIA.texto, { error: `Texto longo demais (até ${LIMITES_SDRIA.texto} letras).` }));
export const esquemaConhecimentoNovo = z.strictObject({ tipo: tipoConhecimento.default('nota'), titulo: tituloConhecimento, texto: textoConhecimento });
export const esquemaConhecimentoEditar = z
  .strictObject({ tipo: tipoConhecimento.optional(), titulo: tituloConhecimento.optional(), texto: textoConhecimento.optional(), ativo: z.boolean({ error: 'Valor inválido.' }).optional() })
  .refine((o) => Object.keys(o).length > 0, { error: 'Nada para alterar.' });

// ───────── Desempenho por pessoa/nicho (só leitura; só dono e acesso total) ─────────
export const esquemaDesempenho = z.strictObject({ periodo: z.enum(IDS_PERIODOS_DESEMPENHO, { error: 'Período inválido.' }).default('7d') });

// ───────── KPI do SDR (só leitura; só dono e acesso total) ─────────
export const esquemaKpi = z
  .strictObject({
    periodo: z.enum(IDS_PERIODOS_KPI, { error: 'Período inválido.' }).default('30d'),
    de: dataConsulta.optional(),
    ate: dataConsulta.optional(),
    sdr: email.optional(),
    nicho: z.string({ error: 'Nicho inválido.' }).transform((s) => limpar(s).slice(0, LIMITES_KPI.nicho)).pipe(z.string().min(1, { error: 'Nicho inválido.' })).optional(),
  })
  .refine((p) => p.periodo === 'custom' || (!p.de && !p.ate), { error: 'As datas só valem em "Escolher datas".', path: ['periodo'] })
  .refine((p) => p.periodo !== 'custom' || (p.de && p.ate), { error: 'Escolha a data inicial e a final.', path: ['ate'] })
  .refine((p) => !p.de || !p.ate || p.ate >= p.de, { error: 'A data final não pode ser antes da inicial.', path: ['ate'] })
  .refine((p) => !p.de || !p.ate || somarDias(p.de, LIMITES_KPI.diasPorConsulta - 1) >= p.ate, { error: `Escolha no máximo ${LIMITES_KPI.diasPorConsulta} dias.`, path: ['ate'] });

// ───────── ligações pelo painel (Twilio): o número vem da conversa no servidor, nunca do navegador ─────────
export const esquemaLigar = z.strictObject({ conversa: esquemaChatId });
export const esquemaLigarLead = z.strictObject({ lead: esquemaId });
export const esquemaResultadoLigacao = z.strictObject({
  resultado: z.enum(IDS_RESULTADOS, { error: 'Escolha como foi a ligação.' }),
  nota: z.string({ error: 'Texto inválido.' }).transform((s) => limpar(s, true)).pipe(z.string().max(LIMITES_LIGACAO.nota, { error: `Use até ${LIMITES_LIGACAO.nota} letras.` })).optional(),
});
export const esquemaFiltroLigacoes = z.strictObject({ conversa: esquemaChatId });

// ───────── resultado da reunião: vendeu · não vendeu · venda agendada ─────────
const anotacaoResultado = opcional(LIMITES_RESULTADO.motivo);
const servicoVendido = z.string({ error: 'Informe o serviço vendido.' }).transform((s) => limpar(s)).pipe(z.string().min(1, { error: 'Informe o serviço vendido.' }).max(LIMITES_RESULTADO.servico, { error: `Use até ${LIMITES_RESULTADO.servico} letras.` }));
export const esquemaResultadoReuniao = z.discriminatedUnion(
  'resultado',
  [
    z.strictObject({
      resultado: z.literal('vendeu'),
      servico: servicoVendido,
      valorCentavos: centavos,
      forma: z.enum(IDS_FORMAS, { error: 'Escolha a forma de pagamento.' }),
      parcelas: z.number({ error: 'Parcelas inválidas.' }).int({ error: 'Parcelas inválidas.' }).min(1, { error: 'Informe ao menos 1 parcela.' }).max(LIMITES_RESULTADO.parcelasMax, { error: `No máximo ${LIMITES_RESULTADO.parcelasMax} parcelas.` }).default(1),
      motivo: anotacaoResultado,
    }),
    z.strictObject({
      resultado: z.literal('nao-vendeu'),
      motivo: anotacaoResultado,
      motivoCliente: z.enum(IDS_MOTIVOS_CLIENTE, { error: 'Motivo inválido.' }).nullable().optional(),
      followup: z.boolean({ error: 'Valor inválido.' }).default(true),
    }),
    z.strictObject({
      resultado: z.literal('venda-agendada'),
      fechamentoEm: dataIso,
      servico: opcional(LIMITES_RESULTADO.servico),
      valorCentavos: centavos.nullable().optional(),
      motivo: anotacaoResultado,
    }),
  ],
  { error: `Escolha o resultado: ${IDS_RESULTADOS_REUNIAO.join(', ')}.` },
);
