// Login do admin sem senha: código de 6 dígitos por e-mail (Resend) + sessão em cookie HttpOnly.
// Entram o e-mail do dono (ADMIN_EMAIL) e os membros convidados e ativos. Nada de senha para vazar, esquecer ou reutilizar.
import { ErroHttp } from '../lib/erros.js';
import { hmac, novoCodigo, novoToken, sha256 } from '../lib/seguranca.js';
import { criarResolvedorUsuarios } from '../lib/usuarios.js';
import { emailCancelamento, emailCodigoAdmin } from '../mailer/modelos.js';

export function criarServicoAdmin({ repo, mailer, config, relogio = () => new Date(), log = console }) {
  const resolverUsuario = criarResolvedorUsuarios({ repo, config });
  const hashDoCodigo = (email, codigo) => hmac(config.segredoSessao, `${email}:${codigo}`);

  /**
   * Resposta é sempre igual para qualquer e-mail (não revela quem é da equipe) e não espera o envio,
   * para o tempo de resposta também não revelar. `pronto` existe para os testes aguardarem o envio.
   */
  function pedirCodigo(email) {
    const pronto = (async () => {
      if (!(await resolverUsuario(email))) return;
      const codigo = novoCodigo();
      const criado = await repo.novoCodigo({
        email,
        hash: hashDoCodigo(email, codigo),
        expiraEm: new Date(+relogio() + config.codigoMinutos * 60_000),
        maxPorHora: config.codigosPorHora,
      });
      if (!criado) return log.warn('[admin] limite de códigos por hora atingido');
      await mailer.enviar({ para: email, ...emailCodigoAdmin(codigo, config.codigoMinutos) });
    })().catch((erro) => log.error('[admin] falha ao enviar o código:', erro.message));
    return { pronto };
  }

  /** Devolve o token da sessão (vai para o cookie) ou null se e-mail/código não conferem. */
  async function entrar(email, codigo) {
    const usuario = await resolverUsuario(email);
    if (!usuario) return null;
    if (!(await repo.tentarCodigo({ email, hash: hashDoCodigo(email, codigo) }))) return null;
    const token = novoToken();
    await repo.criarSessao({ tokenHash: sha256(token), email, expiraEm: new Date(+relogio() + config.sessaoHoras * 3_600_000) });
    repo.registrarAcesso(email, relogio()).catch((e) => log.error('[admin] registrar acesso falhou:', e.message));
    repo.limparExpirados(relogio()).catch((e) => log.error('[admin] limpeza falhou:', e.message));
    return token;
  }

  /** Quem está logado (com o que pode abrir) ou null. A permissão é lida de novo a cada chamada. */
  async function sessao(token) {
    if (!token) return null;
    const s = await repo.obterSessao(sha256(token), relogio());
    return s ? resolverUsuario(s.email) : null;
  }

  const sair = (token) => (token ? repo.removerSessao(sha256(token)) : Promise.resolve());

  /** Reuniões do painel + o que já foi (ou não) lembrado ao cliente: [{ tipo, canal, estado }]. */
  async function listar(filtro) {
    const lista = await repo.listarAgendamentos({ filtro, agora: relogio() });
    const avisos = filtro === 'cancelados' ? [] : await repo.listarLembretes(lista.map((a) => a.id));
    return lista.map((a) => ({ ...a, lembretes: avisos.filter((l) => l.agendamento_id === a.id).map(({ tipo, canal, estado }) => ({ tipo, canal, estado })) }));
  }

  async function cancelar(id) {
    const ag = await repo.cancelarAgendamento(id, relogio());
    if (!ag) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Agendamento não encontrado ou já cancelado.');
    let emailEnviado = true;
    try {
      await mailer.enviar({ para: ag.email, ...emailCancelamento(ag), chaveIdempotencia: `cancelamento-${ag.id}` });
    } catch (erro) {
      emailEnviado = false;
      log.error('[admin] falha no e-mail de cancelamento:', erro.message);
    }
    return { agendamento: ag, emailEnviado };
  }

  /** Corrige o nome com que a pessoa aparece na sala (e na abertura da reunião). Só vale para conversa confirmada. */
  async function renomear(id, nome) {
    const ag = await repo.renomearAgendamento(id, nome);
    if (!ag) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Agendamento não encontrado ou cancelado.');
    return { agendamento: ag };
  }

  return { pedirCodigo, entrar, sessao, sair, listar, cancelar, renomear, resolverUsuario };
}
