// Aviso na tela, em TODAS as áreas, quando chega a hora de ligar para um cliente que pediu retorno (CRM → Retornos).
// Consulta o servidor a cada 45 s (só com a aba visível) e ao voltar para a aba; o servidor decide o que está "devido" (faltam até 5 min
// ou já passou) e só devolve os retornos DESTA pessoa. Só existe para quem tem a área CRM. Nome do cliente e observação: textContent.
// O botão "Ligar agora" usa o mesmo caminho do cartão do cliente (o servidor escolhe o telefone do cadastro).
import { podeAcessar } from '../../shared/acesso.js';
import { rotuloQuando } from '../../shared/retornos.js';
import { chamar } from '../lib/http.js';
import { el } from './dom.js';
import { ligarParaCliente, motivoSemLigacaoDoCliente } from './ligacao-cliente.js';
import { avisar, comTrava, textoDoErro } from './ui.js';
import './retornos-aviso.css';

const ATUALIZA_A_CADA_MS = 45_000;
const ADIAR_MS = 10 * 60_000;
const maiuscula = (t) => t.charAt(0).toUpperCase() + t.slice(1);

export function criarAvisoRetornos({ raiz, usuario, aoSessaoExpirar, ligacao, irPara = () => {} }) {
  const ativo = podeAcessar(usuario, 'crm');
  const tituloOriginal = document.title;
  let devidos = [];
  let agoraServidor = { iso: null, em: 0 }; // última hora que o servidor informou + quando chegou (o relógio do aparelho pode estar errado)
  const adiados = new Map(); // id do retorno → instante (ms) até quando fica escondido
  let timer = null;
  let rodada = 0;
  let ligado = false;
  let assinatura = '';

  const agoraIso = () => (agoraServidor.iso ? new Date(Date.parse(agoraServidor.iso) + (Date.now() - agoraServidor.em)).toISOString() : new Date().toISOString());
  const visiveis = () => devidos.filter((r) => (adiados.get(r.id) ?? 0) <= Date.now());

  function desenhar() {
    const lista = visiveis();
    const ass = lista.map((r) => `${r.id}:${r.quando}`).join('|');
    document.title = lista.length ? `⏰ Hora de ligar · ${tituloOriginal}` : tituloOriginal;
    raiz.hidden = lista.length === 0;
    if (!lista.length) {
      assinatura = '';
      return raiz.replaceChildren();
    }
    if (ass === assinatura) return; // nada mudou: não refaz a tela (o foco e o clique do usuário ficam onde estão)
    assinatura = ass;
    const r = lista[0];
    const atrasado = ['atrasado', 'perdido', 'sumiu'].includes(r.situacao);
    const botao = (rotulo, classe, rastro, acao) => {
      const b = el('button', { className: `adm-btn adm-btn--mini adm-btn--ligar ${classe}`.trim(), type: 'button', textContent: rotulo, 'data-rastro': rastro });
      b.addEventListener('click', () => comTrava(b, acao));
      return b;
    };
    const ligar = botao('Ligar agora', 'adm-btn--laranja', 'Ligar pelo aviso de retorno', () => ligarParaCliente({ ligacao, cliente: () => r.cliente, aoFim: () => atualizar() })());
    const motivo = motivoSemLigacaoDoCliente(r.cliente);
    ligar.setAttribute('aria-disabled', motivo ? 'true' : 'false');
    ligar.title = motivo ?? 'Ligar para este cliente pelo painel';
    const feito = botao('Já liguei', 'adm-btn--fantasma', 'Concluir retorno pelo aviso', async () => {
      try {
        await chamar(`/admin/crm/retornos/${encodeURIComponent(r.id)}/concluir`, { metodo: 'POST', corpo: { feito: true } });
        avisar('Retorno concluído.');
        devidos = devidos.filter((x) => x.id !== r.id);
        desenhar();
      } catch (err) {
        if (!aoSessaoExpirar(err)) avisar(textoDoErro(err), 'erro');
      }
    });
    const ver = botao('Ver cliente', 'adm-btn--fantasma', 'Abrir cliente pelo aviso de retorno', async () => irPara('crm', { lead: r.cliente.id }));
    const depois = botao('Depois', 'adm-btn--fantasma', 'Adiar aviso de retorno', async () => {
      adiados.set(r.id, Date.now() + ADIAR_MS);
      desenhar();
      avisar('Aviso adiado por 10 minutos.');
    });
    const mais = lista.length - 1;
    raiz.replaceChildren(
      el(
        'div',
        { className: 'adm-aviso-ret__texto' },
        el('strong', { className: 'adm-aviso-ret__titulo', textContent: `${atrasado ? 'Retorno atrasado' : 'Hora de ligar'}: ${r.cliente.nome}` }),
        el('span', { className: 'adm-aviso-ret__quando', textContent: `${maiuscula(rotuloQuando(r.quando, agoraIso()))} · ${r.responsavel.nome}${mais ? ` · e mais ${mais}` : ''}` }),
        ...(r.nota ? [el('span', { className: 'adm-aviso-ret__nota', textContent: r.nota })] : []),
      ),
      el('div', { className: 'adm-aviso-ret__acoes' }, ligar, feito, ver, depois),
    );
  }

  async function atualizar() {
    if (!ligado) return;
    const minha = ++rodada;
    try {
      const r = await chamar('/admin/crm/retornos/devidos', { tempoMs: 10_000 });
      if (minha !== rodada || !ligado) return;
      agoraServidor = { iso: r.agora, em: Date.now() };
      devidos = r.retornos;
      const ids = new Set(devidos.map((x) => x.id));
      for (const id of adiados.keys()) if (!ids.has(id)) adiados.delete(id); // concluído/cancelado em outro lugar: esquece
      desenhar();
    } catch (err) {
      aoSessaoExpirar(err); // outro erro (rede, servidor): mantém o que já está na tela
    }
  }

  const aoVoltar = () => {
    if (document.visibilityState === 'visible') {
      atualizar();
      desenhar(); // o adiamento pode ter vencido enquanto a aba estava escondida
    }
  };

  return {
    iniciar() {
      if (ligado || !ativo) return;
      ligado = true;
      atualizar();
      timer = setInterval(() => {
        if (document.visibilityState === 'visible') {
          atualizar();
          desenhar();
        }
      }, ATUALIZA_A_CADA_MS);
      document.addEventListener('visibilitychange', aoVoltar);
    },
    atualizar,
    parar() {
      ligado = false;
      rodada += 1;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', aoVoltar);
      devidos = [];
      adiados.clear();
      assinatura = '';
      document.title = tituloOriginal;
      raiz.hidden = true;
      raiz.replaceChildren();
    },
  };
}
