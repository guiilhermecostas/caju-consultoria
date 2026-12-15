// Apresentação na reunião. Dois assuntos num lugar só, porque um depende do outro:
//  1) a biblioteca de PDFs da equipe (subir, listar, renomear, apagar, baixar);
//  2) o "palco" de cada sala: qual PDF o anfitrião está mostrando e em que página (só na memória do processo: some quando a sala esvazia).
// O cliente NUNCA recebe o PDF inteiro: `paginaAtual` devolve um PDF de uma página só, e só a página que está no palco agora.
import { createHash } from 'node:crypto';
import { podeGerirEquipe } from '../../shared/acesso.js';
import { LIMITES_APRESENTACAO, paginaValida, tituloDoArquivo } from '../../shared/apresentacao.js';
import { abrirPdf, extrairPagina } from '../lib/apresentacao-pdf.js';
import { nomeSeguro } from '../lib/anexos.js';
import { lerPdf } from '../lib/contrato-pdf.js';
import { ErroHttp } from '../lib/erros.js';
import { limpar } from '../lib/validacao.js';

const recusar = (mensagem) => new ErroHttp(422, 'ARQUIVO_INVALIDO', mensagem, { conteudo: mensagem });
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const PAGINAS_EM_CACHE = 60; // páginas prontas guardadas (cada uma é pequena)

