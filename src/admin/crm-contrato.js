// Aba "Contrato" do cartão do cliente: anexar o PDF, mandar para o e-mail do representante legal assinar, reenviar para outro e-mail,
// acompanhar e baixar o contrato assinado. O servidor decide tudo (permissões, validade do link, assinatura única); aqui só se mostra
// o que ele devolve. Texto de terceiros entra SEMPRE por textContent. O link de assinatura só existe na resposta do envio (o banco guarda só o hash).
import { LIMITES_CONTRATO, ROTULO_PROVA } from '../../shared/contrato.js';
import { podeGerirEquipe } from '../../shared/acesso.js';
import { chamar } from '../lib/http.js';
import { criarPadAssinatura } from '../lib/assinatura-pad.js';
import { copiar, el } from './dom.js';
import { avisar, comTrava, confirmar, dataHora, tamanhoLegivel, textoDoErro } from './ui.js';
import './crm-contrato.css';

const ROTULO_EVENTO = {
  criado: 'Anexado e assinado pela Caju',
  enviado: 'Enviado para assinatura',
  aberto: 'Aberto pelo representante legal',
  assinado: 'Assinado pelo representante legal',
  'copia-enviada': 'Cópia assinada enviada',
  cancelado: 'Envio cancelado',
  'provas-vistas': 'Documentos do representante consultados',
  baixado: 'PDF baixado',
};
const ROTULO_SELO = { rascunho: 'Rascunho', enviado: 'Aguardando assinatura', expirado: 'Link expirado', assinado: 'Assinado', cancelado: 'Cancelado' };
const MB = Math.round(LIMITES_CONTRATO.pdfBytes / 1024 / 1024);

const lerBase64 = (arquivo) =>
  new Promise((ok, falhou) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(',')[1] ?? '');
    r.onerror = () => falhou(r.error);
    r.readAsDataURL(arquivo);
  });

/**
 * Janela com um formulário simples. `campos`: [{ nome, rotulo, tipo, valor, dica }].
 * `acao(valores)` roda ao enviar; se lançar erro, a janela continua aberta mostrando o motivo. Devolve true se concluiu.
 */
function janela({ titulo, texto, campos = [], extra = null, ok, acao }) {
  return new Promise((resolver) => {
    const d = el('dialog', { className: 'adm-dialogo ctr-janela' });
    d.setAttribute('aria-labelledby', 'ctr-janela-titulo');
    const erro = el('p', { className: 'adm-erro', role: 'alert' });
    const entradas = campos.map((c) => el('input', { name: c.nome, type: c.tipo ?? 'text', value: c.valor ?? '', maxLength: c.max ?? 254, autocomplete: c.autocomplete ?? 'off', inputMode: c.modo, placeholder: c.dica ?? '', required: true }));
    const form = el('form', { noValidate: true });
    const voltar = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Voltar' });
    const enviar = el('button', { className: 'adm-btn adm-btn--laranja', type: 'submit', textContent: ok });
    form.append(
      el('h2', { id: 'ctr-janela-titulo', textContent: titulo }),
      ...(texto ? [el('p', { className: 'adm-sub', textContent: texto })] : []),
      ...campos.map((c, i) => el('label', { className: 'adm-campo' }, el('span', { textContent: c.rotulo }), entradas[i])),
      ...(extra ? [extra] : []),
      erro,
      el('div', { className: 'adm-dialogo__acoes' }, voltar, enviar),
    );
    let concluiu = false;
    voltar.addEventListener('click', () => d.close());
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      erro.textContent = '';
      comTrava(enviar, async () => {
        try {
          await acao(Object.fromEntries(campos.map((c, i) => [c.nome, entradas[i].value.trim()])));
          concluiu = true;
          d.close();
        } catch (err) {
          erro.textContent = textoDoErro(err);
        }
      });
    });
    d.addEventListener('close', () => {
      d.remove();
      resolver(concluiu);
    });
    d.append(form);
    document.body.append(d);
    d.showModal();
    (entradas[0] ?? voltar).focus();
  });
}

