// Descobre QUEM é uma pessoa do painel a partir do e-mail: o dono (ADMIN_EMAIL, definido só no servidor) ou um
// membro convidado e ativo. É chamado a cada requisição: remover ou desativar alguém vale na hora, sem esperar a sessão vencer.
import { montarUsuario } from '../../shared/acesso.js';
import { iguais } from './seguranca.js';

export const NOME_DONO = 'Administrador';

export function criarResolvedorUsuarios({ repo, config }) {
  const dono = () => montarUsuario({ email: config.adminEmail, nome: NOME_DONO, papel: 'dono', funcao: 'gestao' });

  return async function resolverUsuario(email) {
    if (typeof email !== 'string' || !email) return null;
    if (iguais(email, config.adminEmail)) return dono();
    const m = await repo.obterMembroPorEmail(email.toLowerCase());
    if (!m || !m.ativo) return null;
    return montarUsuario({ email: m.email, nome: m.nome, papel: m.papel, funcao: m.funcao, permissoes: m.permissoes });
  };
}
