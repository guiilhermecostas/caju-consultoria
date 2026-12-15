// Janela com os detalhes do cliente: dados, comentários, arquivos, checklists, vendas e histórico.
// Tudo o que veio de fora (nome da empresa, notas, comentários, sócios…) entra no DOM só por textContent.
import { candidatosDaFuncao, podeAcessar, podeGerirEquipe } from '../../shared/acesso.js';
import { ETAPAS } from '../../shared/crm.js';
import { chamar } from '../lib/http.js';
import { painelAnexos } from './crm-anexos.js';
import { painelContrato } from './crm-contrato.js';
import { painelChecklists } from './crm-checklists.js';
import { formNovaEtiqueta } from './crm-etiquetas.js';
import { painelVendas } from './crm-vendas.js';
import { el } from './dom.js';
import { painelRetornos } from './crm-retornos.js';
import { motivoSemLigacaoDoCliente } from './ligacao-cliente.js';
import { abas, avisar, chipEtiqueta, comTrava, confirmar, dataHora, formatarZap, textoDoErro } from './ui.js';

const GOOGLE = { on: 'Ativo no Google', off: 'Não encontrado no Google', desconhecido: 'Não verificado' };

export const formatarCnpj = (d) => (/^\d{14}$/.test(d ?? '') ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : (d ?? ''));
export { formatarZap };
const vazioParaNulo = (t) => {
  const v = String(t ?? '').trim();
  return v === '' ? null : v;
};