/** Janela com o link de assinatura logo depois do envio (a única vez em que ele aparece). */
function mostrarLink({ link, para, expiraEm }) {
  const d = el('dialog', { className: 'adm-dialogo ctr-janela' });
  d.setAttribute('aria-labelledby', 'ctr-link-titulo');
  const campo = el('input', { type: 'text', value: link, readOnly: true, 'aria-label': 'Link de assinatura' });
  const copiarBtn = el('button', { className: 'adm-btn adm-btn--laranja adm-btn--mini', type: 'button', textContent: 'Copiar link', 'data-rastro': 'Copiar link do contrato' });
  copiarBtn.addEventListener('click', () => copiar(link, copiarBtn));
  campo.addEventListener('focus', () => campo.select());
  const fechar = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Fechar' });
  fechar.addEventListener('click', () => d.close());
  d.append(
    el('h2', { id: 'ctr-link-titulo', textContent: 'Contrato enviado' }),
    el('p', { className: 'adm-sub', textContent: `Mandamos o link de assinatura para ${para}. Ele vale até ${dataHora(expiraEm)} e só pode ser usado uma vez.` }),
    el('div', { className: 'ctr-link' }, campo, copiarBtn),
    el('p', { className: 'adm-pequeno', textContent: 'Guarde este link só se precisar mandar também por WhatsApp: depois que você fechar esta janela ele não aparece de novo (para outro link, é só reenviar).' }),
    el('div', { className: 'adm-dialogo__acoes' }, fechar),
  );
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
  copiarBtn.focus();
}

