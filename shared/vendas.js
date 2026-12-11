// Vendas do CRM: formas de pagamento, dinheiro em centavos (sempre inteiro, nunca decimal) e parcelas com data fixa.
// Fonte única para front e servidor.

export const FORMAS_PAGAMENTO = Object.freeze([
  { id: 'pix', rotulo: 'Pix' },
  { id: 'cartao-credito', rotulo: 'Cartão de crédito' },
  { id: 'cartao-debito', rotulo: 'Cartão de débito' },
  { id: 'boleto', rotulo: 'Boleto' },
  { id: 'transferencia', rotulo: 'Transferência' },
  { id: 'dinheiro', rotulo: 'Dinheiro' },
  { id: 'outro', rotulo: 'Outro' },
]);
export const IDS_FORMAS = Object.freeze(FORMAS_PAGAMENTO.map((f) => f.id));
export const rotuloForma = (id) => FORMAS_PAGAMENTO.find((f) => f.id === id)?.rotulo ?? id;
export const LIMITES_VENDA = Object.freeze({ maxCentavos: 100_000_000_000, maxParcelas: 60, maxVendasPorLead: 20 });

/** "1.500,00" · "1500" · "R$ 1.500,5" · "1500.50" → centavos (150000). Texto inválido ou com 3+ casas decimais → null. */
export function lerReais(texto) {
  let t = String(texto ?? '').replace(/R\$/gi, '').replace(/\s/g, '');
  if (!/^\d[\d.,]*$/.test(t)) return null;
  let inteiro;
  let decimal = '';
  if (t.includes(',')) {
    const partes = t.split(',');
    if (partes.length !== 2) return null;
    inteiro = partes[0].replace(/\./g, '');
    decimal = partes[1];
    if (partes[0].includes('.') && !/^\d{1,3}(\.\d{3})+$/.test(partes[0])) return null;
  } else if (/^\d+\.\d{1,2}$/.test(t)) {
    [inteiro, decimal] = t.split('.'); // "1500.50": ponto como decimal
  } else if (/^\d{1,3}(\.\d{3})+$/.test(t) || /^\d+$/.test(t)) {
    inteiro = t.replace(/\./g, ''); // "1.500": ponto como milhar
  } else {
    return null;
  }
  if (!/^\d*$/.test(decimal) || decimal.length > 2) return null;
  const centavos = Number(inteiro) * 100 + Number(decimal.padEnd(2, '0') || 0);
  return Number.isSafeInteger(centavos) && centavos >= 0 ? centavos : null;
}

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const formatarReais = (centavos) => brl.format((Number(centavos) || 0) / 100).replace(/ /g, ' ');

const dois = (n) => String(n).padStart(2, '0');

/** 'AAAA-MM-DD' + n meses, sem passar do fim do mês (31/01 + 1 mês = 28/02). */
export function somarMeses(data, n) {
  const [a, m, d] = data.split('-').map(Number);
  const total = a * 12 + (m - 1) + n;
  const ano = Math.floor(total / 12);
  const mes = (total % 12) + 1;
  const ultimo = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  return `${ano}-${dois(mes)}-${dois(Math.min(d, ultimo))}`;
}

/** Divide em centavos exatos: a soma das partes é SEMPRE o total (os centavos que sobram vão para as primeiras). */
export function dividirCentavos(total, partes) {
  const base = Math.floor(total / partes);
  const resto = total - base * partes;
  return Array.from({ length: partes }, (_, i) => base + (i < resto ? 1 : 0));
}

/** Sugestão de parcelas: valores iguais e vencimentos mensais a partir do primeiro (editáveis na tela). */
export function gerarParcelas(totalCentavos, quantidade, primeiroVencimento) {
  return dividirCentavos(totalCentavos, quantidade).map((valorCentavos, i) => ({ valorCentavos, vencimento: somarMeses(primeiroVencimento, i) }));
}

/**
 * Números para a visão geral. `hoje` = 'AAAA-MM-DD' (São Paulo). Parcela paga conta como recebida;
 * não paga com vencimento antes de hoje conta como atrasada.
 */
export function resumirVendas(vendas, hoje) {
  const r = { vendas: 0, vendidoCentavos: 0, recebidoCentavos: 0, aReceberCentavos: 0, atrasadoCentavos: 0, porForma: {} };
  for (const v of vendas) {
    r.vendas += 1;
    r.vendidoCentavos += v.valor_centavos;
    const f = (r.porForma[v.forma] ??= { vendas: 0, centavos: 0 });
    f.vendas += 1;
    f.centavos += v.valor_centavos;
    for (const p of v.parcelas) {
      if (p.pago_em) r.recebidoCentavos += p.valor_centavos;
      else {
        r.aReceberCentavos += p.valor_centavos;
        if (p.vencimento < hoje) r.atrasadoCentavos += p.valor_centavos;
      }
    }
  }
  return r;
}
