// Vendas do cliente: valor, forma de pagamento e parcelas com data fixa (Pix parcelado, cartão, boleto…).
// Dinheiro trafega sempre em centavos inteiros (shared/vendas.js). O servidor confere de novo que a soma das parcelas
// bate com o valor; aqui a tela mostra a diferença antes de enviar.
import { podeGerirEquipe } from '../../shared/acesso.js';
import { FORMAS_PAGAMENTO, LIMITES_VENDA, formatarReais, gerarParcelas, lerReais, rotuloForma } from '../../shared/vendas.js';
import { chamar } from '../lib/http.js';
import { el } from './dom.js';
import { avisar, comTrava, confirmar, dataCalendario, textoDoErro } from './ui.js';

const hojeSP = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const MAX_PARCELAS_TELA = 24; // a API aceita 60; na tela, 24 cobre o uso normal sem virar uma planilha

function situacaoDaParcela(p, hoje) {
  if (p.pagoEm) return { texto: `Paga em ${dataCalendario(p.pagoEm)}`, classe: 'adm-chip--ok' };
  if (p.vencimento < hoje) return { texto: 'Atrasada', classe: 'adm-chip--perigo' };
  return { texto: 'A vencer', classe: 'adm-chip--alerta' };
}

export function painelVendas({ leadId, vendas, ctx, contar, aoVender }) {
  let lista = vendas.map((v) => ({ ...v }));
  const gestor = podeGerirEquipe(ctx.usuario);
  const area = el('div', { className: 'crm-vendas' });
  const erroLista = el('p', { className: 'adm-erro', role: 'alert' });

  function pintar() {
    contar(lista.length);
    const total = lista.reduce((s, v) => s + v.valorCentavos, 0);
    const recebido = lista.reduce((s, v) => s + v.parcelas.filter((p) => p.pagoEm).reduce((a, p) => a + p.valorCentavos, 0), 0);
    area.replaceChildren(
      ...(lista.length
        ? [
            el('p', { className: 'crm-vendas__total' }, el('strong', { textContent: formatarReais(total) }), ` vendidos · ${formatarReais(recebido)} recebidos · ${formatarReais(total - recebido)} a receber`),
            ...lista.map(cartaoDaVenda),
          ]
        : [el('p', { className: 'adm-vazio', textContent: 'Nenhuma venda registrada. Registre abaixo e o cliente vai para a coluna “Vendido”.' })]),
    );
  }

  function cartaoDaVenda(v) {
    const hoje = hojeSP();
    const itens = v.parcelas.map((p) => {
      const s = situacaoDaParcela(p, hoje);
      const caixa = el('input', { type: 'checkbox', checked: !!p.pagoEm, 'aria-label': `Parcela ${p.numero} paga` });
      caixa.addEventListener('change', () => {
        caixa.disabled = true;
        chamar(`/admin/crm/parcelas/${encodeURIComponent(p.id)}/pagamento`, { metodo: 'POST', corpo: { pago: caixa.checked } })
          .then((r) => {
            lista = lista.map((x) => (x.id === r.venda.id ? r.venda : x));
            pintar();
          })
          .catch((err) => {
            caixa.checked = !caixa.checked;
            caixa.disabled = false;
            if (!ctx.aoSessaoExpirar(err)) erroLista.textContent = textoDoErro(err);
          });
      });
      return el(
        'li',
        { className: 'crm-parcela' },
        el('label', { className: 'crm-parcela__marca' }, caixa, el('span', { textContent: `${p.numero}ª · vence ${dataCalendario(p.vencimento)}` })),
        el('strong', { textContent: formatarReais(p.valorCentavos) }),
        el('span', { className: `adm-chip ${s.classe}`, textContent: s.texto }),
      );
    });
    const cab = el(
      'div',
      { className: 'crm-venda__cab' },
      el('div', {}, el('strong', { className: 'crm-venda__valor', textContent: formatarReais(v.valorCentavos) }), el('p', { className: 'adm-pequeno', textContent: `${v.descricao ? `${v.descricao} · ` : ''}${rotuloForma(v.forma)} · ${v.parcelas.length === 1 ? 'à vista' : `${v.parcelas.length}x`} · vendido em ${dataCalendario(v.vendidoEm)}` })),
    );
    if (gestor) {
      const apagar = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini crm-perigo', type: 'button', textContent: 'Apagar venda' });
      apagar.addEventListener('click', async () => {
        if (!(await confirmar({ titulo: 'Apagar esta venda?', texto: `${formatarReais(v.valorCentavos)} · ${rotuloForma(v.forma)}. As parcelas também serão apagadas e os totais do CRM mudam.`, ok: 'Apagar venda', perigo: true }))) return;
        try {
          await chamar(`/admin/crm/vendas/${encodeURIComponent(v.id)}`, { metodo: 'DELETE' });
          lista = lista.filter((x) => x.id !== v.id);
          pintar();
        } catch (err) {
          ctx.falha(err);
        }
      });
      cab.append(apagar);
    }
    return el('article', { className: 'crm-venda' }, cab, el('ul', { className: 'crm-parcelas' }, ...itens));
  }

  /* ───────── nova venda ───────── */
  const descricao = el('input', { type: 'text', maxLength: 120, autocomplete: 'off', placeholder: 'Ex.: Site + 3 meses de tráfego (opcional)' });
  const valor = el('input', { type: 'text', inputMode: 'decimal', autocomplete: 'off', placeholder: 'R$ 0,00' });
  const forma = el('select', { className: 'adm-select' }, ...FORMAS_PAGAMENTO.map((f) => el('option', { value: f.id, textContent: f.rotulo })));
  const vendidoEm = el('input', { type: 'date', value: hojeSP(), max: hojeSP() });
  const quantidade = el('input', { type: 'number', min: 1, max: MAX_PARCELAS_TELA, step: 1, value: 1, inputMode: 'numeric' });
  const primeira = el('input', { type: 'date', value: hojeSP() });
  const linhas = el('ul', { className: 'crm-parcelas crm-parcelas--edicao' });
  const soma = el('p', { className: 'adm-pequeno crm-soma', role: 'status' });
  const jaPago = el('input', { type: 'checkbox' });
  const erro = el('p', { className: 'adm-erro', role: 'alert' });
  const salvar = el('button', { className: 'adm-btn adm-btn--laranja', type: 'submit', textContent: 'Registrar venda' });
  let campos = []; // [{valor, data}] das parcelas na tela

  const centavosDoValor = () => lerReais(valor.value);
  const qtd = () => Math.min(MAX_PARCELAS_TELA, Math.max(1, Math.trunc(Number(quantidade.value) || 1)));

  /** Recalcula as parcelas sugeridas (valores iguais, vencimentos mensais). A pessoa pode editar cada uma depois. */
  function sugerir() {
    const total = centavosDoValor();
    const dataBase = primeira.value || hojeSP();
    const n = qtd();
    if (!total || total < n) {
      campos = [];
      linhas.replaceChildren();
      soma.textContent = total && total < n ? 'O valor é pequeno demais para tantas parcelas.' : '';
      return;
    }
    campos = gerarParcelas(total, n, dataBase).map((p, i) => {
      const v = el('input', { type: 'text', inputMode: 'decimal', value: (p.valorCentavos / 100).toFixed(2).replace('.', ','), 'aria-label': `Valor da parcela ${i + 1}`, autocomplete: 'off' });
      const d = el('input', { type: 'date', value: p.vencimento, 'aria-label': `Vencimento da parcela ${i + 1}` });
      v.addEventListener('input', conferirSoma);
      return { v, d };
    });
    linhas.replaceChildren(...campos.map((c, i) => el('li', { className: 'crm-parcela crm-parcela--edicao' }, el('span', { className: 'crm-parcela__n', textContent: `${i + 1}ª` }), c.v, c.d)));
    conferirSoma();
  }

  function conferirSoma() {
    const total = centavosDoValor();
    if (!campos.length || !total) return (soma.textContent = '');
    const partes = campos.map((c) => lerReais(c.v.value));
    if (partes.some((p) => p === null)) return (soma.textContent = 'Há uma parcela com valor inválido.');
    const s = partes.reduce((a, b) => a + b, 0);
    soma.textContent = s === total ? `Soma das parcelas: ${formatarReais(s)} ✓` : `Soma das parcelas: ${formatarReais(s)} · ${s > total ? 'passou' : 'falta'} ${formatarReais(Math.abs(total - s))} para fechar ${formatarReais(total)}`;
    soma.classList.toggle('crm-soma--erro', s !== total);
  }

  for (const c of [valor, quantidade, primeira]) c.addEventListener('input', sugerir);
  forma.addEventListener('change', () => {
    // à vista (Pix, débito, dinheiro, transferência) normalmente é 1 parcela; parcelado a pessoa escolhe a quantidade
    if (['cartao-debito', 'dinheiro'].includes(forma.value) && qtd() > 1) {
      quantidade.value = 1;
      sugerir();
    }
  });

  const form = el(
    'form',
    { className: 'crm-venda-form', noValidate: true },
    el('h3', { className: 'crm-sub', textContent: 'Registrar venda' }),
    el('label', { className: 'adm-campo' }, el('span', { textContent: 'O que foi vendido (opcional)' }), descricao),
    el(
      'div',
      { className: 'crm-grade2' },
      el('label', { className: 'adm-campo' }, el('span', { textContent: 'Valor total (R$)' }), valor),
      el('label', { className: 'adm-campo' }, el('span', { textContent: 'Forma de pagamento' }), forma),
      el('label', { className: 'adm-campo' }, el('span', { textContent: 'Data da venda' }), vendidoEm),
      el('label', { className: 'adm-campo' }, el('span', { textContent: 'Nº de parcelas' }), quantidade),
      el('label', { className: 'adm-campo' }, el('span', { textContent: 'Vencimento da 1ª parcela' }), primeira),
    ),
    el('p', { className: 'adm-pequeno', textContent: 'Parcelado no Pix com datas combinadas? Escolha o número de parcelas e ajuste a data de cada uma abaixo.' }),
    linhas,
    soma,
    el('label', { className: 'adm-check' }, jaPago, el('span', { textContent: 'A 1ª parcela já foi paga' })),
    erro,
    salvar,
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    comTrava(salvar, async () => {
      erro.textContent = '';
      const total = centavosDoValor();
      if (!total || total < 1) return (erro.textContent = 'Informe o valor total da venda (ex.: 2.500,00).');
      if (total > LIMITES_VENDA.maxCentavos) return (erro.textContent = 'Valor alto demais.');
      if (!campos.length) sugerir();
      const parcelas = [];
      for (const c of campos) {
        const centavos = lerReais(c.v.value);
        if (!centavos || !c.d.value) return (erro.textContent = 'Confira o valor e a data de cada parcela.');
        parcelas.push({ valorCentavos: centavos, vencimento: c.d.value });
      }
      if (!parcelas.length) return (erro.textContent = 'Informe o valor e o número de parcelas.');
      const s = parcelas.reduce((a, p) => a + p.valorCentavos, 0);
      if (s !== total) return (erro.textContent = `A soma das parcelas (${formatarReais(s)}) precisa ser igual ao valor da venda (${formatarReais(total)}).`);
      try {
        const r = await chamar(`/admin/crm/leads/${encodeURIComponent(leadId)}/vendas`, {
          metodo: 'POST',
          corpo: { descricao: descricao.value, valorCentavos: total, forma: forma.value, vendidoEm: vendidoEm.value || undefined, parcelas },
        });
        let venda = r.venda;
        if (jaPago.checked) {
          try {
            venda = (await chamar(`/admin/crm/parcelas/${encodeURIComponent(venda.parcelas[0].id)}/pagamento`, { metodo: 'POST', corpo: { pago: true } })).venda;
          } catch {
            avisar('Venda registrada, mas não consegui marcar a 1ª parcela como paga. Marque na lista.', 'erro');
          }
        }
        lista = [venda, ...lista];
        descricao.value = '';
        valor.value = '';
        quantidade.value = 1;
        jaPago.checked = false;
        campos = [];
        linhas.replaceChildren();
        soma.textContent = '';
        pintar();
        avisar(r.movidoParaVendido ? 'Venda registrada. O cliente foi para “Vendido”.' : 'Venda registrada.');
        aoVender?.(r.movidoParaVendido);
      } catch (err) {
        if (!ctx.aoSessaoExpirar(err)) erro.textContent = textoDoErro(err);
      }
    });
  });

  pintar();
  return el('div', { className: 'crm-painel' }, area, erroLista, form);
}
