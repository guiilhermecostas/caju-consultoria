// Contrato digital. A equipe anexa um PDF ao cliente do CRM (a assinatura da Caju entra na hora), envia o link por e-mail e o
// representante legal da empresa assina: nome, CPF, RG (frente e verso), verificação facial ao vivo e assinatura desenhada.
// Quem pode o quê é decidido aqui (o servidor), nunca pelo navegador:
//  · anexar, enviar, reenviar, cancelar e baixar: quem tem acesso ao CRM; apagar rascunho/cancelado: quem anexou (ou acesso total);
//  · cadastrar a assinatura da Caju, ver CPF inteiro/IP e abrir as fotos (RG, selfie): só dono e acesso total;
//  · o link do cliente é um segredo de 256 bits (só o hash fica no banco), vale 14 dias e permite UMA assinatura (troca atômica no banco).
// As fotos e a assinatura desenhada são cifradas (AES-256-GCM) antes de ir ao banco. Falha de e-mail nunca desfaz uma assinatura.
import { createHash, randomBytes } from 'node:crypto';
import { podeGerirEquipe } from '../../shared/acesso.js';
import { semEmailReal } from '../../shared/crm.js';
import { LIMITES_CONTRATO, TOKEN_CONTRATO, codigoDoContrato, formatarCpf, mascararCpf, mascararEmail, rotuloCargo, situacaoContrato } from '../../shared/contrato.js';
import { nomeSeguro } from '../lib/anexos.js';
import { montarPdf, lerPdf } from '../lib/contrato-pdf.js';
import { criarCofre } from '../lib/cofre.js';
import { ErroHttp } from '../lib/erros.js';
import { emailContrato, emailContratoAssinado, emailContratoAssinadoEquipe } from '../mailer/modelos.js';

const DIA_MS = 86_400_000;
const COLUNA_DA_PROVA = Object.freeze({ 'rg-frente': 'rg_frente', 'rg-verso': 'rg_verso', selfie: 'selfie', assinatura: 'assinatura' });
const MIME_DA_PROVA = Object.freeze({ 'rg-frente': 'image/jpeg', 'rg-verso': 'image/jpeg', selfie: 'image/jpeg', assinatura: 'image/png' });
const PNG_ASSINATURA = Object.freeze({ larguraMax: 2000, alturaMax: 1000, bytesMin: 1200 });

const sha256 = (dados) => createHash('sha256').update(dados).digest('hex');
const naoEncontrado = () => new ErroHttp(404, 'NAO_ENCONTRADO', 'Contrato não encontrado.');
const linkInvalido = () => new ErroHttp(404, 'LINK_INVALIDO', 'Este link não está ativo. Peça um novo link para a Caju.');
const exigirGestor = (ator, acao) => {
  if (!podeGerirEquipe(ator)) throw new ErroHttp(403, 'SEM_PERMISSAO', `Só quem tem acesso total pode ${acao}.`);
};
const recusar = (campo, mensagem) => new ErroHttp(422, 'DADOS_INVALIDOS', mensagem, { [campo]: mensagem });

/** PNG de verdade e de tamanho de assinatura (um PNG minúsculo que "explode" ao abrir é recusado antes de qualquer decodificação). */
function lerPng(base64, campo, rotulo) {
  const bytes = Buffer.from(base64, 'base64');
  const assinaturaPng = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length > LIMITES_CONTRATO.assinaturaBytes || bytes.length < PNG_ASSINATURA.bytesMin || !assinaturaPng.every((b, i) => bytes[i] === b) || bytes.toString('latin1', 12, 16) !== 'IHDR') throw recusar(campo, `${rotulo} inválida. Desenhe de novo.`);
  const largura = bytes.readUInt32BE(16);
  const altura = bytes.readUInt32BE(20);
  if (!largura || !altura || largura > PNG_ASSINATURA.larguraMax || altura > PNG_ASSINATURA.alturaMax) throw recusar(campo, `${rotulo} inválida. Desenhe de novo.`);
  return bytes;
}

/** Foto em JPEG (o navegador sempre converte antes de enviar). Confere tamanho e o começo/fim do arquivo. */
function lerJpeg(base64, campo, rotulo) {
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length < 3000 || bytes.length > LIMITES_CONTRATO.imagemBytes || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw recusar(campo, `${rotulo}: a foto não chegou direito. Tire de novo.`);
  return bytes;
}

