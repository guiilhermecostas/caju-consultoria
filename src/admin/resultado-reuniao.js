// Resultado da reunião (aba Reuniões): depois que a reunião acontece, a equipe marca se HOUVE VENDA (serviço, valor, forma), se NÃO HOUVE
// (a SDR IA faz o follow-up pelo WhatsApp) ou se a venda está AGENDADA para fechar num dia combinado.
// O servidor decide tudo (quem pode, datas, valores, o que acontece no CRM); aqui só se coleta e se mostra o que ele devolve.
// Texto de terceiros (nome, empresa, motivo) entra SEMPRE por textContent.
import { LIMITES_RESULTADO, MOTIVOS_CLIENTE, NAO_INICIOU_FOLLOWUP, RESULTADOS, SERVICOS_VENDA, rotuloFollowup, rotuloMotivoCliente } from '../../shared/resultados.js';
import { FORMAS_PAGAMENTO, formatarReais, lerReais, rotuloForma } from '../../shared/vendas.js';
import { chamar } from '../lib/http.js';
import { el } from './dom.js';
import { avisar, comTrava, dataCalendario, dataHora, textoDoErro } from './ui.js';
import './resultado-reuniao.css';

const dois = (n) => String(n).padStart(2, '0');
const somarDias = (chave, n) => {
  const [a, m, d] = chave.split('-').map(Number);
  const t = new Date(Date.UTC(a, m - 1, d + n));
  return `${t.getUTCFullYear()}-${dois(t.getUTCMonth() + 1)}-${dois(t.getUTCDate())}`;
};
const OUTRO = 'Outro';
const SITUACAO_VENDA = { atrasada: 'Passou do dia', hoje: 'Hoje', futura: 'Agendada' };
const DICA = {
  vendeu: 'Registra a venda no CRM (com as parcelas) e leva o cliente para "Vendido". Depois de registrada, ela só se altera no CRM.',
  'nao-vendeu': 'O cliente vai para "Recuperação" e a SDR IA pode fazer o follow-up pelo WhatsApp, para entender o que pesou e tentar fechar.',
  'venda-agendada': 'Combinou de fechar numa data? No dia você recebe um aviso por e-mail e o cliente uma mensagem. Se o dia passar sem a venda, ela vira "Não vendeu".',
};

/** Resumo de uma linha do que foi registrado (cartão da reunião). */
export function resumoDoResultado(r) {
  if (!r) return '';
  const partes = [];
  if (r.servico) partes.push(r.servico);
  if (r.valorCentavos) partes.push(`${formatarReais(r.valorCentavos)}${r.parcelas > 1 ? ` em ${r.parcelas}x` : ''}${r.forma ? ` · ${rotuloForma(r.forma)}` : ''}`);
  if (r.resultado === 'venda-agendada' && r.fechamentoEm) partes.unshift(`fechar em ${dataCalendario(r.fechamentoEm)}`);
  if (r.resultado === 'nao-vendeu' && r.motivoCliente) partes.push(`o cliente disse: ${rotuloMotivoCliente(r.motivoCliente)}`);
  return partes.join(' · ');
}

/**
 * `hoje()` → 'AAAA-MM-DD' no relógio de São Paulo (só para limitar o calendário; o servidor confere de novo).
 * `aoSalvar()` recarrega a lista; `aoSessaoExpirar(err)` devolve true quando o erro foi sessão vencida.
 */