export function criarServicoApresentacoes({ repo, log = console }) {
  const palco = new Map(); // sala → { id, titulo, total, pagina, versao }
  const paginas = new Map(); // `${id}:${n}` → Buffer (a mais antiga sai primeiro)
  const fontes = new Map(); // id → Promise<PDFDocument> aberto (ler o PDF é a parte cara; só dos que estão no palco)
  const extraindo = new Map(); // `${id}:${n}` → Promise (vários convidados pedindo a mesma página fazem um trabalho só)

  const noPalco = (id) => [...palco.values()].some((e) => e.id === id);
  const podeMexer = (ator, a) => a.criado_por === ator.email || podeGerirEquipe(ator);

  const itemApi = (a, ator) => ({
    id: a.id,
    titulo: a.titulo,
    arquivo: a.nome_arquivo,
    paginas: a.paginas,
    tamanho: a.tamanho,
    criadoPorNome: a.criado_por_nome || a.criado_por,
    criadoEm: a.criado_em,
    minha: a.criado_por === ator.email,
    podeMexer: podeMexer(ator, a),
    emUso: noPalco(a.id),
  });

  async function obterOuErro(id) {
    const a = await repo.obterApresentacao(id);
    if (!a) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Esta apresentação não existe mais.');
    return a;
  }

  /* ── biblioteca ───────────────────────────────────────────────────────────────────────────────────────── */
  async function listar(ator) {
    const lista = await repo.listarApresentacoes();
    return { apresentacoes: lista.map((a) => itemApi(a, ator)), limites: { pdfBytes: LIMITES_APRESENTACAO.pdfBytes, quantidade: LIMITES_APRESENTACAO.quantidade, totalBytes: LIMITES_APRESENTACAO.totalBytes }, usadoBytes: lista.reduce((s, a) => s + a.tamanho, 0) };
  }

  async function criar(ator, { nome: nomeBruto, conteudo }) {
    const nome = nomeSeguro(nomeBruto);
    if (!nome || !/\.pdf$/i.test(nome)) throw recusar('A apresentação precisa ser um arquivo PDF.');
    if (conteudo.length > Math.ceil((LIMITES_APRESENTACAO.pdfBytes * 4) / 3) + 4) throw recusar(`O PDF passou do limite de ${Math.round(LIMITES_APRESENTACAO.pdfBytes / 1024 / 1024)} MB.`);
    const pdf = Buffer.from(conteudo, 'base64');
    if (!pdf.length) throw recusar('Arquivo vazio.');
    const guardadas = await repo.listarApresentacoes();
    if (guardadas.length >= LIMITES_APRESENTACAO.quantidade) throw new ErroHttp(422, 'LIMITE_APRESENTACOES', `A biblioteca aceita até ${LIMITES_APRESENTACAO.quantidade} PDFs. Apague algum para subir outro.`);
    if (guardadas.reduce((s, a) => s + a.tamanho, 0) + pdf.length > LIMITES_APRESENTACAO.totalBytes) throw new ErroHttp(422, 'LIMITE_ESPACO', `A biblioteca chegou ao limite de ${Math.round(LIMITES_APRESENTACAO.totalBytes / 1024 / 1024)} MB. Apague algum PDF para subir outro.`);
    const { paginas: total } = await lerPdf(pdf, LIMITES_APRESENTACAO);
    const titulo = limpar(tituloDoArquivo(nome)).slice(0, LIMITES_APRESENTACAO.titulo.max);
    const a = await repo.criarApresentacao({ titulo: titulo.length >= LIMITES_APRESENTACAO.titulo.min ? titulo : 'Apresentação', nomeArquivo: nome, pdf, sha256: sha256(pdf), paginas: total, criadoPor: ator.email, criadoPorNome: ator.nome ?? '' });
    return { apresentacao: itemApi(a, ator) };
  }

  async function renomear(ator, id, { titulo }) {
    const a = await obterOuErro(id);
    if (!podeMexer(ator, a)) throw new ErroHttp(403, 'SEM_PERMISSAO', 'Só quem enviou o PDF (ou quem tem acesso total) pode mudar o título.');
    const novo = await repo.renomearApresentacao(id, titulo);
    if (!novo) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Esta apresentação não existe mais.');
    return { apresentacao: itemApi(novo, ator) };
  }

  async function remover(ator, id) {
    const a = await obterOuErro(id);
    if (!podeMexer(ator, a)) throw new ErroHttp(403, 'SEM_PERMISSAO', 'Só quem enviou o PDF (ou quem tem acesso total) pode apagar.');
    if (noPalco(id)) throw new ErroHttp(409, 'EM_USO', 'Este PDF está sendo apresentado numa reunião agora. Encerre a apresentação antes de apagar.');
    await repo.removerApresentacao(id);
    return { ok: true };
  }

  /** O PDF inteiro, para a equipe (visualizar no painel e o anfitrião ver/passar as páginas na sala). */
  async function baixar(id) {
    const a = await repo.obterApresentacao(id, { completo: true });
    if (!a) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Esta apresentação não existe mais.');
    return { nome: a.nome_arquivo, pdf: a.pdf };
  }

  /* ── palco da sala ────────────────────────────────────────────────────────────────────────────────────── */
  /** O que cada pessoa pode saber do palco: o cliente só vê a página e o total; o título (nome interno do arquivo) fica com a equipe. */
  const visao = (e, anfitriao) => (e ? { pagina: e.pagina, total: e.total, versao: e.versao, ...(anfitriao ? { titulo: e.titulo } : {}) } : null);
  const estado = (sala) => palco.get(sala) ?? null;

  /** Libera da memória o que não está mais no palco de nenhuma sala. */
  function liberar() {
    const usados = new Set([...palco.values()].map((e) => e.id));
    for (const id of [...fontes.keys()]) if (!usados.has(id)) fontes.delete(id);
    for (const k of [...paginas.keys()]) if (!usados.has(k.slice(0, k.lastIndexOf(':')))) paginas.delete(k);
  }

  async function iniciar(sala, id, pagina = 1) {
    const a = await obterOuErro(id);
    const e = { id: a.id, titulo: a.titulo, total: a.paginas, pagina: paginaValida(pagina, a.paginas) ? pagina : 1, versao: (palco.get(sala)?.versao ?? 0) + 1 };
    palco.set(sala, e);
    liberar();
    aquecer(sala);
    return e;
  }

  /** Vai para a página `n`. Devolve o novo estado, ou null se não há apresentação ou a página não existe. */
  function ir(sala, n) {
    const e = palco.get(sala);
    if (!e || !paginaValida(n, e.total)) return null;
    if (n === e.pagina) return e;
    const novo = { ...e, pagina: n, versao: e.versao + 1 };
    palco.set(sala, novo);
    aquecer(sala);
    return novo;
  }

  function parar(sala) {
    const tinha = palco.delete(sala);
    if (tinha) liberar();
    return tinha;
  }

  /* ── a página que o cliente vê ────────────────────────────────────────────────────────────────────────── */
  async function obterPagina(id, n) {
    const chave = `${id}:${n}`;
    const pronta = paginas.get(chave);
    if (pronta) return pronta;
    if (extraindo.has(chave)) return extraindo.get(chave);
    const trabalho = (async () => {
      if (!fontes.has(id)) {
        fontes.set(
          id,
          repo
            .obterApresentacao(id, { completo: true })
            .then((a) => {
              if (!a) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Esta apresentação não existe mais.');
              return abrirPdf(a.pdf);
            })
            .catch((erro) => {
              fontes.delete(id);
              throw erro;
            }),
        );
      }
      const bytes = await extrairPagina(await fontes.get(id), n);
      if (noPalco(id)) {
        paginas.set(chave, bytes);
        while (paginas.size > PAGINAS_EM_CACHE) paginas.delete(paginas.keys().next().value);
      } else fontes.delete(id); // a apresentação saiu do palco enquanto isto rodava: não deixa nada para trás
      return bytes;
    })().finally(() => extraindo.delete(chave));
    extraindo.set(chave, trabalho);
    return trabalho;
  }

  /** Deixa a página atual e a próxima prontas antes de alguém pedir (a resposta ao cliente sai na hora). Nunca atrapalha a reunião. */
  function aquecer(sala) {
    const e = palco.get(sala);
    if (!e) return;
    for (const n of [e.pagina, e.pagina + 1]) if (n <= e.total) obterPagina(e.id, n).catch((erro) => log.warn?.('[apresentacao] não consegui preparar a página:', erro.message));
  }

  /**
   * A página que está no palco desta sala, em PDF de uma página só. Pedir qualquer outra página é recusado (409): quem manda é o
   * anfitrião, nunca o navegador do cliente. A sala (aberta, no prazo) é conferida por quem chama.
   */
  async function paginaAtual(sala, n) {
    const e = palco.get(sala);
    if (!e) throw new ErroHttp(404, 'SEM_APRESENTACAO', 'Não há apresentação em andamento.');
    if (n !== e.pagina) throw new ErroHttp(409, 'PAGINA_MUDOU', 'O anfitrião já passou para outra página.');
    return obterPagina(e.id, n);
  }

  return { listar, criar, renomear, remover, baixar, iniciar, ir, parar, estado, visao, paginaAtual, noPalco };
}
