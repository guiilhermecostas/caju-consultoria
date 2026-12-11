// Utilitários de DOM do painel (compartilhados pelas seções). Texto de terceiros entra SEMPRE por textContent.
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

export const el = (tag, props = {}, ...filhos) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'role' || k.startsWith('aria-') || k.startsWith('data-')) e.setAttribute(k, v); // atributos de verdade (leitor de tela)
    else e[k] = v;
  }
  e.append(...filhos);
  return e;
};

/** Só deixa passar endereço http(s): evita `javascript:` em href vindo de fora. */
export const urlSegura = (v) => (typeof v === 'string' && /^https?:\/\/[^\s]+$/i.test(v) ? v : null);

/** Copia para a área de transferência (com plano B para navegadores sem a API) e avisa no próprio botão. */
export async function copiar(texto, botao, aviso = 'Copiado!') {
  try {
    await navigator.clipboard.writeText(texto);
  } catch {
    const t = el('textarea', { value: texto });
    t.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
    document.body.append(t);
    t.select();
    document.execCommand('copy');
    t.remove();
  }
  const antes = botao.dataset.rotulo ?? botao.textContent;
  botao.dataset.rotulo = antes;
  botao.textContent = aviso;
  setTimeout(() => (botao.textContent = antes), 1800);
}
