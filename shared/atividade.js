// Contador de tempo e atividade da equipe no painel. Fonte única para o navegador (que envia) e o servidor (que valida e soma).
//
// O que é registrado (e SÓ isto): entrada e saída do painel, troca de área, clique em botões/links (pelo NOME do controle, ex.
// "Salvar dados") e "tempo ativo" (um sinal a cada 30 s em que a pessoa está com a aba aberta e mexeu na tela no último minuto).
// NUNCA é registrado o que a pessoa digita, o conteúdo de mensagens, notas, nomes de clientes nem senhas.

export const TIPOS_ATIVIDADE = Object.freeze(['entrada', 'saida', 'navegacao', 'clique', 'ativo']);

/** Cada sinal de "ativo" vale 30 s. Vários sinais no mesmo intervalo de 30 s (duas abas abertas) contam uma vez só. */
export const PASSO_ATIVO_S = 30;
/** Sem mexer na tela por mais que isto = ocioso (não conta como tempo ativo). */
export const OCIOSO_APOS_S = 60;

export const LIMITES_ATIVIDADE = Object.freeze({
  eventosPorEnvio: 60,
  alvo: 60,
  eventosPorDiaPorPessoa: 6000,
  diasGuardados: 180,
  diasPorConsulta: 62,
});

export const AVISO_MONITORAMENTO = 'A Caju registra o seu uso deste painel (horário de entrada, áreas visitadas, cliques e tempo ativo) e o resultado do seu trabalho de prospecção (buscas, ligações, abordagens, reuniões e vendas) para medir tempo, produtividade e desempenho da equipe. O que você digita não é gravado.';

export const ROTULO_TIPO = Object.freeze({ entrada: 'Entrou no painel', saida: 'Saiu do painel', navegacao: 'Abriu a área', clique: 'Clicou em', ativo: 'Ativo' });

/** 5430 → "1 h 30 min"; 90 → "1 min"; 0 → "0 min". */
export function formatarDuracao(segundos) {
  const s = Math.max(0, Math.round(Number(segundos) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h) return `${h} h ${String(m).padStart(2, '0')} min`;
  return `${m} min`;
}

/** Nome do controle clicado, sem dados pessoais: espaços normalizados, e-mails e números longos (telefone, CNPJ) viram "…", até 60 letras. */
export function limparAlvo(texto) {
  return String(texto ?? '')
    .replace(/[^\s@]+@[^\s@]+/g, '…') // e-mail
    .replace(/\d{4,}/g, '…')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, LIMITES_ATIVIDADE.alvo);
}