/** Abre a janela do cliente `id`. `ctx` vem do quadro (usuário, etiquetas, pessoas, avisos de erro, navegação). */
export async function abrirDetalhe(ctx, id, { aba = 'resumo' } = {}) {
  const d = el('dialog', { className: 'adm-dialogo adm-dialogo--crm' });
  d.setAttribute('aria-label', 'Detalhes do cliente');
  d.append(el('p', { className: 'adm-carregando', role: 'status', textContent: 'Carregando…' }));
  d.addEventListener('close', () => {
    d.remove();
    ctx.aoFechar();
  });
  document.body.append(d);
  d.showModal();

  let dados;
  try {
    dados = await chamar(`/admin/crm/leads/${encodeURIComponent(id)}`);
  } catch (err) {
    d.close();
    ctx.falha(err);
    return;
  }

  let { lead } = dados;
  const gestor = podeGerirEquipe(ctx.usuario);
  const titulo = el('h2', { className: 'crm-det__titulo', textContent: lead.nome });
  const fechar = el('button', { className: 'crm-det__fechar', type: 'button', 'aria-label': 'Fechar', textContent: '×' });
  fechar.addEventListener('click', () => d.close());

  /* ───────── etapa, SDR e Closer ───────── */
  const erroTopo = el('p', { className: 'adm-erro', role: 'alert' });
  const falhouTopo = (err) => {
    if (!ctx.aoSessaoExpirar(err)) erroTopo.textContent = textoDoErro(err);
  };

  const etapa = el('select', { className: 'adm-select', 'aria-label': 'Etapa' }, ...ETAPAS.map((e) => el('option', { value: e.id, textContent: e.rotulo, selected: e.id === lead.etapa })));
  etapa.addEventListener('change', async () => {
    const anterior = lead.etapa;
    erroTopo.textContent = '';
    etapa.disabled = true;
    try {
      const r = await chamar(`/admin/crm/leads/${encodeURIComponent(id)}/mover`, { metodo: 'POST', corpo: { etapa: etapa.value } });
      lead = { ...lead, etapa: r.lead.etapa };
      avisar('Etapa atualizada.');
    } catch (err) {
      etapa.value = anterior;
      falhouTopo(err);
    } finally {
      etapa.disabled = false;
    }
  });

  function seletorDePessoa(funcao, rotulo, atual, campo) {
    const candidatos = candidatosDaFuncao(ctx.pessoas(), funcao);
    const lista = [...candidatos];
    if (atual && !lista.some((p) => p.email === atual)) lista.push({ email: atual, nome: `${atual} (fora da equipe)` });
    const s = el(
      'select',
      { className: 'adm-select', 'aria-label': rotulo },
      el('option', { value: '', textContent: `${rotulo}: ninguém` }),
      ...lista.map((p) => el('option', { value: p.email, textContent: `${rotulo}: ${p.nome}`, selected: p.email === atual })),
    );
    s.addEventListener('change', async () => {
      const anterior = campo === 'sdr' ? lead.sdr : lead.closer;
      erroTopo.textContent = '';
      s.disabled = true;
      try {
        const r = await chamar(`/admin/crm/leads/${encodeURIComponent(id)}`, { metodo: 'PATCH', corpo: { [campo]: s.value || null } });
        lead = { ...lead, sdr: r.lead.sdr, closer: r.lead.closer, historico: r.lead.historico };
        pintarHistorico();
        avisar(`${rotulo} atualizado.`);
      } catch (err) {
        s.value = anterior ?? '';
        falhouTopo(err);
      } finally {
        s.disabled = false;
      }
    });
    return s;
  }

  /* ───────── etiquetas do cliente ───────── */
  const chips = el('div', { className: 'crm-chips' });
  const painelEtq = el('div', { className: 'crm-etq-painel', hidden: true });
  const botaoEtq = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Etiquetar' });
  botaoEtq.setAttribute('aria-expanded', 'false');

  function pintarChips() {
    chips.replaceChildren(...(lead.etiquetas.length ? lead.etiquetas.map(chipEtiqueta) : [el('span', { className: 'adm-pequeno', textContent: 'Sem etiquetas' })]));
  }

  async function gravarEtiquetas(ids) {
    erroTopo.textContent = '';
    const r = await chamar(`/admin/crm/leads/${encodeURIComponent(id)}/etiquetas`, { metodo: 'PUT', corpo: { ids } });
    lead = { ...lead, etiquetas: r.etiquetas };
    pintarChips();
  }

  function pintarPainelEtiquetas() {
    const todas = ctx.etiquetas();
    const marcadas = new Set(lead.etiquetas.map((e) => e.id));
    const linhas = todas.map((e) => {
      const c = el('input', { type: 'checkbox', checked: marcadas.has(e.id), className: 'crm-etq-check' });
      c.addEventListener('change', async () => {
        const ids = [...painelEtq.querySelectorAll('.crm-etq-check:checked')].map((x) => x.dataset.id);
        c.disabled = true;
        try {
          await gravarEtiquetas(ids);
        } catch (err) {
          c.checked = !c.checked;
          falhouTopo(err);
        } finally {
          c.disabled = false;
        }
      });
      c.dataset.id = e.id;
      return el('label', { className: 'crm-etq-opcao' }, c, chipEtiqueta(e));
    });
    painelEtq.replaceChildren(
      el('div', { className: 'crm-etq-opcoes' }, ...(linhas.length ? linhas : [el('span', { className: 'adm-pequeno', textContent: 'Nenhuma etiqueta criada ainda. Crie a primeira abaixo.' })])),
      formNovaEtiqueta({
        ctx,
        aoCriar: async (nova) => {
          try {
            await gravarEtiquetas([...lead.etiquetas.map((e) => e.id), nova.id]); // já aplica a etiqueta recém-criada neste cliente
          } catch (err) {
            falhouTopo(err);
          }
          pintarPainelEtiquetas();
        },
      }),
    );
  }

  botaoEtq.addEventListener('click', () => {
    const abrir = painelEtq.hidden;
    painelEtq.hidden = !abrir;
    botaoEtq.setAttribute('aria-expanded', String(abrir));
    botaoEtq.textContent = abrir ? 'Concluir' : 'Etiquetar';
    if (abrir) pintarPainelEtiquetas();
  });
  pintarChips();

  /* ───────── abas ───────── */
  const contagem = { retornos: dados.retornos.filter((r) => !r.feitoEm).length, comentarios: dados.comentarios.length, arquivos: dados.arquivos.length, contrato: dados.contratos?.length ?? 0, checklists: '', vendas: dados.vendas.length };
  const tarefas = dados.checklists.reduce((s, c) => s + c.itens.length, 0);
  if (tarefas) contagem.checklists = `${dados.checklists.reduce((s, c) => s + c.itens.filter((t) => t.feito).length, 0)}/${tarefas}`;
  const NOMES = { resumo: 'Dados', retornos: 'Retornos', comentarios: 'Comentários', arquivos: 'Arquivos', contrato: 'Contrato', checklists: 'Checklists', vendas: 'Vendas', historico: 'Histórico' };
  const rotulo = (k) => (contagem[k] ? `${NOMES[k]} (${contagem[k]})` : NOMES[k]); // 0, '' e indefinido ficam sem número
  const contar = (k) => (n) => {
    contagem[k] = n;
    navegacao.rotular(k, rotulo(k));
  };

  const corpo = el('div', { className: 'crm-det__corpo' });
  const paineis = {};
  const construtores = {
    resumo: painelResumo,
    retornos: () => painelRetornos({ leadId: id, retornos: dados.retornos, ctx, contar: contar('retornos') }),
    comentarios: painelComentarios,
    arquivos: () => painelAnexos({ leadId: id, arquivos: dados.arquivos, ctx, contar: contar('arquivos') }),
    contrato: () => painelContrato({ leadId: id, emailDoCliente: () => lead.email, ctx, contar: contar('contrato') }),
    checklists: () => painelChecklists({ leadId: id, checklists: dados.checklists, ctx, contar: contar('checklists') }),
    vendas: () =>
      painelVendas({
        leadId: id,
        vendas: dados.vendas,
        ctx,
        contar: contar('vendas'),
        aoVender: (movido) => {
          if (movido) {
            lead = { ...lead, etapa: 'vendido' };
            etapa.value = 'vendido';
          }
        },
      }),
    historico: painelHistorico,
  };
  const navegacao = abas(Object.keys(NOMES).map((k) => [k, rotulo(k)]), (k) => {
    paineis[k] ??= corpo.appendChild(construtores[k]());
    for (const [nome, p] of Object.entries(paineis)) p.hidden = nome !== k;
    if (k === 'historico') atualizarHistorico();
  });

  /* ───────── painel: dados ───────── */
  function painelResumo() {
    const campo = (nome, rotuloCampo, valor, extra = {}) => {
      const i = el('input', { type: 'text', name: nome, value: valor ?? '', autocomplete: 'off', ...extra });
      return { i, rotulo: el('label', { className: 'adm-campo' }, el('span', { textContent: rotuloCampo }), i) };
    };
    const f = {
      nome: campo('nome', 'Empresa', lead.nome, { maxLength: 160, required: true }),
      categoria: campo('categoria', 'Segmento', lead.categoria, { maxLength: 120 }),
      whatsapp: campo('whatsapp', 'WhatsApp', formatarZap(lead.whatsapp), { inputMode: 'tel', maxLength: 30, placeholder: '(11) 99999-8888' }),
      telefone: campo('telefone', 'Telefone', lead.telefone, { inputMode: 'tel', maxLength: 40 }),
      email: campo('email', 'E-mail', lead.email, { type: 'email', inputMode: 'email', maxLength: 254, autocapitalize: 'none', spellcheck: false, placeholder: 'contato@empresa.com.br' }),
      instagram: campo('instagram', 'Instagram (sem @)', lead.instagram, { maxLength: 31, autocapitalize: 'none', spellcheck: false }),
      site: campo('site', 'Site', lead.site, { inputMode: 'url', maxLength: 300, autocapitalize: 'none', spellcheck: false, placeholder: 'https://' }),
      endereco: campo('endereco', 'Endereço', lead.endereco, { maxLength: 300 }),
    };
    const notas = el('textarea', { className: 'adm-area', name: 'notas', rows: 6, maxLength: 4000, value: lead.notas ?? '', placeholder: 'Informações do cliente: o que ele quer, objeções, combinados…' });
    const erro = el('p', { className: 'adm-erro', role: 'alert' });
    const salvar = el('button', { className: 'adm-btn adm-btn--laranja', type: 'submit', textContent: 'Salvar dados' });
    const original = { ...Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.i.value])), notas: notas.value };

    const form = el(
      'form',
      { className: 'crm-resumo-form', noValidate: true },
      el('div', { className: 'crm-grade2' }, ...Object.values(f).map((x) => x.rotulo)),
      el('label', { className: 'adm-campo' }, el('span', { textContent: 'Notas do cliente' }), notas),
      erro,
      el('div', { className: 'adm-linha' }, salvar),
    );
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      comTrava(salvar, async () => {
        erro.textContent = '';
        const atual = { ...Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.i.value])), notas: notas.value };
        const corpo = {};
        for (const k of Object.keys(atual)) if (atual[k] !== original[k]) corpo[k] = k === 'notas' ? atual[k] : k === 'nome' ? atual[k] : vazioParaNulo(atual[k]);
        if (!Object.keys(corpo).length) return avisar('Nada mudou.');
        if ('nome' in corpo && !corpo.nome.trim()) return (erro.textContent = 'Informe o nome da empresa.');
        try {
          const r = await chamar(`/admin/crm/leads/${encodeURIComponent(id)}`, { metodo: 'PATCH', corpo });
          lead = { ...lead, ...r.lead };
          titulo.textContent = lead.nome;
          Object.assign(original, atual);
          avisar('Dados salvos.');
        } catch (err) {
          if (!ctx.aoSessaoExpirar(err)) erro.textContent = textoDoErro(err);
        }
      });
    });

    const info = [];
    if (lead.razaoSocial || lead.cnpj) info.push(['Registro', `${lead.razaoSocial ?? ''}${lead.razaoSocial && lead.cnpj ? ' · ' : ''}${lead.cnpj ? `CNPJ ${formatarCnpj(lead.cnpj)}` : ''}`]);
    if (lead.socios?.length) info.push(['Sócios', lead.socios.map((s) => (s.qualificacao ? `${s.nome} (${s.qualificacao})` : s.nome)).join(', ')]);
    if (lead.googleStatus) info.push(['Google Meu Negócio', GOOGLE[lead.googleStatus] ?? '']);
    if (lead.seguidores != null) info.push(['Seguidores', new Intl.NumberFormat('pt-BR').format(lead.seguidores)]);
    info.push(['Origem', lead.origem === 'sdr' ? 'Busca do SDR' : 'Cadastro manual']);
    info.push(['Criado em', dataHora(lead.criadoEm)]);
    if (lead.abordadoEm) info.push(['Primeira mensagem enviada', dataHora(lead.abordadoEm)]);

    const acoes = el('div', { className: 'adm-linha' });
    if (ctx.ligar) {
      const ligar = el('button', { className: 'adm-btn adm-btn--laranja adm-btn--mini adm-btn--ligar', type: 'button', textContent: 'Ligar', 'data-rastro': 'Ligar para o cliente' });
      const motivo = motivoSemLigacaoDoCliente(lead);
      ligar.setAttribute('aria-disabled', motivo ? 'true' : 'false'); // clicável de propósito: sem telefone brasileiro, o clique explica
      ligar.title = motivo ?? 'Ligar para este cliente pelo painel';
      ligar.addEventListener('click', () => {
        if (motivoSemLigacaoDoCliente(lead)) return ctx.ligar(lead); // só mostra o aviso; a janela continua aberta
        d.close(); // o painel de ligação fica fora desta janela (que é modal): fecha antes de ligar
        ctx.ligar(lead);
      });
      acoes.append(ligar);
    }
    if (ctx.agendarReuniao) {
      const reuniao = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Agendar reunião', 'data-rastro': 'Agendar reunião do cliente' });
      reuniao.title = 'Marcar uma reunião com este cliente (usa os dados do cadastro)';
      reuniao.addEventListener('click', () =>
        // a janela do cliente fica por baixo; ao agendar ela é refeita já no histórico (etapa e anotação novas)
        ctx.agendarReuniao(lead, () => {
          d.close();
          return abrirDetalhe(ctx, id, { aba: 'historico' });
        }),
      );
      acoes.append(reuniao);
    }
    if (lead.whatsapp && podeAcessar(ctx.usuario, 'suporte')) {
      const conversa = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', type: 'button', textContent: 'Abrir conversa no Suporte' });
      conversa.addEventListener('click', () => {
        d.close();
        ctx.irPara('suporte', { chat: `${lead.whatsapp}-s` });
      });
      acoes.append(conversa);
    }
    if (gestor) {
      const apagar = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini crm-perigo', type: 'button', textContent: 'Apagar cliente' });
      apagar.addEventListener('click', async () => {
        if (!(await confirmar({ titulo: `Apagar ${lead.nome}?`, texto: 'Some do CRM junto com comentários, arquivos, contratos não assinados, checklists e vendas. Não dá para desfazer.', ok: 'Apagar cliente', perigo: true }))) return;
        try {
          await chamar(`/admin/crm/leads/${encodeURIComponent(id)}`, { metodo: 'DELETE' });
          avisar('Cliente apagado.');
          d.close();
        } catch (err) {
          falhouTopo(err);
        }
      });
      acoes.append(apagar);
    }

    return el(
      'div',
      { className: 'crm-painel' },
      form,
      el('dl', { className: 'crm-info' }, ...info.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })])),
      acoes,
    );
  }

  /* ───────── painel: comentários ───────── */
  function painelComentarios() {
    let lista = [...dados.comentarios].sort((a, b) => b.criadoEm.localeCompare(a.criadoEm));
    const texto = el('textarea', { className: 'adm-area', rows: 3, maxLength: 2000, placeholder: 'Escreva um comentário sobre este cliente…', 'aria-label': 'Novo comentário' });
    const enviar = el('button', { className: 'adm-btn adm-btn--laranja adm-btn--mini', type: 'submit', textContent: 'Comentar' });
    const erro = el('p', { className: 'adm-erro', role: 'alert' });
    const ul = el('ul', { className: 'crm-comentarios' });

    function pintar() {
      contar('comentarios')(lista.length);
      ul.replaceChildren(
        ...(lista.length
          ? lista.map((c) => {
              const item = el('li', { className: 'crm-comentario' }, el('div', { className: 'crm-comentario__cab' }, el('strong', { textContent: c.autorNome }), el('span', { className: 'adm-pequeno', textContent: dataHora(c.criadoEm) })), el('p', { className: 'crm-comentario__texto', textContent: c.texto }));
              if (c.autorEmail === ctx.usuario.email || gestor) {
                const x = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini crm-perigo', type: 'button', textContent: 'Apagar' });
                x.addEventListener('click', async () => {
                  if (!(await confirmar({ titulo: 'Apagar este comentário?', ok: 'Apagar', perigo: true }))) return;
                  try {
                    await chamar(`/admin/crm/comentarios/${encodeURIComponent(c.id)}`, { metodo: 'DELETE' });
                    lista = lista.filter((y) => y.id !== c.id);
                    pintar();
                  } catch (err) {
                    ctx.falha(err);
                  }
                });
                item.append(x);
              }
              return item;
            })
          : [el('li', { className: 'adm-vazio', textContent: 'Nenhum comentário ainda. Registre aqui o que foi combinado com o cliente.' })]),
      );
    }

    const form = el('form', { className: 'crm-comentar', noValidate: true }, texto, erro, el('div', { className: 'adm-linha' }, enviar));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!texto.value.trim()) return (erro.textContent = 'Escreva o comentário.');
      comTrava(enviar, async () => {
        erro.textContent = '';
        try {
          const r = await chamar(`/admin/crm/leads/${encodeURIComponent(id)}/comentarios`, { metodo: 'POST', corpo: { texto: texto.value } });
          lista = [r.comentario, ...lista];
          texto.value = '';
          pintar();
        } catch (err) {
          if (!ctx.aoSessaoExpirar(err)) erro.textContent = textoDoErro(err);
        }
      });
    });
    texto.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') form.requestSubmit();
    });
    pintar();
    return el('div', { className: 'crm-painel' }, form, ul);
  }

  /* ───────── painel: histórico ───────── */
  const listaHistorico = el('ul', { className: 'crm-historico' });
  function pintarHistorico() {
    const h = [...(lead.historico ?? [])].reverse();
    listaHistorico.replaceChildren(
      ...(h.length ? h.map((x) => el('li', {}, el('span', { className: 'adm-pequeno', textContent: `${dataHora(x.em)} · ${x.por}` }), el('p', { textContent: x.texto }))) : [el('li', { className: 'adm-vazio', textContent: 'Sem registros ainda.' })]),
    );
  }
  /** O histórico muda por ações feitas em outras abas desta janela (venda, tarefa, arquivo…): busca de novo ao abrir. */
  async function atualizarHistorico() {
    try {
      const r = await chamar(`/admin/crm/leads/${encodeURIComponent(id)}`);
      lead = { ...lead, historico: r.lead.historico };
      pintarHistorico();
    } catch (err) {
      ctx.aoSessaoExpirar(err); // se falhar, fica o que já estava na tela
    }
  }
  function painelHistorico() {
    pintarHistorico();
    return el('div', { className: 'crm-painel' }, listaHistorico);
  }

  /* ───────── montagem ───────── */
  d.replaceChildren(
    el('header', { className: 'crm-det__cab' }, titulo, fechar),
    el(
      'div',
      { className: 'crm-det__controles' },
      el('label', { className: 'crm-det__campo' }, el('span', { className: 'adm-pequeno', textContent: 'Etapa' }), etapa),
      el('div', { className: 'crm-det__campo' }, el('span', { className: 'adm-pequeno', textContent: 'SDR' }), seletorDePessoa('sdr', 'SDR', lead.sdr, 'sdr')),
      el('div', { className: 'crm-det__campo' }, el('span', { className: 'adm-pequeno', textContent: 'Closer' }), seletorDePessoa('closer', 'Closer', lead.closer, 'closer')),
    ),
    el('div', { className: 'crm-det__etq' }, chips, botaoEtq),
    painelEtq,
    erroTopo,
    navegacao.barra,
    corpo,
  );
  navegacao.marcar(Object.hasOwn(NOMES, aba) ? aba : 'resumo');
  fechar.focus();
}
