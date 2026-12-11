// Peças das metas usadas pela aba Metas e pela faixa fixa do topo: barra de andamento e o diálogo com os detalhes da meta.
// Título, descrição, nicho e região foram escritos por pessoas da equipe: sempre por textContent.
import { podeGerirEquipe } from '../../shared/acesso.js';
import { LIMITES_META, ROTULO_STATUS_META } from '../../shared/metas.js';
import { ErroApi, chamar } from '../lib/http.js';
import { el } from './dom.js';
import { avisar, comTrava, confirmar, dataCalendario, textoDoErro } from './ui.js';

const CHIP_STATUS = { ativa: 'adm-chip--marca', agendada: '', concluida: 'adm-chip--ok', vencida: 'adm-chip--perigo', cancelada: '' };
const diaMes = (d) => (d ? `${d.slice(8)}/${d.slice(5, 7)}` : '');

/** "3 de 10 contatos" */
export const textoAndamento = (m) => `${m.progresso} de ${m.alvo} ${m.unidade}`;

/** Quando a meta vale: "hoje (10/12)" ou "10/12 a 15/12". */
export function periodoDaMeta(m, hoje = null) {
  if (m.inicio === m.prazo) return hoje === m.prazo ? `hoje (${diaMes(m.prazo)})` : diaMes(m.prazo);
  return `${diaMes(m.inicio)} a ${diaMes(m.prazo)}`;
}

/** Barra de andamento acessível (role=progressbar). */
export function barraDaMeta(m) {
  const b = el('span', { className: `adm-meta-barra adm-meta-barra--${m.status}`, role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(m.percentual), 'aria-label': `Andamento: ${textoAndamento(m)}` });
  const cheio = el('span', { className: 'adm-meta-barra__cheio' });
  cheio.style.width = `${m.percentual}%`;
  b.append(cheio);
  return b;
}

export const seloDoStatus = (m) => el('span', { className: `adm-chip ${CHIP_STATUS[m.status] ?? ''}`, textContent: ROTULO_STATUS_META[m.status] ?? m.status });

/**
 * Detalhes da meta num diálogo. `ctx`: { usuario, aoSessaoExpirar, aoMudou(), aoEditar?(meta), irPara?(secao) }.
 * Quem pode marcar andamento (meta manual): a própria pessoa e o gestor. Editar, cancelar e apagar: só o gestor.
 */