export function criarResultadoReuniao({ hoje, aoSalvar, aoSessaoExpirar }) {
  /** `a`: { id, nome, empresa, inicio, resultado? } (a reunião); `inicial`: resultado já escolhido (ex.: 'vendeu' ao fechar uma venda agendada). */
  function abrir(a, inicial = null) {
    const atual = a.resultado ?? null;
    let escolhido = inicial ?? atual?.resultado ?? null;
    const dia = hoje();

    const d = el('dialog', { className: 'adm-dialogo adm-dialogo--largo adm-resultado' });
    d.setAttribute('aria-labelledby', 'res-titulo');
    const campo = (rotulo, entrada, ajuda) => el('label', { className: 'adm-campo' }, el('span', { textContent: rotulo }), entrada, ...(ajuda ? [el('small', { className: 'adm-form-nota', textContent: ajuda })] : []));

    // 1. o que aconteceu
    const opcoes = Object.entries(RESULTADOS).map(([id, rotulo]) => {
      const b = el('button', { type: 'button', className: `adm-resultado__opcao adm-resultado__opcao--${id}`, textContent: rotulo });
      b.setAttribute('role', 'radio');
      b.addEventListener('click', () => escolher(id));
      return b;
    });
    const grupo = el('div', { className: 'adm-resultado__opcoes', role: 'radiogroup' }, ...opcoes);
    grupo.setAttribute('aria-label', 'O que aconteceu na reunião');
    const dica = el('p', { className: 'adm-form-nota adm-resultado__dica' });

    // 2. serviço, valor, forma (vendeu; opcionais na venda agendada)
    const servico = el('select', { className: 'adm-select', name: 'servico' }, el('option', { value: '', textContent: 'Escolha…' }), ...SERVICOS_VENDA.map((s) => el('option', { value: s, textContent: s })));
    const servicoOutro = el('input', { type: 'text', name: 'servico-outro', maxLength: LIMITES_RESULTADO.servico, autocomplete: 'off', placeholder: 'Qual serviço?' });
    const valor = el('input', { type: 'text', name: 'valor', inputMode: 'decimal', autocomplete: 'off', placeholder: 'Ex.: 2.500,00' });
    const forma = el('select', { className: 'adm-select', name: 'forma' }, ...FORMAS_PAGAMENTO.map((f) => el('option', { value: f.id, textContent: f.rotulo })));
    const parcelas = el('input', { type: 'number', name: 'parcelas', min: 1, max: LIMITES_RESULTADO.parcelasMax, step: 1, value: 1, inputMode: 'numeric' });
    const valorLido = el('small', { className: 'adm-form-nota adm-resultado__lido', 'aria-live': 'polite' });
    // 3. venda agendada
    const fechamento = el('input', { type: 'date', name: 'fechamento', min: dia, max: somarDias(dia, LIMITES_RESULTADO.diasAteFechar) });
    // 4. não vendeu
    const motivoCliente = el('select', { className: 'adm-select', name: 'motivo-cliente' }, el('option', { value: '', textContent: 'Ainda não sei' }), ...Object.entries(MOTIVOS_CLIENTE).map(([id, rotulo]) => el('option', { value: id, textContent: rotulo })));
    const followup = el('input', { type: 'checkbox', name: 'followup', checked: atual?.followupAuto ?? true });
    const caixaFollowup = el('label', { className: 'adm-check' }, followup, el('span', {}, 'SDR IA faz o follow-up pelo WhatsApp ', el('small', { textContent: 'Começa cerca de 2 h depois, só entre 8h e 20h, até 3 lembretes. Quem pedir para parar nunca mais é procurado.' })));
    const nota = el('textarea', { name: 'motivo', rows: 3, maxLength: LIMITES_RESULTADO.motivo, placeholder: 'Opcional: o que aconteceu, o que combinaram' });

    const blocoVenda = el('div', { className: 'adm-resultado__bloco' }, el('div', { className: 'crm-grade2' }, campo('Serviço vendido', servico), campo('Se for "Outro"', servicoOutro)), el('div', { className: 'crm-grade2' }, campo('Valor total (R$)', valor), campo('Forma de pagamento', forma)), campo('Nº de parcelas', parcelas), valorLido);
    const blocoAgendada = el('div', { className: 'adm-resultado__bloco' }, campo('Dia combinado para fechar', fechamento, `Até ${LIMITES_RESULTADO.diasAteFechar} dias à frente.`), el('p', { className: 'adm-form-nota', textContent: 'Se já souber, preencha o serviço e o valor abaixo (opcional).' }));
    const blocoNao = el('div', { className: 'adm-resultado__bloco' }, campo('O que pesou para o cliente (se ele já disse)', motivoCliente), caixaFollowup);

    const erro = el('p', { className: 'adm-erro', role: 'alert' });
    const salvar = el('button', { className: 'adm-btn adm-btn--laranja', type: 'submit', textContent: 'Salvar resultado' });
    const fechar = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Fechar' });
    fechar.addEventListener('click', () => d.close());

    const quando = dataHora(a.inicio);
    const form = el(
      'form',
      { className: 'adm-form-grade', noValidate: true },
      el('h2', { id: 'res-titulo', textContent: 'Resultado da reunião' }),
      el('p', { className: 'adm-sub' }, el('strong', { textContent: a.nome }), ` · ${a.empresa} · ${quando}`),
      grupo,
      dica,
      blocoVenda,
      blocoAgendada,
      blocoNao,
      campo('Anotação (opcional)', nota),
      erro,
      el('div', { className: 'adm-dialogo__acoes' }, fechar, salvar),
    );
    d.append(form);
    document.body.append(d);
    d.addEventListener('close', () => d.remove());

    // pré-preenche quando já existe resultado (ou veio de uma venda agendada)
    const base = atual ?? {};
    if (base.servico) {
      if (SERVICOS_VENDA.includes(base.servico)) servico.value = base.servico;
      else {
        servico.value = OUTRO;
        servicoOutro.value = base.servico;
      }
    }
    if (base.valorCentavos) valor.value = (base.valorCentavos / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (base.forma) forma.value = base.forma;
    if (base.parcelas) parcelas.value = base.parcelas;
    if (base.fechamentoEm) fechamento.value = base.fechamentoEm;
    if (base.motivoCliente) motivoCliente.value = base.motivoCliente;
    if (base.motivo) nota.value = base.motivo;

    function escolher(id) {
      escolhido = id;
      erro.textContent = '';
      for (const b of opcoes) b.setAttribute('aria-checked', String(b.classList.contains(`adm-resultado__opcao--${id}`)));
      blocoVenda.hidden = id === 'nao-vendeu';
      blocoAgendada.hidden = id !== 'venda-agendada';
      blocoNao.hidden = id !== 'nao-vendeu';
      dica.textContent = DICA[id] ?? '';
      salvar.textContent = id === 'vendeu' ? 'Registrar venda' : id === 'nao-vendeu' ? 'Registrar: não vendeu' : id === 'venda-agendada' ? 'Agendar a venda' : 'Salvar resultado';
    }
    const servicoFinal = () => (servico.value === OUTRO ? servicoOutro.value.trim() : servico.value);
    servico.addEventListener('change', () => {
      servicoOutro.disabled = servico.value !== OUTRO;
      if (servicoOutro.disabled) servicoOutro.value = '';
    });
    servicoOutro.disabled = servico.value !== OUTRO;
    valor.addEventListener('input', () => {
      const c = lerReais(valor.value);
      valorLido.textContent = !valor.value.trim() ? '' : c === null || c < 1 ? 'Não entendi o valor. Use algo como 2.500,00.' : `Valor lido: ${formatarReais(c)}${Number(parcelas.value) > 1 ? ` (${parcelas.value}x)` : ''}`;
    });
    parcelas.addEventListener('input', () => valor.dispatchEvent(new Event('input')));
    valor.dispatchEvent(new Event('input'));
    if (escolhido) escolher(escolhido);
    else {
      // ninguém escolhido ainda: nada marcado e nenhum formulário aberto (a pessoa decide primeiro o que aconteceu)
      for (const b of opcoes) b.setAttribute('aria-checked', 'false');
      blocoVenda.hidden = blocoAgendada.hidden = blocoNao.hidden = true;
      dica.textContent = 'Escolha o que aconteceu na reunião.';
    }

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      erro.textContent = '';
      if (!escolhido) return (erro.textContent = 'Escolha o que aconteceu: vendeu, não vendeu ou venda agendada.');
      const corpo = { resultado: escolhido };
      const texto = nota.value.trim();
      if (texto) corpo.motivo = texto;
      const centavos = lerReais(valor.value);
      if (escolhido === 'vendeu') {
        if (!servicoFinal()) return (erro.textContent = 'Diga qual serviço foi vendido.');
        if (centavos === null || centavos < 1) return (erro.textContent = 'Informe o valor da venda (ex.: 2.500,00).');
        const n = Number(parcelas.value);
        if (!Number.isInteger(n) || n < 1 || n > LIMITES_RESULTADO.parcelasMax) return (erro.textContent = `O número de parcelas vai de 1 a ${LIMITES_RESULTADO.parcelasMax}.`);
        Object.assign(corpo, { servico: servicoFinal(), valorCentavos: centavos, forma: forma.value, parcelas: n });
      } else if (escolhido === 'venda-agendada') {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(fechamento.value)) return (erro.textContent = 'Escolha o dia combinado para fechar.');
        corpo.fechamentoEm = fechamento.value;
        if (servicoFinal()) corpo.servico = servicoFinal();
        if (valor.value.trim()) {
          if (centavos === null || centavos < 1) return (erro.textContent = 'O valor não foi entendido (ex.: 2.500,00). Deixe em branco se ainda não souber.');
          corpo.valorCentavos = centavos;
        }
      } else {
        if (motivoCliente.value) corpo.motivoCliente = motivoCliente.value;
        corpo.followup = followup.checked;
      }
      comTrava(salvar, async () => {
        try {
          const r = await chamar(`/admin/agendamentos/${encodeURIComponent(a.id)}/resultado`, { metodo: 'PUT', corpo });
          d.close();
          if (escolhido === 'nao-vendeu') {
            const f = r.followup;
            if (!corpo.followup) avisar('Resultado salvo: não vendeu. O cliente foi para "Recuperação".');
            else if (f?.iniciado) avisar('Resultado salvo. A SDR IA vai mandar o follow-up pelo WhatsApp em cerca de 2 horas (entre 8h e 20h).');
            else if (f) avisar(`Resultado salvo, mas o follow-up não começou: ${NAO_INICIOU_FOLLOWUP[f.motivo] ?? 'motivo desconhecido'}`, 'erro');
            else avisar('Resultado salvo: não vendeu.');
          } else if (escolhido === 'vendeu') avisar('Venda registrada no CRM. O cliente agora está em "Vendido".');
          else avisar(`Venda agendada para ${dataCalendario(corpo.fechamentoEm)}. Você será avisado no dia.`);
          await aoSalvar();
        } catch (err) {
          if (aoSessaoExpirar(err)) return;
          erro.textContent = err.codigo === 'JA_VENDEU' ? 'Esta venda já foi registrada. Para mudar, use o CRM.' : textoDoErro(err);
        }
      });
    });

    d.showModal();
    (escolhido ? opcoes.find((b) => b.getAttribute('aria-checked') === 'true') : opcoes[0])?.focus();
  }

  /** Bloco do cartão da reunião: o que foi registrado + situação do follow-up + botão para registrar/alterar. `null` se não se aplica. */
  function blocoDoCartao(a) {
    const r = a.resultado;
    if (!r && !a.podeRegistrarResultado) return null;
    const bloco = el('div', { className: `adm-resultado-cartao${r ? ` adm-resultado-cartao--${r.resultado}` : ' adm-resultado-cartao--pendente'}` });
    const texto = el('div', { className: 'adm-resultado-cartao__texto' });
    if (r) {
      texto.append(el('strong', { textContent: RESULTADOS[r.resultado] ?? r.resultado }));
      const resumo = resumoDoResultado(r);
      if (resumo) texto.append(el('span', { textContent: resumo }));
      if (r.motivo) texto.append(el('small', { textContent: r.motivo }));
      if (a.followup) texto.append(el('small', { className: 'adm-resultado-cartao__fu', textContent: `SDR IA · ${rotuloFollowup(a.followup.estado, a.followup.motivoFim)}${a.followup.mensagens ? ` (${a.followup.mensagens} mensagem${a.followup.mensagens > 1 ? 's' : ''})` : ''}` }));
    } else {
      texto.append(el('strong', { textContent: 'Como foi a reunião?' }), el('span', { textContent: 'Marque se houve venda, se não houve ou se a venda está agendada.' }));
    }
    bloco.append(texto);
    if (a.podeRegistrarResultado && r?.resultado !== 'vendeu') {
      const b = el('button', { className: `adm-btn ${r ? 'adm-btn--fantasma' : 'adm-btn--laranja'} adm-btn--mini`, type: 'button', textContent: r ? 'Alterar resultado' : 'Marcar resultado' });
      b.addEventListener('click', () => abrir(a));
      bloco.append(b);
    }
    return bloco;
  }

  /** Aviso no topo: reuniões que já aconteceram e ainda não têm resultado. */
  function pintarPendentes(caixa, pendentes) {
    caixa.hidden = !pendentes.length;
    if (!pendentes.length) return caixa.replaceChildren();
    const lista = el('ul', { className: 'adm-resultado-painel__lista' });
    for (const p of pendentes.slice(0, 8)) {
      const b = el('button', { type: 'button', className: 'adm-btn adm-btn--mini adm-btn--fantasma' }, el('span', { textContent: `${p.nome} · ${dataHora(p.inicio)}` }));
      b.addEventListener('click', () => abrir(p));
      lista.append(el('li', {}, b));
    }
    caixa.replaceChildren(
      el('h2', { className: 'adm-resultado-painel__titulo', textContent: pendentes.length === 1 ? '1 reunião esperando o resultado' : `${pendentes.length} reuniões esperando o resultado` }),
      el('p', { className: 'adm-pequeno', textContent: 'Marque se houve venda. Sem isso, o time não acompanha o fechamento nem a SDR IA faz o follow-up.' }),
      lista,
      ...(pendentes.length > 8 ? [el('p', { className: 'adm-pequeno', textContent: `…e mais ${pendentes.length - 8}. Elas aparecem em "Passadas".` })] : []),
    );
  }

  /** "Vendas agendadas": quem combinou de fechar num dia, o mais próximo primeiro. */
  function pintarVendasAgendadas(caixa, vendas) {
    caixa.hidden = !vendas.length;
    if (!vendas.length) return caixa.replaceChildren();
    const itens = vendas.map((v) => {
      const a = { id: v.agendamentoId, nome: v.cliente.nome, empresa: v.cliente.empresa, inicio: v.reuniaoEm, resultado: v, podeRegistrarResultado: true };
      const fechou = el('button', { type: 'button', className: 'adm-btn adm-btn--laranja adm-btn--mini', textContent: 'Fechou a venda' });
      fechou.addEventListener('click', () => abrir(a, 'vendeu'));
      const mudar = el('button', { type: 'button', className: 'adm-btn adm-btn--fantasma adm-btn--mini', textContent: 'Alterar' });
      mudar.addEventListener('click', () => abrir(a));
      const zap = String(v.cliente.whatsapp ?? '').replace(/\D/g, '');
      return el(
        'li',
        { className: `adm-resultado-painel__venda adm-resultado-painel__venda--${v.situacao}` },
        el('div', { className: 'adm-resultado-painel__info' }, el('strong', { textContent: `${dataCalendario(v.fechamentoEm)} · ${v.cliente.nome}` }), el('span', { textContent: [v.cliente.empresa, resumoDoResultado({ ...v, resultado: 'x', fechamentoEm: null })].filter(Boolean).join(' · ') })),
        el('span', { className: `adm-selo adm-resultado-painel__situacao adm-resultado-painel__situacao--${v.situacao}`, textContent: SITUACAO_VENDA[v.situacao] ?? v.situacao }),
        el('div', { className: 'adm-resultado-painel__acoes' }, ...(zap ? [el('a', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', href: `https://wa.me/${zap}`, target: '_blank', rel: 'noopener noreferrer', textContent: 'WhatsApp' })] : []), mudar, fechou),
      );
    });
    caixa.replaceChildren(el('h2', { className: 'adm-resultado-painel__titulo', textContent: 'Vendas agendadas' }), el('ul', { className: 'adm-resultado-painel__lista adm-resultado-painel__lista--vendas' }, ...itens));
  }

  /** Busca os dois painéis do topo. Falha aqui nunca derruba a lista de reuniões. */
  async function carregarPaineis({ pendentes, vendas }) {
    try {
      const [p, v] = await Promise.all([chamar('/admin/resultados/pendentes'), chamar('/admin/resultados/vendas-agendadas')]);
      pintarPendentes(pendentes, p.pendentes);
      pintarVendasAgendadas(vendas, v.vendas);
    } catch (err) {
      aoSessaoExpirar(err);
    }
  }

  return { abrir, blocoDoCartao, carregarPaineis };
}
