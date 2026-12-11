import './styles/site.css';
import { iniciarAgendamento } from './agenda/wizard.js';
import { WHATSAPP, EMAIL, PROVISORIO } from './config.js';

document.documentElement.classList.add('js');
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const reduz = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ── topo: sombra ao rolar + menu mobile ── */
const topo = $('[data-topo]');
let pendente = false;
addEventListener('scroll', () => {
  if (pendente) return;
  pendente = true;
  requestAnimationFrame(() => { topo.classList.toggle('rolou', scrollY > 8); pendente = false; });
}, { passive: true });

const botaoMenu = $('.topo__menu');
const nav = $('#menu-nav');
const fechaMenu = () => { nav.classList.remove('aberto'); botaoMenu.setAttribute('aria-expanded', 'false'); botaoMenu.setAttribute('aria-label', 'Abrir o menu'); };
botaoMenu.addEventListener('click', () => {
  const abre = !nav.classList.contains('aberto');
  nav.classList.toggle('aberto', abre);
  botaoMenu.setAttribute('aria-expanded', String(abre));
  botaoMenu.setAttribute('aria-label', abre ? 'Fechar o menu' : 'Abrir o menu');
});
nav.addEventListener('click', (e) => { if (e.target.closest('a')) fechaMenu(); });
addEventListener('keydown', (e) => { if (e.key === 'Escape') fechaMenu(); });

/* ── abas do hero ── */
const abas = $$('.aba');
const paineis = $$('.aba-painel');
function abrirAba(n, foco) {
  abas.forEach((a) => {
    const on = a.dataset.aba === String(n);
    a.classList.toggle('ativa', on);
    a.setAttribute('aria-selected', String(on));
    a.tabIndex = on ? 0 : -1;
    if (on && foco) a.focus();
  });
  paineis.forEach((p) => {
    const on = p.id === `painel-${n}`;
    p.classList.toggle('ativo', on);
    p.hidden = !on;
  });
}
abas.forEach((a, i) => {
  a.addEventListener('click', () => abrirAba(a.dataset.aba));
  a.addEventListener('keydown', (e) => {
    const k = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (k) { e.preventDefault(); abrirAba(abas[(i + k + abas.length) % abas.length].dataset.aba, true); }
  });
});

/* ── utilitários das cenas animadas ── */
const reinicia = (el, cls) => { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); };

// abas + teclado + avanço automático (quando a barra .prog termina, vai para a próxima)
function carrossel({ abas, mostra, auto, ouve, teclas = { ArrowRight: 1, ArrowLeft: -1 } }) {
  let atual = 0;
  const vai = (i, foco) => {
    atual = i;
    mostra(i);
    if (foco) abas[i].focus({ preventScroll: true });
  };
  abas.forEach((a, i) => {
    a.addEventListener('click', () => vai(i));
    a.addEventListener('keydown', (e) => {
      const k = teclas[e.key];
      if (k) { e.preventDefault(); vai((i + k + abas.length) % abas.length, true); }
    });
  });
  if (auto) ouve.addEventListener('animationend', (e) => { if (e.animationName === 'prog') vai((atual + 1) % abas.length); });
  return vai;
}
function trocaCenas(cenas, i, cls) {
  cenas.forEach((c, k) => {
    c.classList.remove(cls);
    c.hidden = k !== i;
    if (k === i) reinicia(c, cls);
  });
}

/* ── acordeão "como funciona" ── */
const cabs = $$('.acordeao__cab');
const visuais = $$('.visual');
carrossel({
  abas: cabs,
  auto: true,
  ouve: $('.acordeao'),
  teclas: { ArrowDown: 1, ArrowUp: -1 },
  mostra(i) {
    cabs.forEach((x, k) => {
      const on = k === i;
      x.setAttribute('aria-expanded', String(on));
      const item = x.closest('.acordeao__item');
      item.classList.remove('ativo');
      if (on) reinicia(item, 'ativo');
      $('#' + x.getAttribute('aria-controls')).hidden = !on;
    });
    visuais.forEach((v, k) => { v.classList.remove('ativo'); if (k === i) reinicia(v, 'ativo'); });
  },
});

/* ── "O que fazemos": cartões que deslizam ── */
const palco = $('[data-palco]');
const trilho = $('.trilho', palco);
const sCenas = $$('.cena', palco);
const pontos = $$('.ponto', palco);
const [setaAnt, setaProx] = $$('.seta', palco);
const vaiCena = (i) => trilho.scrollTo({ left: sCenas[Math.max(0, Math.min(sCenas.length - 1, i))].offsetLeft, behavior: reduz ? 'auto' : 'smooth' });
let sAtual = 0;
function marcaCena(i) {
  sAtual = i;
  sCenas.forEach((c, k) => c.classList.toggle('ativo', k === i)); // ao ativar, a animação do cartão começa
  pontos.forEach((d, k) => { d.classList.toggle('ativo', k === i); d.toggleAttribute('aria-current', k === i); });
  setaAnt.disabled = i === 0;
  setaProx.disabled = i === sCenas.length - 1;
}
setaAnt.addEventListener('click', () => vaiCena(sAtual - 1));
setaProx.addEventListener('click', () => vaiCena(sAtual + 1));
pontos.forEach((d, i) => d.addEventListener('click', () => vaiCena(i)));
sCenas.forEach((c, i) => c.addEventListener('click', (e) => { if (!c.classList.contains('ativo') && !e.target.closest('a')) vaiCena(i); }));
trilho.addEventListener('keydown', (e) => {
  const k = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (k) { e.preventDefault(); vaiCena(sAtual + k); }
});
if ('IntersectionObserver' in window) {
  const vendo = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) marcaCena(sCenas.indexOf(e.target)); }), { root: trilho, threshold: 0.6 });
  sCenas.forEach((c) => vendo.observe(c));
}
marcaCena(0);