export function abrirDetalheMeta(ctx, meta) {
  let atual = meta;
  const gestor = podeGerirEquipe(ctx.usuario);
  const d = el('dialog', { className: 'adm-dialogo adm-dialogo--largo adm-meta-dialogo' });
  d.setAttribute('aria-labelledby', 'meta-titulo');
  const corpo = el('div', { className: 'adm-meta-det' });
  d.append(corpo);
  document.body.append(d);
  d.addEventListener('close', () => d.remove());

  const falha = (err) => {
    if (err instanceof ErroApi && err.status === 404) {
      d.close();
      ctx.aoMudou?.();
      return avisar('Esta meta não existe mais.', 'erro');
    }
    if (!ctx.aoSessaoExpirar(err)) avisar(textoDoErro(err), 'erro');
  };

  async function enviarProgresso(corpoReq) {
    try {
      atual = (await chamar(`/admin/metas/${encodeURIComponent(atual.id)}/progresso`, { metodo: 'POST', corpo: corpoReq })).meta;
      desenhar();
      ctx.aoMudou?.();
    } catch (err) {
      falha(err);
    }
  }

  const linha = (rotulo, valor) => (valor ? [el('dt', { textContent: rotulo }), el('dd', { textContent: valor })] : []);

  function desenhar() {
    const m = atual;
    const podeMarcar = !m.automatica && (gestor || m.responsavel.email === ctx.usuario.email) && m.status !== 'cancelada';
    const botoes = [];

    if (podeMarcar) {
      const menos = el('button', { className: 'adm-btn adm-btn--fantasma adm-meta-det__passo', type: 'button', textContent: '− 1', title: 'Tirar 1' });
      const mais = el('button', { className: 'adm-btn adm-btn--laranja adm-meta-det__passo', type: 'button', textContent: '+ 1', title: 'Marcar mais 1' });
      menos.disabled = m.progresso <= 0;
      menos.addEventListener('click', () => comTrava(menos, () => enviarProgresso({ incremento: -1 })));
      mais.addEventListener('click', () => comTrava(mais, () => enviarProgresso({ incremento: 1 })));
      const total = el('input', { type: 'number', inputMode: 'numeric', min: 0, max: LIMITES_META.alvoMax, step: 1, value: m.progresso, 'aria-label': 'Total feito' });
      const definir = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Definir total' });
      definir.addEventListener('click', () => {
        const n = Number(total.value);
        if (!Number.isInteger(n) || n < 0) return avisar('Digite um número inteiro, de zero para cima.', 'erro');
        comTrava(definir, () => enviarProgresso({ valor: n }));
      });
      botoes.push(
        el('div', { className: 'adm-meta-det__marcar' }, el('div', { className: 'adm-linha' }, menos, mais), el('div', { className: 'adm-meta-det__total' }, el('label', { className: 'adm-campo' }, el('span', { textContent: 'Total feito' }), total), definir)),
      );
    }

    const acoes = [];
    if (gestor) {
      if (ctx.aoEditar) {
        const editar = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Editar' });
        editar.addEventListener('click', () => {
          d.close();
          ctx.aoEditar(m);
        });
        const cancelar = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: m.status === 'cancelada' ? 'Reabrir' : 'Cancelar meta' });
        cancelar.addEventListener('click', async () => {
          if (m.status !== 'cancelada' && !(await confirmar({ titulo: 'Cancelar esta meta?', texto: 'Ela some do painel de quem recebeu. Você pode reabrir depois.', ok: 'Cancelar meta', perigo: true }))) return;
          comTrava(cancelar, async () => {
            try {
              await chamar(`/admin/metas/${encodeURIComponent(m.id)}`, { metodo: 'PATCH', corpo: { cancelada: m.status !== 'cancelada' } });
              d.close();
              ctx.aoMudou?.();
            } catch (err) {
              falha(err);
            }
          });
        });
        const apagar = el('button', { className: 'adm-btn adm-btn--perigo adm-btn--fantasma', type: 'button', textContent: 'Apagar' });
        apagar.addEventListener('click', async () => {
          if (!(await confirmar({ titulo: 'Apagar esta meta?', texto: 'Isso não dá para desfazer. Para só tirar da tela de quem recebeu, use "Cancelar meta".', ok: 'Apagar', perigo: true }))) return;
          try {
            await chamar(`/admin/metas/${encodeURIComponent(m.id)}`, { metodo: 'DELETE' });
            d.close();
            avisar('Meta apagada.');
            ctx.aoMudou?.();
          } catch (err) {
            falha(err);
          }
        });
        acoes.push(editar, cancelar, apagar);
      } else if (ctx.irPara) {
        const gerir = el('button', { className: 'adm-btn adm-btn--fantasma', type: 'button', textContent: 'Gerenciar em Metas' });
        gerir.addEventListener('click', () => {
          d.close();
          ctx.irPara('metas');
        });
        acoes.push(gerir);
      }
    }
    const fechar = el('button', { className: 'adm-btn', type: 'button', textContent: 'Fechar' });
    fechar.addEventListener('click', () => d.close());

    corpo.replaceChildren(
      el('h2', { id: 'meta-titulo', textContent: m.titulo }),
      el('div', { className: 'adm-linha' }, seloDoStatus(m), el('span', { className: 'adm-chip', textContent: m.automatica ? `Conta sozinha · ${m.tipoRotulo}` : 'Você marca o andamento' })),
      el('div', { className: 'adm-meta-det__andamento' }, el('strong', { textContent: textoAndamento(m) }), el('span', { className: 'adm-pequeno', textContent: `${m.percentual}%` })),
      barraDaMeta(m),
      ...(m.descricao ? [el('p', { className: 'adm-meta-det__desc', textContent: m.descricao })] : []),
      el('dl', { className: 'adm-meta-det__lista' }, ...linha('Responsável', m.responsavel.nome), ...linha('Período', `${dataCalendario(m.inicio)} a ${dataCalendario(m.prazo)}`), ...linha('Nicho', m.nicho), ...linha('Região', m.regiao)),
      ...botoes,
      el('div', { className: 'adm-dialogo__acoes' }, ...acoes, fechar),
    );
  }

  desenhar();
  d.showModal();
  return d;
}
