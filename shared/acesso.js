// Quem pode abrir o quê no painel. Fonte única: o servidor decide (e recusa com 403); o navegador só usa isto para
// esconder o que a pessoa não pode usar. Nunca confie no navegador para segurança.

/** Áreas do painel que podem ser liberadas uma a uma. A gestão da equipe não está aqui: é só de quem tem acesso total. */
export const SECOES = Object.freeze([
  { id: 'reunioes', rotulo: 'Reuniões', ajuda: 'Ver a agenda e cancelar reuniões' },
  { id: 'meet', rotulo: 'Meet', ajuda: 'Criar e entrar em salas de vídeo como anfitrião' },
  { id: 'sdr', rotulo: 'Novos clientes', ajuda: 'Buscar empresas e abordar pelo WhatsApp' },
  { id: 'crm', rotulo: 'CRM', ajuda: 'Quadro de leads por etapa' },
  { id: 'suporte', rotulo: 'Suporte', ajuda: 'Atender clientes no WhatsApp conectado' },
]);
export const IDS_SECOES = Object.freeze(SECOES.map((s) => s.id));

/** Papel: o dono é o e-mail do ADMIN_EMAIL (não fica no banco). "admin" = acesso total; "membro" = só as áreas marcadas. */
export const PAPEIS = Object.freeze([
  { id: 'admin', rotulo: 'Acesso total', ajuda: 'Vê tudo e gerencia a equipe' },
  { id: 'membro', rotulo: 'Acesso filtrado', ajuda: 'Só as áreas marcadas' },
]);

/** Função na equipe: define em que lista a pessoa aparece nas etiquetas do CRM. Não dá permissão nenhuma. */
export const FUNCOES = Object.freeze([
  { id: 'sdr', rotulo: 'SDR' },
  { id: 'closer', rotulo: 'Closer' },
  { id: 'atendente', rotulo: 'Atendimento' },
  { id: 'gestao', rotulo: 'Gestão' },
]);
export const IDS_FUNCOES = Object.freeze(FUNCOES.map((f) => f.id));

export const rotuloFuncao = (id) => FUNCOES.find((f) => f.id === id)?.rotulo ?? id;

/** Só ids de áreas que existem, sem repetir e na ordem do painel. */
export function permissoesValidas(lista) {
  const pedidas = new Set(Array.isArray(lista) ? lista : []);
  return IDS_SECOES.filter((id) => pedidas.has(id));
}

/** Monta o "usuário" que o painel e o servidor usam. Dono e admin enxergam todas as áreas. */
export function montarUsuario({ email, nome, papel, funcao = 'gestao', permissoes = [] }) {
  const total = papel === 'dono' || papel === 'admin';
  return Object.freeze({
    email,
    nome,
    papel, // 'dono' | 'admin' | 'membro'
    funcao,
    permissoes: Object.freeze(total ? [...IDS_SECOES] : permissoesValidas(permissoes)),
  });
}

/** Áreas que não têm permissão própria: valem para quem tem a de outra (a Apresentação é uma sub-aba do Meet). */
export const AREAS_QUE_SEGUEM = Object.freeze({ apresentacao: 'meet' });
export const podeAcessar = (u, secao) => !!u && u.permissoes.includes(AREAS_QUE_SEGUEM[secao] ?? secao);
export const podeGerirEquipe = (u) => !!u && (u.papel === 'dono' || u.papel === 'admin');
/** Entra nas salas como anfitrião (remove pessoas, encerra, "Vendeu") quem pode ver reuniões ou o Meet. */
export const ehAnfitriao = (u) => podeAcessar(u, 'reunioes') || podeAcessar(u, 'meet');

/** Quem aparece na lista de SDR / Closer do CRM: quem tem essa função + quem tem acesso total. */
export function candidatosDaFuncao(pessoas, funcao) {
  return pessoas.filter((p) => p.ativo !== false && (p.funcao === funcao || p.papel === 'dono' || p.papel === 'admin'));
}
