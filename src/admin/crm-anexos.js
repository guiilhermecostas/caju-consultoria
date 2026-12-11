// Arquivos do cliente (contrato, comprovante, print, briefing…). O envio vai em JSON com o arquivo em base64; o servidor confere
// extensão, conteúdo e tamanho (nunca confie só no que o navegador diz). O download sai como anexo: nada roda dentro do painel.
import { podeGerirEquipe } from '../../shared/acesso.js';
import { chamar } from '../lib/http.js';
import { el } from './dom.js';
import { avisar, comTrava, confirmar, dataHora, tamanhoLegivel, textoDoErro } from './ui.js';

const LIMITE = 5 * 1024 * 1024;
const MAX_ARQUIVOS = 15;
const ACEITOS = '.pdf,.png,.jpg,.jpeg,.gif,.webp,.txt,.csv,.docx,.xlsx,.pptx,.doc,.xls,.ppt';
const EH_IMAGEM = (tipo) => /^image\/(png|jpeg|gif|webp)$/.test(tipo);
const MINIATURA_ATE = 1024 * 1024; // só baixa miniatura de imagem pequena (o arquivo vem inteiro do servidor)

const lerBase64 = (arquivo) =>
  new Promise((ok, falhou) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(',')[1] ?? '');
    r.onerror = () => falhou(r.error);
    r.readAsDataURL(arquivo);
  });

export function painelAnexos({ leadId, arquivos, ctx, contar }) {
  let lista = [...arquivos];
  const gestor = podeGerirEquipe(ctx.usuario);
  const ul = el('ul', { className: 'crm-arquivos' });
  const erro = el('p', { className: 'adm-erro', role: 'alert' });
  const entrada = el('input', { type: 'file', multiple: true, accept: ACEITOS, className: 'crm-oculto', tabIndex: -1 });
  const enviar = el('button', { className: 'adm-btn adm-btn--laranja adm-btn--mini', type: 'button', textContent: 'Anexar arquivo' });

  function pintar() {
    contar(lista.length);
    ul.replaceChildren(
      ...(lista.length ? lista.map(item) : [el('li', { className: 'adm-vazio', textContent: 'Nenhum arquivo ainda. Guarde aqui contratos, comprovantes, prints e briefings.' })]),
    );
  }

  function item(a) {
    const url = `/api/admin/crm/arquivos/${encodeURIComponent(a.id)}`;
    const mini = EH_IMAGEM(a.tipo) && a.tamanho <= MINIATURA_ATE
      ? el('img', { className: 'crm-arquivo__mini', src: url, alt: '', loading: 'lazy', width: 48, height: 48 })
      : el('span', { className: 'crm-arquivo__ext', textContent: (a.nome.split('.').pop() ?? '').slice(0, 4).toUpperCase() || 'ARQ', 'aria-hidden': 'true' });
    const baixar = el('a', { className: 'adm-btn adm-btn--fantasma adm-btn--mini', href: url, download: a.nome, rel: 'noopener', textContent: 'Baixar' });
    const acoes = el('div', { className: 'adm-linha' }, baixar);
    if (a.enviadoPor === ctx.usuario.email || gestor) {
      const apagar = el('button', { className: 'adm-btn adm-btn--fantasma adm-btn--mini crm-perigo', type: 'button', textContent: 'Apagar' });
      apagar.addEventListener('click', async () => {
        if (!(await confirmar({ titulo: 'Apagar este arquivo?', texto: a.nome, ok: 'Apagar', perigo: true }))) return;
        try {
          await chamar(`/admin/crm/arquivos/${encodeURIComponent(a.id)}`, { metodo: 'DELETE' });
          lista = lista.filter((x) => x.id !== a.id);
          pintar();
        } catch (err) {
          ctx.falha(err);
        }
      });
      acoes.append(apagar);
    }
    return el('li', { className: 'crm-arquivo' }, mini, el('div', { className: 'crm-arquivo__info' }, el('strong', { textContent: a.nome }), el('span', { className: 'adm-pequeno', textContent: `${tamanhoLegivel(a.tamanho)} · ${dataHora(a.criadoEm)}` })), acoes);
  }

  async function subir(arquivos) {
    erro.textContent = '';
    for (const f of arquivos) {
      if (lista.length >= MAX_ARQUIVOS) {
        erro.textContent = `Cada cliente aceita até ${MAX_ARQUIVOS} arquivos. Apague algum para anexar outro.`;
        break;
      }
      if (f.size === 0) {
        erro.textContent = `“${f.name}” está vazio.`;
        continue;
      }
      if (f.size > LIMITE) {
        erro.textContent = `“${f.name}” tem ${tamanhoLegivel(f.size)}: o limite é 5 MB por arquivo.`;
        continue;
      }
      try {
        const conteudo = await lerBase64(f);
        const r = await chamar(`/admin/crm/leads/${encodeURIComponent(leadId)}/arquivos`, { metodo: 'POST', corpo: { nome: f.name, conteudo }, tempoMs: 60_000 });
        lista = [r.arquivo, ...lista];
        pintar();
        avisar(`“${r.arquivo.nome}” anexado.`);
      } catch (err) {
        if (ctx.aoSessaoExpirar(err)) return;
        erro.textContent = `“${f.name}”: ${textoDoErro(err)}`;
      }
    }
  }

  enviar.addEventListener('click', () => entrada.click());
  entrada.addEventListener('change', () => {
    const escolhidos = [...entrada.files];
    entrada.value = '';
    if (escolhidos.length) comTrava(enviar, () => subir(escolhidos));
  });

  pintar();
  return el(
    'div',
    { className: 'crm-painel' },
    el('div', { className: 'crm-painel__topo' }, el('p', { className: 'adm-pequeno', textContent: 'PDF, imagem (PNG, JPG, GIF, WebP), Word, Excel, PowerPoint, TXT ou CSV · até 5 MB cada · até 15 por cliente' }), enviar, entrada),
    erro,
    ul,
  );
}
