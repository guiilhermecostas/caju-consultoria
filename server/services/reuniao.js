// Regras da sala de reunião: quando ela existe, quando está aberta e quem pode entrar como anfitrião.
// O token da sala (no link) é o segredo de acesso: 256 bits aleatórios, impossível de adivinhar.

import { novoToken } from '../lib/seguranca.js';
import { linkDaSala } from '../mailer/modelos.js';

export const SALA_REGEX = /^[A-Za-z0-9_-]{32,64}$/;
const MIN = 60_000;

export function criarServicoReuniao({ repo, config, relogio = () => new Date() }) {
  /**
   * Estados: nao-encontrada · cancelada · antes (ainda não abriu) · aberta · encerrada (passou da janela).
   * O único dado de quem agendou que sai daqui é o NOME (`convidado`), para a abertura da reunião chamar a pessoa pelo nome sem pedir
   * de novo. Quem chega aqui já tem o token secreto da sala (256 bits); e-mail, telefone e empresa nunca saem.
   */
  async function situacao(sala) {
    if (typeof sala !== 'string' || !SALA_REGEX.test(sala)) return { estado: 'nao-encontrada' };
    const ag = await repo.obterPorSala(sala);
    if (!ag) {
      // não é de um agendamento: pode ser uma sala criada na hora pelo painel
      const avulsa = await repo.obterSalaAvulsa(sala);
      if (!avulsa) return { estado: 'nao-encontrada' };
      const agoraA = relogio();
      return { estado: agoraA < new Date(avulsa.expira_em) ? 'aberta' : 'encerrada', avulsa: true, fechaEm: avulsa.expira_em, agora: agoraA.toISOString() };
    }
    if (ag.status === 'cancelado') return { estado: 'cancelada' };
    const abreEm = new Date(+new Date(ag.inicio) - config.reuniao.abreMin * MIN);
    const fechaEm = new Date(+new Date(ag.fim) + config.reuniao.fechaMin * MIN);
    const agora = relogio();
    const estado = agora < abreEm ? 'antes' : agora >= fechaEm ? 'encerrada' : 'aberta';
    const convidado = String(ag.nome ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
    return { estado, inicio: ag.inicio, fim: ag.fim, abreEm: abreEm.toISOString(), fechaEm: fechaEm.toISOString(), agora: agora.toISOString(), ...(convidado ? { convidado } : {}) };
  }

  /** Sala na hora (sem agendamento). Só o painel chama isto, já com sessão de admin validada. */
  async function criarSalaAvulsa() {
    const sala = novoToken();
    const expiraEm = new Date(+relogio() + config.reuniao.avulsaHoras * 60 * MIN);
    await repo.criarSala({ sala, expiraEm });
    await repo.limparExpirados(relogio()).catch(() => {});
    return { sala, link: linkDaSala(config, { sala }), expiraEm: expiraEm.toISOString() };
  }

  return { situacao, criarSalaAvulsa };
}
