// Equipe do painel: convidar por e-mail, escolher acesso total ou áreas específicas, desativar e remover.
// Regras de quem pode o quê (decididas AQUI, no servidor):
//  · o dono (ADMIN_EMAIL) não fica no banco e ninguém o altera;
//  · acesso total (admin) gerencia a equipe, mas só o dono cria/edita/remove outros acessos totais;
//  · ninguém altera o próprio acesso (evita se promover ou se trancar para fora por engano).
import { IDS_SECOES, SECOES, montarUsuario, permissoesValidas, podeGerirEquipe } from '../../shared/acesso.js';
import { ErroHttp } from '../lib/erros.js';
import { NOME_DONO } from '../lib/usuarios.js';
import { emailConviteEquipe } from '../mailer/modelos.js';

export const MAX_MEMBROS = 25;

export function criarServicoEquipe({ repo, mailer, config, relogio = () => new Date(), log = console }) {
  const urlPainel = `${config.siteUrl}/admin`;

  const exigirGestor = (ator) => {
    if (!podeGerirEquipe(ator)) throw new ErroHttp(403, 'SEM_PERMISSAO', 'Só quem tem acesso total gerencia a equipe.');
  };

  const vista = (m) => {
    const u = montarUsuario({ email: m.email, nome: m.nome, papel: m.papel, funcao: m.funcao, permissoes: m.permissoes });
    return { id: m.id, email: m.email, nome: m.nome, papel: m.papel, funcao: m.funcao, permissoes: [...u.permissoes], ativo: m.ativo, convidadoPor: m.convidado_por, criadoEm: m.criado_em, ultimoAcesso: m.ultimo_acesso };
  };

  const dono = () => ({ id: 'dono', email: config.adminEmail, nome: NOME_DONO, papel: 'dono', funcao: 'gestao', permissoes: [...IDS_SECOES], ativo: true, convidadoPor: null, criadoEm: null, ultimoAcesso: null, fixo: true });

  async function enviarConvite(m, ator) {
    const secoes = m.papel === 'admin' ? [] : SECOES.filter((s) => m.permissoes.includes(s.id)).map((s) => s.rotulo);
    try {
      await mailer.enviar({ para: m.email, ...emailConviteEquipe({ nome: m.nome, convidadoPor: ator.nome, papel: m.papel, secoes, url: urlPainel }) });
      return true;
    } catch (erro) {
      log.error('[equipe] falha ao enviar o convite:', erro.message);
      return false;
    }
  }

  /** Quem está na equipe (dono primeiro). Só para quem gerencia. */
  async function listar(ator) {
    exigirGestor(ator);
    return [dono(), ...(await repo.listarMembros()).map(vista)];
  }

  /** Lista enxuta (sem e-mail de convite, sem datas) para as etiquetas de SDR/Closer do CRM. */
  async function pessoas() {
    const membros = await repo.listarMembros();
    return [dono(), ...membros.map(vista)].filter((p) => p.ativo).map((p) => ({ email: p.email, nome: p.nome, papel: p.papel, funcao: p.funcao }));
  }

  function checarPapel(ator, papel) {
    if (papel === 'admin' && ator.papel !== 'dono') throw new ErroHttp(403, 'SEM_PERMISSAO', 'Só o administrador principal dá acesso total a outra pessoa.');
  }

  async function convidar(ator, dados) {
    exigirGestor(ator);
    checarPapel(ator, dados.papel);
    if (dados.papel === 'membro' && dados.permissoes.length === 0) throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { permissoes: 'Marque ao menos uma área.' });
    if (dados.email === config.adminEmail) throw new ErroHttp(409, 'JA_E_DONO', 'Este e-mail já é o do administrador principal.');
    if ((await repo.contarMembros()) >= MAX_MEMBROS) throw new ErroHttp(422, 'LIMITE_EQUIPE', `A equipe chegou ao limite de ${MAX_MEMBROS} pessoas.`);
    const criado = await repo.criarMembro({
      email: dados.email,
      nome: dados.nome,
      papel: dados.papel,
      funcao: dados.funcao,
      permissoes: dados.papel === 'admin' ? [...IDS_SECOES] : permissoesValidas(dados.permissoes),
      convidadoPor: ator.email,
    });
    if (!criado) throw new ErroHttp(409, 'JA_NA_EQUIPE', 'Esta pessoa já está na equipe.');
    return { membro: vista(criado), emailEnviado: await enviarConvite(criado, ator) };
  }

  async function alvo(ator, id) {
    const m = await repo.obterMembro(id);
    if (!m) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Pessoa não encontrada.');
    if (m.email === ator.email) throw new ErroHttp(403, 'SEM_PERMISSAO', 'Você não pode alterar o próprio acesso.');
    if (m.papel === 'admin' && ator.papel !== 'dono') throw new ErroHttp(403, 'SEM_PERMISSAO', 'Só o administrador principal altera quem tem acesso total.');
    return m;
  }

  async function atualizar(ator, id, campos) {
    exigirGestor(ator);
    const atual = await alvo(ator, id);
    if (campos.papel) checarPapel(ator, campos.papel);
    const novo = { ...campos };
    const papelFinal = novo.papel ?? atual.papel;
    if (novo.permissoes) novo.permissoes = permissoesValidas(novo.permissoes);
    if (papelFinal === 'admin') novo.permissoes = [...IDS_SECOES];
    else if ((novo.permissoes ?? atual.permissoes).length === 0) throw new ErroHttp(422, 'DADOS_INVALIDOS', 'Confira os campos destacados.', { permissoes: 'Marque ao menos uma área.' });
    const m = await repo.atualizarMembro(id, novo);
    if (!m) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Pessoa não encontrada.');
    if (novo.ativo === false) await repo.removerSessoesDoEmail(m.email); // sai de todos os aparelhos na hora
    return { membro: vista(m) };
  }

  async function remover(ator, id) {
    exigirGestor(ator);
    const m = await alvo(ator, id);
    await repo.removerMembro(m.id);
    await repo.removerSessoesDoEmail(m.email);
    return { ok: true };
  }

  async function reenviarConvite(ator, id) {
    exigirGestor(ator);
    const m = await alvo(ator, id);
    if (!m.ativo) throw new ErroHttp(409, 'INATIVO', 'Reative a pessoa antes de reenviar o convite.');
    return { emailEnviado: await enviarConvite(m, ator) };
  }

  return { listar, pessoas, convidar, atualizar, remover, reenviarConvite, relogio };
}