/* ── "Para quem é": escolha do tipo de negócio ── */
const chips = $$('.quem__chip');
const qCenas = $$('.quem__cena');
carrossel({
  abas: chips,
  mostra(i) {
    chips.forEach((c, k) => { c.classList.toggle('ativa', k === i); c.setAttribute('aria-selected', String(k === i)); c.tabIndex = k === i ? 0 : -1; });
    trocaCenas(qCenas, i, 'ativo');
  },
});

/* ── animações só rodam com a seção visível ── */
const animaveis = $$('[data-anima]');
if ('IntersectionObserver' in window) {
  const vis = new IntersectionObserver((es) => es.forEach((e) => e.target.classList.toggle('fora', !e.isIntersecting)), { threshold: 0.25 });
  animaveis.forEach((el) => vis.observe(el));
} else {
  animaveis.forEach((el) => el.classList.remove('fora'));
}

/* ── entrada ao rolar ── */
const alvos = $$('[data-revela]');
if (reduz || !('IntersectionObserver' in window)) {
  alvos.forEach((el) => el.classList.add('dentro'));
} else {
  const io = new IntersectionObserver((es) => es.forEach((e) => {
    if (e.isIntersecting) { e.target.classList.add('dentro'); io.unobserve(e.target); }
  }), { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
  alvos.forEach((el) => io.observe(el));
}

/* ── contato ── */
const fmt = (n) => n.replace(/^(\d{2})(\d{2})(\d{4,5})(\d{4})$/, '+$1 ($2) $3-$4');
if (!PROVISORIO) $('[data-whats-texto]').textContent = fmt(WHATSAPP);
if (EMAIL) $('[data-email-texto]').textContent = EMAIL;

/* ── barra fixa de contato (celular) ── */
const barra = $('[data-barra-cta]');
const linkWhats = $('[data-whats-link]', barra);
if (!PROVISORIO) {
  linkWhats.href = `https://wa.me/${WHATSAPP}?text=${encodeURIComponent('Olá, Caju! Vim pelo site e quero saber mais.')}`;
  linkWhats.target = '_blank';
  linkWhats.rel = 'noopener';
  linkWhats.hidden = false;
}
const secContato = $('#contato');
let noContato = false;
function atualizaBarra() {
  const mostra = scrollY > 520 && !noContato && !nav.classList.contains('aberto');
  barra.classList.toggle('visivel', mostra);
  barra.toggleAttribute('inert', !mostra);
}
addEventListener('scroll', () => requestAnimationFrame(atualizaBarra), { passive: true });
nav.addEventListener('transitionend', atualizaBarra);
botaoMenu.addEventListener('click', () => setTimeout(atualizaBarra));
if ('IntersectionObserver' in window) {
  new IntersectionObserver(([e]) => { noContato = e.isIntersecting; atualizaBarra(); }, { threshold: 0.15 }).observe(secContato);
}
atualizaBarra();

/* ── agendamento passo a passo ── */
const agendamento = iniciarAgendamento($('[data-wizard]'), { whatsapp: PROVISORIO ? null : WHATSAPP });
// "Quero meu site", "Quero um diagnóstico"...: guardam de onde a pessoa veio e o agendamento leva essa informação
$$('[data-servico]').forEach((b) => b.addEventListener('click', () => agendamento.definirInteresse(b.dataset.servico)));

/* ── faixa de prova: o número sobe de 0 até 20 quando aparece na tela ── */
const contador = $('[data-contador]');
if (contador && !reduz && 'IntersectionObserver' in window) {
  const alvo = Number(contador.dataset.contador);
  const duracao = 3400;
  contador.textContent = '0'; // sem JS ou com "reduzir movimento", o HTML já traz o valor final
  const io = new IntersectionObserver(([e]) => {
    if (!e.isIntersecting) return;
    io.disconnect();
    const ini = performance.now();
    const passo = (t) => {
      const p = Math.min(1, (t - ini) / duracao);
      contador.textContent = String(Math.round(alvo * (1 - (1 - p) ** 2))); // sobe e desacelera de leve no fim
      if (p < 1) requestAnimationFrame(passo);
      else contador.closest('.marca-texto').classList.add('fim');
    };
    requestAnimationFrame(passo);
  }, { threshold: 0.6 });
  io.observe($('.prova'));
}