const dataUrlPng = (b) => `data:image/png;base64,${b.toString('base64')}`;

export function criarServicoContratos({ repo, crm, mailer, config, relogio = () => new Date(), log = console }) {
  const cofre = criarCofre(config.contratos.segredo, 'caju-contrato-provas-v1');
  const rotuloCifra = (id, coluna) => `contrato|${id}|${coluna}`;

  const evento = async (contratoId, tipo, { por = null, ip = null, detalhes = {} } = {}) => {
    try {
      await repo.registrarEventoContrato({ contratoId, tipo, por, ip, detalhes, em: relogio() });
    } catch (erro) {
      log.error('[contrato] evento não registrado:', erro.message); // a trilha nunca derruba o que a pessoa fez
    }
  };
  const anotar = async (leadId, quem, texto) => {
    try {
      await crm.anotarPara(leadId, quem, texto);
    } catch (erro) {
      log.error('[contrato] histórico não anotado:', erro.message);
    }
  };

  /** O contrato como a API entrega ao painel. `gestor`: CPF inteiro e IP (os demais veem o CPF mascarado e sem IP). */
  function contratoApi(c, { gestor = false } = {}) {
    const agora = relogio();
    const situacao = situacaoContrato(c, agora);
    const aguardando = situacao === 'enviado' || situacao === 'expirado';
    return {
      id: c.id,
      leadId: c.lead_id,
      nome: c.nome,
      tamanho: c.tamanho,
      paginas: c.paginas,
      sha256: c.pdf_sha256,
      codigo: codigoDoContrato(c.id),
      status: situacao,
      cajuNome: c.caju_nome,
      cajuCargo: c.caju_cargo,
      cajuAssinouEm: c.caju_assinou_em,
      enviadoPara: c.enviado_para,
      enviadoEm: c.enviado_em,
      expiraEm: aguardando ? c.expira_em : null,
      envios: c.envios,
      abertoEm: c.aberto_em,
      assinadoEm: c.assinado_em,
      signatario: c.assinado_em ? { nome: c.signatario_nome, cpf: gestor ? formatarCpf(c.signatario_cpf) : mascararCpf(c.signatario_cpf), cargo: rotuloCargo(c.signatario_cargo), ip: gestor ? c.assinado_ip : null } : null,
      sha256Assinado: c.pdf_assinado_sha256,
      copias: c.copias,
      criadoPor: c.criado_por,
      criadoPorNome: c.criado_por_nome,
      criadoEm: c.criado_em,
    };
  }
  const eventoApi = (e, gestor) => ({ tipo: e.tipo, por: e.por, em: e.em, ip: gestor ? e.ip : null, para: e.detalhes?.para ?? null });

  async function contratoOuErro(id) {
    const c = await repo.obterContrato(id);
    if (!c) throw naoEncontrado();
    return c;
  }

  // ───────── assinatura da Caju (quem assina pela empresa) ─────────
  async function configuracao(ator) {
    const cfg = await repo.obterConfigContrato();
    if (!cfg) return { configurada: false };
    const base = { configurada: true, nome: cfg.nome, cargo: cfg.cargo };
    return podeGerirEquipe(ator) ? { ...base, assinatura: dataUrlPng(cfg.assinatura), atualizadoEm: cfg.atualizado_em } : base;
  }

  async function configurar(ator, { nome, cargo, assinatura }) {
    exigirGestor(ator, 'cadastrar a assinatura da Caju');
    const png = lerPng(assinatura, 'assinatura', 'A assinatura');
    await repo.salvarConfigContrato({ nome, cargo, assinatura: png, por: ator.email });
    return configuracao(ator);
  }

  // ───────── painel: anexar, listar, enviar ─────────
  async function listar(ator, leadId) {
    if (!(await repo.obterLead(leadId))) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Cliente não encontrado.');
    const gestor = podeGerirEquipe(ator);
    const lista = await repo.listarContratos(leadId);
    const contratos = await Promise.all(lista.map(async (c) => ({ ...contratoApi(c, { gestor }), eventos: (await repo.listarEventosContrato(c.id)).map((e) => eventoApi(e, gestor)) })));
    return { contratos, assinaturaDaCaju: await configuracao(ator) };
  }

  async function criar(ator, leadId, { nome: nomeBruto, conteudo }) {
    const lead = await repo.obterLead(leadId);
    if (!lead) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Cliente não encontrado.');
    const cfg = await repo.obterConfigContrato();
    if (!cfg) throw new ErroHttp(409, 'SEM_ASSINATURA_DA_CAJU', 'Antes de anexar um contrato, cadastre a assinatura da Caju (botão "Assinatura da Caju", só para quem tem acesso total).');
    const nome = nomeSeguro(nomeBruto);
    if (!nome || !/\.pdf$/i.test(nome)) throw recusar('conteudo', 'O contrato precisa ser um arquivo PDF.');
    if (conteudo.length > Math.ceil((LIMITES_CONTRATO.pdfBytes * 4) / 3) + 4) throw recusar('conteudo', `O PDF passou do limite de ${Math.round(LIMITES_CONTRATO.pdfBytes / 1024 / 1024)} MB.`);
    const pdf = Buffer.from(conteudo, 'base64');
    if (!pdf.length) throw recusar('conteudo', 'Arquivo vazio.');
    if ((await repo.listarContratos(leadId)).length >= LIMITES_CONTRATO.porCliente) throw new ErroHttp(422, 'LIMITE_CONTRATOS', `Cada cliente aceita até ${LIMITES_CONTRATO.porCliente} contratos. Apague algum rascunho para anexar outro.`);
    const { paginas } = await lerPdf(pdf);
    const c = await repo.criarContrato({ leadId, nome, pdf, sha256: sha256(pdf), paginas, cajuNome: cfg.nome, cajuCargo: cfg.cargo, cajuAssinatura: cfg.assinatura, cajuAssinouEm: relogio(), criadoPor: ator.email, criadoPorNome: ator.nome ?? '' });
    if (!c) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Cliente não encontrado.');
    await evento(c.id, 'criado', { por: ator.nome });
    await anotar(leadId, ator.nome, `Anexou o contrato “${nome}” (já assinado pela Caju, aguardando envio)`);
    return { contrato: { ...contratoApi(c, { gestor: podeGerirEquipe(ator) }), eventos: [] } };
  }

  /** Gera um link novo (o anterior deixa de valer) e manda por e-mail. `link` só volta nesta resposta: o banco guarda apenas o hash. */
  async function enviar(ator, id, { email }) {
    const c = await contratoOuErro(id);
    if (c.status === 'assinado') throw new ErroHttp(409, 'JA_ASSINADO', 'Este contrato já foi assinado. Para mandar a cópia assinada, use "Enviar cópia".');
    if (c.status === 'cancelado') throw new ErroHttp(409, 'CANCELADO', 'Este contrato foi cancelado. Anexe o PDF de novo para enviar.');
    if (c.envios >= LIMITES_CONTRATO.envios) throw new ErroHttp(429, 'LIMITE_ENVIOS', `Este contrato já foi enviado ${LIMITES_CONTRATO.envios} vezes. Anexe-o de novo para continuar.`);
    const lead = await repo.obterLead(c.lead_id);
    const token = randomBytes(32).toString('base64url');
    const em = relogio();
    const expiraEm = new Date(em.getTime() + LIMITES_CONTRATO.validadeDias * DIA_MS);
    const atualizado = await repo.enviarContrato(id, { tokenHash: sha256(token), para: email, em, expiraEm });
    if (!atualizado) throw new ErroHttp(409, 'ESTADO_MUDOU', 'O contrato mudou enquanto você enviava. Abra a aba de novo e confira.');
    const link = `${config.siteUrl}/assinar/${token}`;
    try {
      await mailer.enviar({ para: email, ...emailContrato({ empresa: lead?.nome ?? 'sua empresa', arquivo: c.nome, link, expiraEm }), chaveIdempotencia: `contrato-${id}-${atualizado.envios}` });
    } catch (erro) {
      log.error('[contrato] e-mail do contrato não enviado:', erro.message);
      if (c.status === 'rascunho') await repo.desfazerEnvioContrato(id).catch((e) => log.error('[contrato] não consegui desfazer o envio:', e.message));
      throw new ErroHttp(502, 'EMAIL_FALHOU', c.status === 'rascunho' ? 'Não consegui enviar o e-mail agora. O contrato continua como rascunho; tente de novo em instantes.' : 'Não consegui enviar o e-mail agora. O link anterior deixou de valer; tente enviar de novo em instantes.');
    }
    await evento(id, 'enviado', { por: ator.nome, detalhes: { para: email } });
    await anotar(c.lead_id, ator.nome, `${c.status === 'rascunho' ? 'Enviou' : 'Reenviou'} o contrato “${c.nome}” para ${email}`);
    return { contrato: contratoApi(atualizado, { gestor: podeGerirEquipe(ator) }), link };
  }

  const podeMexer = (ator, c) => c.criado_por === ator.email || podeGerirEquipe(ator);

  async function cancelar(ator, id) {
    const c = await contratoOuErro(id);
    if (!podeMexer(ator, c)) throw new ErroHttp(403, 'SEM_PERMISSAO', 'Só quem anexou o contrato (ou quem tem acesso total) cancela o envio.');
    const novo = await repo.cancelarContrato(id);
    if (!novo) throw new ErroHttp(409, 'ESTADO_MUDOU', c.status === 'assinado' ? 'Contrato já assinado não pode ser cancelado.' : 'Este contrato já está cancelado.');
    await evento(id, 'cancelado', { por: ator.nome });
    await anotar(c.lead_id, ator.nome, `Cancelou o envio do contrato “${c.nome}”`);
    return { contrato: contratoApi(novo, { gestor: podeGerirEquipe(ator) }) };
  }

  async function remover(ator, id) {
    const c = await contratoOuErro(id);
    if (!podeMexer(ator, c)) throw new ErroHttp(403, 'SEM_PERMISSAO', 'Só quem anexou o contrato (ou quem tem acesso total) apaga.');
    if (!(await repo.removerContrato(id))) throw new ErroHttp(409, 'ESTADO_MUDOU', 'Só dá para apagar contrato em rascunho ou cancelado. Um contrato enviado precisa ser cancelado antes; um assinado fica guardado.');
    await anotar(c.lead_id, ator.nome, `Apagou o contrato “${c.nome}”`);
    return { ok: true };
  }

  /** PDF para o painel: o assinado quando existe; senão o arquivo que foi anexado. `tipo: 'original'` sempre devolve o anexado. */
  async function baixar(ator, id, { tipo } = {}) {
    const c = await repo.obterContrato(id, { completo: true });
    if (!c) throw naoEncontrado();
    const base = c.nome.replace(/\.pdf$/i, '');
    const assinado = c.status === 'assinado' && c.pdf_assinado && tipo !== 'original';
    await evento(id, 'baixado', { por: ator.nome, detalhes: { tipo: assinado ? 'assinado' : 'original' } });
    return assinado ? { nome: `${base} (assinado).pdf`, conteudo: c.pdf_assinado } : { nome: c.nome, conteudo: c.pdf };
  }

  /** Foto/assinatura do representante, decifrada. Só dono e acesso total; cada abertura fica na trilha. */
  async function prova(ator, id, qual) {
    exigirGestor(ator, 'ver os documentos e a verificação facial');
    const c = await contratoOuErro(id);
    const provas = c.status === 'assinado' ? await repo.obterProvasContrato(id) : null;
    if (!provas) throw new ErroHttp(404, 'NAO_ENCONTRADO', 'Este contrato ainda não tem documentos.');
    const coluna = COLUNA_DA_PROVA[qual];
    const base64 = cofre.decifrar(provas[coluna], rotuloCifra(id, coluna));
    if (!base64) {
      log.error('[contrato] prova ilegível (a chave de segurança dos contratos mudou?)', id, coluna);
      throw new ErroHttp(500, 'PROVA_ILEGIVEL', 'Não consegui abrir este documento. A chave de segurança dos contratos foi trocada?');
    }
    await evento(id, 'provas-vistas', { por: ator.nome, detalhes: { qual } });
    return { conteudo: Buffer.from(base64, 'base64'), tipo: MIME_DA_PROVA[qual] };
  }

  /** Manda o PDF assinado por e-mail para outro endereço (a pessoa que assinou ou alguém do financeiro). */
  async function enviarCopia(ator, id, { email }) {
    const c = await repo.obterContrato(id, { completo: true });
    if (!c) throw naoEncontrado();
    if (c.status !== 'assinado' || !c.pdf_assinado) throw new ErroHttp(409, 'NAO_ASSINADO', 'Só dá para enviar a cópia depois que o contrato for assinado.');
    if (c.copias >= LIMITES_CONTRATO.copias) throw new ErroHttp(429, 'LIMITE_COPIAS', `Este contrato já teve ${LIMITES_CONTRATO.copias} cópias enviadas por e-mail.`);
    const lead = await repo.obterLead(c.lead_id);
    try {
      await mailer.enviar({
        para: email,
        ...emailContratoAssinado({ empresa: lead?.nome ?? 'sua empresa', arquivo: c.nome, codigo: codigoDoContrato(id), assinadoEm: c.assinado_em, copia: true }),
        anexos: [{ filename: `${c.nome.replace(/\.pdf$/i, '')} (assinado).pdf`, content: c.pdf_assinado.toString('base64') }],
      });
    } catch (erro) {
      log.error('[contrato] cópia não enviada:', erro.message);
      throw new ErroHttp(502, 'EMAIL_FALHOU', 'Não consegui enviar o e-mail agora. Tente de novo em instantes.');
    }
    await repo.somarCopiaContrato(id, LIMITES_CONTRATO.copias); // só conta a cópia que saiu (o teto também vale no banco)
    await evento(id, 'copia-enviada', { por: ator.nome, detalhes: { para: email } });
    await anotar(c.lead_id, ator.nome, `Enviou a cópia do contrato assinado “${c.nome}” para ${email}`);
    return { ok: true };
  }

  // ───────── página pública (o cliente, só com o link) ─────────
  /** Acha o contrato pelo link e diz em que pé ele está. Link desconhecido, cancelado ou de contrato apagado: o mesmo 404 (não revela nada). */
  async function achar(token, { completo = false } = {}) {
    if (typeof token !== 'string' || !TOKEN_CONTRATO.test(token)) throw linkInvalido();
    const c = await repo.obterContratoPorToken(sha256(token), { completo });
    if (!c) throw linkInvalido();
    const agora = relogio();
    if (new Date(c.expira_em) <= agora) {
      throw new ErroHttp(410, 'LINK_EXPIRADO', c.status === 'assinado' ? 'O prazo para baixar por este link terminou. A cópia assinada foi enviada para o seu e-mail.' : 'O prazo deste link terminou. Peça um novo link para a Caju.');
    }
    return c;
  }

  async function pendenteOuErro(token, opcoes) {
    const c = await achar(token, opcoes);
    if (c.status === 'assinado') throw new ErroHttp(409, 'JA_ASSINADO', 'Este contrato já foi assinado. Cada contrato só pode ser assinado uma vez.');
    return c;
  }

  /** Confere (sem efeito colateral) se o link ainda aceita uma assinatura: roda ANTES de a rota ler o corpo grande. */
  async function podeAssinar(token) {
    await pendenteOuErro(token);
    return true;
  }

  async function abrir(token, { ip } = {}) {
    const c = await achar(token);
    const lead = await repo.obterLead(c.lead_id);
    const base = { arquivo: c.nome, codigo: codigoDoContrato(c.id), empresa: lead?.nome ?? '', paginas: c.paginas, tamanho: c.tamanho, caju: { nome: c.caju_nome, cargo: c.caju_cargo } };
    if (c.status === 'assinado') return { ...base, estado: 'assinado', assinadoEm: c.assinado_em, signatario: c.signatario_nome, baixarAte: c.expira_em };
    if (await repo.registrarAberturaContrato(c.id, relogio())) await evento(c.id, 'aberto', { ip });
    return { ...base, estado: 'pendente', email: mascararEmail(c.enviado_para), expiraEm: c.expira_em };
  }

  /** O PDF que o cliente lê: com a folha da Caju já assinada e o espaço "aguardando"; depois de assinar, o PDF final. */
  async function pdfDoLink(token) {
    const c = await achar(token, { completo: true });
    if (c.status === 'assinado') return { nome: `${c.nome.replace(/\.pdf$/i, '')} (assinado).pdf`, conteudo: c.pdf_assinado };
    const lead = await repo.obterLead(c.lead_id);
    const conteudo = await montarPdf({
      original: c.pdf,
      contrato: { id: c.id, nome: c.nome, pdf_sha256: c.pdf_sha256, caju_nome: c.caju_nome, caju_cargo: c.caju_cargo, caju_assinatura: c.caju_assinatura, caju_assinou_em: c.caju_assinou_em, empresa: lead?.nome ?? '' },
      eventos: [{ tipo: 'enviado', em: c.enviado_em }],
      emitidoEm: relogio(),
    });
    return { nome: `${c.nome.replace(/\.pdf$/i, '')} (para assinar).pdf`, conteudo };
  }

  /** A assinatura. Tudo é conferido de novo aqui (o navegador pode ser burlado). Falha de e-mail depois disso nunca desfaz. */
  async function assinar(token, dados, { ip = null, agente = null } = {}) {
    const c = await pendenteOuErro(token, { completo: true });
    const rgFrente = lerJpeg(dados.rgFrente, 'rgFrente', 'RG (frente)');
    const rgVerso = lerJpeg(dados.rgVerso, 'rgVerso', 'RG (verso)');
    const selfie = lerJpeg(dados.selfie, 'selfie', 'Verificação facial');
    const desenho = lerPng(dados.assinatura, 'assinatura', 'A assinatura');
    const lead = await repo.obterLead(c.lead_id);
    const empresa = lead?.nome ?? '';
    const agora = relogio();
    const baixarAte = new Date(agora.getTime() + LIMITES_CONTRATO.baixarAposAssinarDias * DIA_MS);
    const cargo = rotuloCargo(dados.cargo);
    const eventos = [{ tipo: 'enviado', em: c.enviado_em }, ...(c.aberto_em ? [{ tipo: 'aberto', em: c.aberto_em }] : []), { tipo: 'assinado', em: agora }];
    let pdfAssinado;
    try {
      pdfAssinado = await montarPdf({
        original: c.pdf,
        contrato: { id: c.id, nome: c.nome, pdf_sha256: c.pdf_sha256, caju_nome: c.caju_nome, caju_cargo: c.caju_cargo, caju_assinatura: c.caju_assinatura, caju_assinou_em: c.caju_assinou_em, empresa },
        cliente: { nome: dados.nome, cpf: dados.cpf, cargo, email: c.enviado_para, assinadoEm: agora, ip, assinatura: desenho },
        eventos,
        emitidoEm: agora,
      });
    } catch (erro) {
      if (erro instanceof ErroHttp) throw erro;
      log.error('[contrato] não consegui montar o PDF assinado:', erro.message);
      throw recusar('assinatura', 'Não consegui registrar a assinatura. Desenhe de novo e tente outra vez.');
    }
    const cifrar = (bytes, coluna) => cofre.cifrar(bytes.toString('base64'), rotuloCifra(c.id, coluna));
    const assinado = await repo.assinarContrato(c.id, {
      em: agora, nome: dados.nome, cpf: dados.cpf, cargo: dados.cargo, ip, agente: agente ? String(agente).slice(0, 300) : null,
      pdfAssinado, sha256Assinado: sha256(pdfAssinado), baixarAte,
      provas: { rgFrente: cifrar(rgFrente, 'rg_frente'), rgVerso: cifrar(rgVerso, 'rg_verso'), selfie: cifrar(selfie, 'selfie'), assinatura: cifrar(desenho, 'assinatura') },
    });
    if (!assinado) throw new ErroHttp(409, 'JA_ASSINADO', 'Este contrato já foi assinado. Cada contrato só pode ser assinado uma vez.');

    await evento(c.id, 'assinado', { ip, detalhes: { cargo: dados.cargo } });
    await anotar(c.lead_id, 'Assinatura digital', `Contrato “${c.nome}” assinado por ${dados.nome} (CPF ${mascararCpf(dados.cpf)})`);
    const codigo = codigoDoContrato(c.id);
    const anexo = [{ filename: `${c.nome.replace(/\.pdf$/i, '')} (assinado).pdf`, content: pdfAssinado.toString('base64') }];
    const equipe = [...new Set([config.adminEmail, c.criado_por].filter((e) => e && !semEmailReal(e)))];
    const envios = [
      mailer.enviar({ para: c.enviado_para, ...emailContratoAssinado({ empresa, arquivo: c.nome, codigo, assinadoEm: agora }), anexos: anexo }),
      ...equipe.map((para) => mailer.enviar({ para, ...emailContratoAssinadoEquipe({ empresa: empresa || 'O cliente', signatario: dados.nome, cpfMascarado: mascararCpf(dados.cpf), assinadoEm: agora, codigo, url: `${config.siteUrl}/admin/#crm` }) })),
    ];
    for (const r of await Promise.allSettled(envios)) if (r.status === 'rejected') log.error('[contrato] e-mail depois da assinatura não saiu:', r.reason?.message);
    return { ok: true, assinadoEm: agora.toISOString(), codigo };
  }

  return { configuracao, configurar, listar, criar, enviar, cancelar, remover, baixar, prova, enviarCopia, podeAssinar, abrir, pdfDoLink, assinar };
}

