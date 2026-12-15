import { Router } from 'express';
import { esquemaApresentacaoNova, esquemaApresentacaoTitulo, esquemaId, validar } from '../lib/validacao.js';
import { HORA, MIN, cabecalhosDeArquivo, exigir, exigirUma, limitarPorPessoa } from './middleware.js';

// Biblioteca de apresentações (PDFs). Já dentro do roteador do admin (exige sessão). Quem tem Meet ou Reuniões é anfitrião e pode LER
// a lista e o PDF (para apresentar na sala); subir, renomear e apagar é só de quem tem a área Apresentação (= acesso ao Meet).
// O envio do PDF (POST /) é lido antes, em app.js, com limite maior e só para quem já tem sessão e a permissão.
export function rotasApresentacoes({ apresentacoes, limites }) {
  const r = Router();
  const id = (req) => validar(esquemaId, req.params.id);
  const leitura = exigirUma('apresentacao', 'reunioes');
  const escrita = exigir('apresentacao');

  r.get('/', leitura, limitarPorPessoa(MIN, limites.apresentacoes), async (req, res) => res.json(await apresentacoes.listar(req.admin)));
  r.get('/:id/pdf', leitura, limitarPorPessoa(MIN, limites.apresentacoes), async (req, res) => {
    const a = await apresentacoes.baixar(id(req));
    cabecalhosDeArquivo(res, 'application/pdf', a.nome, a.pdf.length, 'attachment').end(a.pdf);
  });
  r.post('/', escrita, limitarPorPessoa(HORA, limites.apresentacoesEnvio, 'Muitos PDFs enviados seguidos. Aguarde um pouco.'), async (req, res) => res.status(201).json(await apresentacoes.criar(req.admin, validar(esquemaApresentacaoNova, req.body))));
  r.patch('/:id', escrita, limitarPorPessoa(MIN, limites.apresentacoes), async (req, res) => res.json(await apresentacoes.renomear(req.admin, id(req), validar(esquemaApresentacaoTitulo, req.body))));
  r.delete('/:id', escrita, limitarPorPessoa(MIN, limites.apresentacoes), async (req, res) => res.json(await apresentacoes.remover(req.admin, id(req))));

  return r;
}
