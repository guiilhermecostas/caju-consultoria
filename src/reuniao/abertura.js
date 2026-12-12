// Abertura e entrada da reunião para o CLIENTE (o anfitrião vai direto ao saguão):
//  1) tela preta com três frases que se trocam e a marca ("especialistas em bons negócios");
//  2) depois de configurar câmera e som: "Entrando…" e "Bons negócios!".
// Só CSS e timers; nenhum texto vem de fora (as frases são fixas e entram por textContent). "Pular" encerra na hora.
const $ = (s, r = document) => r.querySelector(s);
const reduzido = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Cada cena: palavras `[texto, 'amarelo'?, 'sublinha'?]`, e quanto tempo a frase fica na tela (ms) antes de sair. */
export const CENAS = Object.freeze([
  { palavras: [['Você'], ['terá'], ['a'], ['melhor'], ['oportunidade', true, true]], fica: 2600 },
  { palavras: [['de'], ['crescer'], ['a'], ['sua'], ['empresa']], fica: 2300 },
  { palavras: [['nessa', true], ['call', true]], fica: 1900, grande: true },
]);
export const SAIDA_MS = 600; // tempo da animação de saída de cada frase
export const FICA_LOGO_MS = 3100;
export const ENTRANDO_MS = { entrando: 1300, bonsNegocios: 1500 };

const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms));
const tempo = (ms) => (reduzido() ? Math.round(ms * 0.45) : ms);

function montarCena({ palavras, grande }) {
  const p = document.createElement('p');
  p.className = `ab-cena${grande ? ' ab-cena--grande' : ''}`;
  p.dataset.estado = '';
  palavras.forEach(([texto, amarelo, sublinha], i) => {
    const w = document.createElement('span');
    w.className = `ab-palavra${amarelo ? ' ab-amarelo' : ''}${sublinha ? ' ab-sublinhado' : ''}`;
    w.style.setProperty('--i', String(i));
    w.textContent = texto;
    p.append(w, i < palavras.length - 1 ? ' ' : '');
  });
  return p;
}

/**
 * Toca a abertura e devolve uma promessa que termina no fim (ou quando a pessoa aperta "Pular").
 * `mostrar('abertura')` já foi chamado por quem chama.
 */
export function tocarAbertura() {
  const palco = $('[data-ab-palco]');
  const logo = $('[data-ab-logo]');
  const pular = $('[data-ab-pular]');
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
  palco.querySelectorAll('.ab-cena:not(.ab-cena--logo)').forEach((n) => n.remove());
  palco.prepend(...cenas);
  logo.dataset.estado = '';
  // o botão "Pular" reinicia a animação de entrada a cada abertura
  pular.style.animation = 'none';
  void pular.offsetWidth;
  pular.style.animation = '';

  return (async () => {
    try {
      await dormir(tempo(450)); // um respiro de tela preta antes da primeira frase
      for (const cena of cenas) {
        if (pulou) break;
        cena.dataset.estado = 'entra';
        const i = CENAS[cenas.indexOf(cena)];
        await esperar(tempo(i.fica));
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

/** "Entrando…" e depois "Bons negócios!" (a sala abre logo em seguida). */
export async function efeitoDeEntrada() {
  const t = $('[data-entrando]');
  t.dataset.passo = '1';
  // reinicia as animações CSS (a tela pode ser mostrada de novo em "Entrar de novo")
  t.style.animation = 'none';
  t.querySelectorAll('span').forEach((x) => (x.style.animation = 'none'));
  void t.offsetWidth;
  t.style.animation = '';
  t.querySelectorAll('span').forEach((x) => (x.style.animation = ''));
  await dormir(tempo(ENTRANDO_MS.entrando + ENTRANDO_MS.bonsNegocios));
}
