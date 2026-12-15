// Abertura da página de assinatura: tela preta, três frases que se trocam (a palavra em destaque muda de cor) e a marca da Caju.
// Só CSS e timers; os textos são fixos (entram por textContent). "Pular" encerra na hora. Com "reduzir movimento" fica mais curta e sem deslizar.
const reduzido = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms));
const tempo = (ms) => (reduzido() ? Math.round(ms * 0.45) : ms);

/** Cada cena: pedaços `[texto, destaque?]` e quanto tempo a frase fica na tela (ms) antes de sair. */
export const CENAS = Object.freeze([
  { partes: [['Você está a '], ['1 passo', true]], fica: 2500 },
  { partes: [['de uma '], ['nova', true], [' jornada']], fica: 2300 },
  { partes: [['na sua '], ['empresa', true]], fica: 2300 },
]);
export const SAIDA_MS = 600;
export const FICA_LOGO_MS = 3000;

function montarCena({ partes }) {
  const p = document.createElement('p');
  p.className = 'as-cena';
  p.dataset.estado = '';
  let i = 0;
  for (const [texto, destaque] of partes) {
    // cada palavra entra em sequência (atraso por palavra); a palavra em destaque ganha a cor de marca
    for (const pedaco of texto.split(/(\s+)/)) {
      if (!pedaco) continue;
      if (/^\s+$/.test(pedaco)) {
        p.append(' ');
        continue;
      }
      const w = document.createElement('span');
      w.className = `as-palavra${destaque ? ' as-destaque' : ''}`;
      w.style.setProperty('--i', String(i++));
      w.textContent = pedaco;
      p.append(w);
    }
  }
  return p;
}

/** Toca a abertura; a promessa termina no fim ou quando a pessoa aperta "Pular". `raiz` é a seção da abertura. */
export function tocarIntro(raiz) {
  const palco = raiz.querySelector('[data-as-palco]');
  const logo = raiz.querySelector('[data-as-logo]');
  const pular = raiz.querySelector('[data-as-pular]');
  let pulou = false;
  let acordar = null;
  const parar = () => {
    pulou = true;
    acordar?.();
  };
  pular.addEventListener('click', parar, { once: true });
  const esperar = (ms) =>
    new Promise((ok) => {
      acordar = ok;
      setTimeout(ok, ms);
    }).then(() => (acordar = null));

  const cenas = CENAS.map(montarCena);
  palco.prepend(...cenas);
  logo.dataset.estado = '';

  return (async () => {
    try {
      await dormir(tempo(450));
      for (const [k, cena] of cenas.entries()) {
        if (pulou) break;
        cena.dataset.estado = 'entra';
        await esperar(tempo(CENAS[k].fica));
        cena.dataset.estado = 'sai';
        await esperar(tempo(SAIDA_MS));
        cena.dataset.estado = '';
      }
      if (!pulou) {
        logo.dataset.estado = 'entra';
        await esperar(tempo(FICA_LOGO_MS));
        logo.dataset.estado = 'sai';
        await esperar(tempo(SAIDA_MS));
      }
    } finally {
      pular.removeEventListener('click', parar);
      cenas.forEach((c) => c.remove());
      logo.dataset.estado = '';
    }
  })();
}
