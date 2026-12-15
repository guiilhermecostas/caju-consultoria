import { Router } from 'express';
import { ehAnfitriao } from '../../shared/acesso.js';
import { LIMITES_APRESENTACAO } from '../../shared/apresentacao.js';
import { ErroHttp } from '../lib/erros.js';
import { lerCookie } from '../lib/seguranca.js';
import { MIN, NOME_COOKIE, cabecalhosDeArquivo, limitar } from './middleware.js';

export function rotasReuniao({ reuniao, admin, apresentacoes, limites }) {
  const r = Router();

  // Estado da sala para a página /reuniao/<sala>: antes, aberta, encerrada... e se quem pergunta é o anfitrião (admin logado).
  r.get('/:sala', limitar(MIN, limites.consulta), async (req, res) => {
    const s = await reuniao.situacao(req.params.sala);
    if (s.estado === 'nao-encontrada') throw new ErroHttp(404, 'SALA_NAO_ENCONTRADA', 'Esta sala não existe.');
    const sessao = await admin.sessao(lerCookie(req.get('cookie'), NOME_COOKIE));
    res.json({ ...s, anfitriao: ehAnfitriao(sessao) });
  });

  // A página que o anfitrião está mostrando AGORA, como PDF de uma página só (nunca o arquivo inteiro). Quem sabe o token da sala
  // já pode entrar nela; pedir qualquer página que não seja a atual dá 409. A sala precisa estar aberta.
  r.get('/:sala/apresentacao/pagina/:n', limitar(MIN, limites.apresentacaoPagina), async (req, res) => {
    const s = await reuniao.situacao(req.params.sala);
    if (s.estado !== 'aberta') throw new ErroHttp(404, 'SEM_APRESENTACAO', 'Não há apresentação em andamento.');
    const n = /^[1-9][0-9]{0,3}$/.test(req.params.n) ? Number(req.params.n) : 0;
    if (n < 1 || n > LIMITES_APRESENTACAO.paginaMax) throw new ErroHttp(404, 'PAGINA_NAO_EXISTE', 'Essa página não existe.');
    const pdf = await apresentacoes.paginaAtual(req.params.sala, n);
    cabecalhosDeArquivo(res, 'application/pdf', 'pagina.pdf', pdf.length, 'inline').end(pdf);
  });

  return r;
}