export function painelContrato({ leadId, emailDoCliente, ctx, contar }) {
  const gestor = podeGerirEquipe(ctx.usuario);
  let contratos = [];
  let assinaturaCaju = { configurada: false };
  const raiz = el('div', { className: 'crm-painel ctr' });
  const erro = el('p', { className: 'adm-erro', role: 'alert' });
  const entrada = el('input', { type: 'file', accept: '.pdf,application/pdf', className: 'crm-oculto', tabIndex: -1 });
  const anexar = el('button', { className: 'adm-btn adm-btn--laranja adm-btn--mini', type: 'button', textContent: 'Anexar contrato (PDF)', 'data-rastro': 'Anexar contrato' });
  const blocoCaju = el('div', { className: 'ctr-caju' });
  const lista = el('ul', { className: 'ctr-lista' });
  const carregando = el('p', { className: 'adm-vazio', textContent: 'Carregando contratos…' });

  /* ───────── assinatura da Caju ───────── */
  function pintarCaju() {
    anexar.disabled = !assinaturaCaju.configurada;
    anexar.title = assinaturaCaju.configurada ? '' : 'Cadastre a assinatura da Caju primeiro';
    const filhos = [];
    if (assinaturaCaju.configurada) {
      filhos.push(el('p', { className: 'ctr-caju__texto' }, el('strong', { textContent: 'Assinam pela Caju: ' }), `${assinaturaCaju.nome}, ${assinaturaCaju.cargo}. Todo contrato que você anexa já fica com essa assinatura.`));
    } else {
      filhos.push(el('p', { className: 'ctr-caju__texto', textContent: gestor ? 'Antes de anexar o primeiro contrato, cadastre a assinatura de quem assina pela Caju (nome, cargo e a assinatura desenhada). Ela é usada em todos os contratos.' : 'A assinatura da Caju ainda não foi cadastrada. Peça a quem tem acesso total ao painel para cadastrar (aba Contrato de qualquer cliente).' }));
    }
    if (gestor) {
      const b = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: assinaturaCaju.configurada ? 'Alterar assinatura da Caju' : 'Cadastrar assinatura da Caju', 'data-rastro': 'Assinatura da Caju' });
      b.addEventListener('click', abrirAssinaturaCaju);
      filhos.push(b);
    }
    if (assinaturaCaju.configurada && gestor && assinaturaCaju.assinatura) {
      filhos.unshift(el('img', { className: 'ctr-caju__img', src: assinaturaCaju.assinatura, alt: `Assinatura de ${assinaturaCaju.nome}`, width: 150, height: 50 }));
    }
    blocoCaju.replaceChildren(...filhos);
  }

  async function abrirAssinaturaCaju() {
    const pad = criarPadAssinatura({ rotulo: 'Desenhe aqui a assinatura de quem assina pela Caju' });
    const limpar = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Limpar' });
    limpar.addEventListener('click', () => pad.limpar());
    const extra = el('div', { className: 'ctr-pad' }, el('span', { className: 'ctr-pad__rotulo', textContent: 'Assinatura (desenhe com o dedo, caneta ou mouse)' }), pad.canvas, limpar);
    const mudou = await janela({
      titulo: 'Assinatura da Caju',
      texto: 'Quem assina pelos contratos da Caju. Vale para os contratos que você anexar daqui em diante (os já anexados mantêm a assinatura que tinham).',
      campos: [
        { nome: 'nome', rotulo: 'Nome completo', valor: assinaturaCaju.nome ?? '', max: 120, autocomplete: 'name' },
        { nome: 'cargo', rotulo: 'Cargo', valor: assinaturaCaju.cargo ?? '', max: 80, dica: 'Ex.: Sócio-administrador' },
      ],
      extra,
      ok: 'Salvar assinatura',
      acao: async ({ nome, cargo }) => {
        const assinatura = await pad.png();
        if (!assinatura) throw new Error('Desenhe a assinatura no quadro.');
        assinaturaCaju = await chamar('/admin/crm/contratos/configuracao', { metodo: 'PUT', corpo: { nome, cargo, assinatura } });
      },
    });
    if (mudou) {
      avisar('Assinatura da Caju salva.');
      pintarCaju();
    }
  }

  /* ───────── dados ───────── */
  async function carregar() {
    try {
      const r = await chamar(`/admin/crm/leads/${encodeURIComponent(leadId)}/contratos`);
      contratos = r.contratos;
      assinaturaCaju = r.assinaturaDaCaju;
      erro.textContent = '';
    } catch (err) {
      if (ctx.aoSessaoExpirar(err)) return;
      erro.textContent = textoDoErro(err);
    }
    carregando.remove();
    pintarCaju();
    pintar();
  }

  const rota = (c, parte = '') => `/admin/crm/contratos/${encodeURIComponent(c.id)}${parte}`;
  const urlPdf = (c, original = false) => `/api${rota(c, '/pdf')}${original ? '?tipo=original' : ''}`;

  async function agir(botao, fazer, ok) {
    await comTrava(botao, async () => {
      try {
        await fazer();
        if (ok) avisar(ok);
        await carregar();
      } catch (err) {
        if (ctx.aoSessaoExpirar(err)) return;
        ctx.falha(err);
        await carregar(); // o estado pode ter mudado (ex.: acabou de ser assinado): mostra o que é de verdade
      }
    });
  }

  function enviarPara(c, { reenvio }) {
    return janela({
      titulo: reenvio ? 'Reenviar para outro e-mail' : 'Enviar para o cliente assinar',
      texto: reenvio
        ? 'Vamos gerar um link novo e mandar para este e-mail. O link anterior deixa de funcionar.'
        : 'Mande para o e-mail do representante legal da empresa. Ele recebe um link seguro, lê o contrato e assina informando nome, CPF, RG e a verificação facial.',
      campos: [{ nome: 'email', rotulo: 'E-mail do representante legal', tipo: 'email', valor: c.enviadoPara ?? emailDoCliente() ?? '', modo: 'email', autocomplete: 'email', dica: 'nome@empresa.com.br' }],
      ok: 'Enviar contrato',
      acao: async ({ email }) => {
        const r = await chamar(rota(c, '/enviar'), { metodo: 'POST', corpo: { email } });
        setTimeout(() => mostrarLink({ link: r.link, para: email, expiraEm: r.contrato.expiraEm }), 50);
      },
    }).then((enviou) => enviou && carregar());
  }

  function enviarCopia(c) {
    return janela({
      titulo: 'Enviar cópia assinada',
      texto: 'Manda o PDF assinado, em anexo, para o e-mail abaixo (o representante legal, o financeiro, o contador…).',
      campos: [{ nome: 'email', rotulo: 'E-mail', tipo: 'email', valor: '', modo: 'email', autocomplete: 'email', dica: 'nome@empresa.com.br' }],
      ok: 'Enviar cópia',
      acao: async ({ email }) => {
        await chamar(rota(c, '/copia'), { metodo: 'POST', corpo: { email } });
      },
    }).then((enviou) => {
      if (!enviou) return;
      avisar('Cópia enviada por e-mail.');
      carregar();
    });
  }

  /** Quatro documentos do representante (só dono e acesso total): cada abertura entra na trilha do contrato. */
  function verDocumentos(c) {
    const d = el('dialog', { className: 'adm-dialogo adm-dialogo--largo ctr-janela ctr-docs' });
    d.setAttribute('aria-labelledby', 'ctr-docs-titulo');
    const fechar = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Fechar' });
    fechar.addEventListener('click', () => d.close());
    const figura = (qual) =>
      el('figure', { className: 'ctr-doc' }, el('img', { src: `/api${rota(c, `/provas/${qual}`)}`, alt: ROTULO_PROVA[qual], loading: 'lazy' }), el('figcaption', { textContent: ROTULO_PROVA[qual] }));
    d.append(
      el('h2', { id: 'ctr-docs-titulo', textContent: 'Documentos do representante legal' }),
      el('p', { className: 'adm-sub', textContent: `${c.signatario?.nome ?? ''} · CPF ${c.signatario?.cpf ?? ''}. Dados pessoais sensíveis: use só para conferir o contrato. Cada abertura fica registrada.` }),
      el('div', { className: 'ctr-docs__grade' }, ...['rg-frente', 'rg-verso', 'selfie', 'assinatura'].map(figura)),
      el('div', { className: 'adm-dialogo__acoes' }, fechar),
    );
    d.addEventListener('close', () => {
      d.remove();
      carregar(); // a trilha ganhou "documentos consultados"
    });
    document.body.append(d);
    d.showModal();
    fechar.focus();
  }

  /* ───────── cartão de cada contrato ───────── */
  function botao(texto, rastro, classe = 'adm-btn--fantasma') {
    return el('button', { className: `adm-btn ${classe} adm-btn--mini`, type: 'button', textContent: texto, 'data-rastro': rastro });
  }
  const link = (texto, href, rastro) => el('a', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', href, download: '', rel: 'noopener', textContent: texto, 'data-rastro': rastro });

  function item(c) {
    const donoDoRegistro = c.criadoPor === ctx.usuario.email || gestor;
    const meta = [`${c.paginas} ${c.paginas === 1 ? 'página' : 'páginas'}`, tamanhoLegivel(c.tamanho), `anexado por ${c.criadoPorNome || c.criadoPor} em ${dataHora(c.criadoEm)}`, c.codigo];
    const situacao = [];
    if (c.status === 'enviado' || c.status === 'expirado') {
      situacao.push(`Enviado para ${c.enviadoPara} em ${dataHora(c.enviadoEm)}${c.envios > 1 ? ` (envio ${c.envios})` : ''}.`);
      situacao.push(c.status === 'expirado' ? 'O prazo do link terminou: reenvie para gerar um novo.' : `O link vale até ${dataHora(c.expiraEm)}.`);
      if (c.abertoEm) situacao.push(`O cliente abriu o contrato em ${dataHora(c.abertoEm)}.`);
    } else if (c.status === 'assinado' && c.signatario) {
      situacao.push(`Assinado por ${c.signatario.nome} (${c.signatario.cargo}), CPF ${c.signatario.cpf}, em ${dataHora(c.assinadoEm)}.`);
      if (c.signatario.ip) situacao.push(`IP da assinatura: ${c.signatario.ip}.`);
    } else if (c.status === 'rascunho') {
      situacao.push('Ainda não foi enviado. Já está assinado pela Caju; falta mandar para o cliente.');
    } else if (c.status === 'cancelado') {
      situacao.push('Envio cancelado: o link não funciona mais. Para mandar de novo, anexe o PDF outra vez.');
    }

    const acoes = el('div', { className: 'adm-linha ctr-acoes' });
    if (c.status === 'rascunho') {
      const b = botao('Enviar para o cliente', 'Enviar contrato', 'adm-btn--laranja');
      b.addEventListener('click', () => enviarPara(c, { reenvio: false }));
      acoes.append(b, link('Baixar PDF', urlPdf(c), 'Baixar contrato'));
    } else if (c.status === 'enviado' || c.status === 'expirado') {
      const b = botao(c.status === 'expirado' ? 'Gerar novo link' : 'Reenviar (outro e-mail)', 'Reenviar contrato', 'adm-btn--laranja');
      b.addEventListener('click', () => enviarPara(c, { reenvio: true }));
      acoes.append(b, link('Baixar PDF', urlPdf(c), 'Baixar contrato'));
      if (donoDoRegistro) {
        const x = botao('Cancelar envio', 'Cancelar contrato');
        x.classList.add('crm-perigo');
        x.addEventListener('click', async () => {
          if (!(await confirmar({ titulo: 'Cancelar o envio?', texto: 'O link que o cliente recebeu deixa de funcionar. Para mandar de novo você precisará anexar o PDF outra vez.', ok: 'Cancelar envio', perigo: true }))) return;
          agir(x, () => chamar(rota(c, '/cancelar'), { metodo: 'POST' }), 'Envio cancelado.');
        });
        acoes.append(x);
      }
    } else if (c.status === 'assinado') {
      acoes.append(link('Baixar assinado', urlPdf(c), 'Baixar contrato assinado'), link('Baixar original', urlPdf(c, true), 'Baixar contrato original'));
      const cp = botao('Enviar cópia por e-mail', 'Enviar cópia do contrato');
      cp.addEventListener('click', () => enviarCopia(c));
      acoes.append(cp);
      if (gestor) {
        const v = botao('Ver documentos', 'Ver documentos do representante');
        v.addEventListener('click', () => verDocumentos(c));
        acoes.append(v);
      }
    }
    if ((c.status === 'rascunho' || c.status === 'cancelado') && donoDoRegistro) {
      const a = botao('Apagar', 'Apagar contrato');
      a.classList.add('crm-perigo');
      a.addEventListener('click', async () => {
        if (!(await confirmar({ titulo: 'Apagar este contrato?', texto: c.nome, ok: 'Apagar', perigo: true }))) return;
        agir(a, () => chamar(rota(c), { metodo: 'DELETE' }), 'Contrato apagado.');
      });
      acoes.append(a);
    }

    const trilha = c.eventos?.length
      ? el(
          'details',
          { className: 'ctr-trilha' },
          el('summary', { textContent: `Histórico do contrato (${c.eventos.length})` }),
          el(
            'ol',
            {},
            ...c.eventos.map((e) => el('li', {}, el('span', { textContent: dataHora(e.em) }), ' ', el('strong', { textContent: ROTULO_EVENTO[e.tipo] ?? e.tipo }), el('span', { className: 'adm-pequeno', textContent: [e.para ? ` · ${e.para}` : '', e.por ? ` · ${e.por}` : '', e.ip ? ` · IP ${e.ip}` : ''].join('') }))),
          ),
        )
      : null;

    return el(
      'li',
      { className: `ctr-item ctr-item--${c.status}` },
      el('div', { className: 'ctr-item__topo' }, el('strong', { className: 'ctr-item__nome', textContent: c.nome }), el('span', { className: `ctr-selo ctr-selo--${c.status}`, textContent: ROTULO_SELO[c.status] ?? c.status })),
      el('p', { className: 'adm-pequeno', textContent: meta.join(' · ') }),
      ...situacao.map((t) => el('p', { className: 'ctr-situacao', textContent: t })),
      acoes,
      ...(trilha ? [trilha] : []),
    );
  }

  function pintar() {
    contar(contratos.length);
    lista.replaceChildren(...(contratos.length ? contratos.map(item) : [el('li', { className: 'adm-vazio', textContent: 'Nenhum contrato ainda. Anexe o PDF, envie para o e-mail do cliente e acompanhe a assinatura por aqui.' })]));
  }

  /* ───────── anexar ───────── */
  async function subir(f) {
    erro.textContent = '';
    if (!/\.pdf$/i.test(f.name)) return void (erro.textContent = 'O contrato precisa ser um arquivo PDF.');
    if (f.size === 0) return void (erro.textContent = `“${f.name}” está vazio.`);
    if (f.size > LIMITES_CONTRATO.pdfBytes) return void (erro.textContent = `“${f.name}” tem ${tamanhoLegivel(f.size)}: o limite é ${MB} MB.`);
    try {
      const conteudo = await lerBase64(f);
      const r = await chamar(`/admin/crm/leads/${encodeURIComponent(leadId)}/contratos`, { metodo: 'POST', corpo: { nome: f.name, conteudo }, tempoMs: 60_000 });
      avisar(`“${r.contrato.nome}” anexado e já assinado pela Caju.`);
      await carregar();
    } catch (err) {
      if (ctx.aoSessaoExpirar(err)) return;
      erro.textContent = `“${f.name}”: ${textoDoErro(err)}`;
    }
  }
  anexar.addEventListener('click', () => entrada.click());
  entrada.addEventListener('change', () => {
    const f = entrada.files?.[0];
    entrada.value = '';
    if (f) comTrava(anexar, () => subir(f));
  });

  raiz.append(
    el('div', { className: 'crm-painel__topo' }, el('p', { className: 'adm-pequeno', textContent: `PDF de até ${MB} MB. O cliente assina pelo link que chega no e-mail, informando nome, CPF, RG e a verificação facial.` }), anexar, entrada),
    blocoCaju,
    erro,
    carregando,
    lista,
  );
  carregar();
  return raiz;
}
