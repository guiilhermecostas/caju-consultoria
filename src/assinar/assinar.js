// Página pública de assinatura do contrato (o link que chega por e-mail). Fluxo: abertura → leitura → dados → RG → rosto → assinatura → conferir.
// O servidor decide tudo (link válido, prazo, assinatura única, validação do CPF e das imagens); aqui só se coleta e se mostra.
// Nenhum dado pessoal fica guardado no navegador (nada em localStorage/cookie); a memória é limpa depois de assinar.
import './assinar.css';
import { CARGOS_SIGNATARIO, TOKEN_CONTRATO, cpfValido, formatarCpf, nomeCompletoValido, rotuloCargo, soDigitos } from '../../shared/contrato.js';
import { ErroApi, chamar } from '../lib/http.js';
import { criarPadAssinatura } from '../lib/assinatura-pad.js';
import { cameraDisponivel, desligarCamera, ligarCamera, tirarFoto } from './camera.js';
import { arquivoParaJpeg } from './imagem.js';
import { tocarIntro } from './intro.js';
import { lerContrato } from './leitor-pdf.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const dataHora = (iso) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));

const token = location.pathname.split('/').filter(Boolean)[1] ?? '';
const api = `/contrato/${encodeURIComponent(token)}`;
const urlPdf = `/api${api}/pdf`;
const CHAVE_INTRO = 'caju_assinar_intro'; // só lembra que a abertura já passou nesta visita (nada pessoal)

const telas = $$('[data-tela]');
function mostrar(nome, { foco = true } = {}) {
  for (const t of telas) t.hidden = t.dataset.tela !== nome;
  document.body.classList.toggle('as-no-escuro', nome === 'intro');
  window.scrollTo(0, 0);
  if (foco) $(`[data-tela="${nome}"] h1`)?.focus({ preventScroll: true });
}

function aviso(titulo, texto, { baixar = false } = {}) {
  $('[data-aviso-titulo]').textContent = titulo;
  $('[data-aviso-texto]').textContent = texto;
  const b = $('[data-aviso-baixar]');
  b.hidden = !baixar;
  if (baixar) b.href = urlPdf;
  mostrar('aviso');
}

/** O que a API respondeu de errado → aviso na tela cheia (para erros que não dá para consertar digitando de novo). */
function avisoDoErro(err) {
  if (err instanceof ErroApi && err.status === 404) return aviso('Link não encontrado', 'Este link de assinatura não existe ou foi cancelado. Confira se copiou o endereço inteiro ou peça um novo link para a Caju.');
  if (err instanceof ErroApi && err.status === 410) return aviso('Este link venceu', err.message || 'O prazo deste link terminou. Peça um novo link para a Caju.');
  if (err instanceof ErroApi && err.status === 429) return aviso('Muitas tentativas', 'Aguarde alguns minutos e abra o link de novo.');
  return aviso('Não foi possível abrir o contrato', err instanceof ErroApi && err.status === 0 ? err.message : 'Tente de novo em instantes. Se continuar, peça um novo link para a Caju.');
}

const dados = { nome: '', cpf: '', cargo: '', consentimento: false, aceite: false, rgFrente: null, rgVerso: null, selfie: null, assinatura: null };
let contrato = null;
let leitor = null;
let etapa = 0;
const ETAPAS = 5;
const pad = criarPadAssinatura({ rotulo: 'Quadro para desenhar a sua assinatura', aoMudar: () => (dados.assinatura = null) });

/* ───────── abertura ───────── */
async function abertura() {
  let jaViu = false;
  try {
    jaViu = sessionStorage.getItem(CHAVE_INTRO) === '1';
  } catch {
    /* navegação privada pode bloquear: só mostra de novo */
  }
  if (jaViu) return;
  mostrar('intro', { foco: false });
  await tocarIntro($('[data-tela="intro"]'));
  try {
    sessionStorage.setItem(CHAVE_INTRO, '1');
  } catch {
    /* sem problema */
  }
}

/* ───────── leitura ───────── */
function prepararLeitura() {
  for (const c of $$('[data-codigo]')) c.textContent = contrato.codigo;
  $('[data-resumo]').textContent = `${contrato.empresa ? `${contrato.empresa} · ` : ''}${contrato.arquivo} · ${contrato.paginas} ${contrato.paginas === 1 ? 'página' : 'páginas'}`;
  $('[data-baixar-leitura]').href = urlPdf;
  const li = $('[data-li]');
  const continuar = $('[data-continuar-leitura]');
  const dica = $('[data-dica-leitura]');
  const liberar = () => {
    li.disabled = false;
    dica.textContent = 'Você chegou ao final. Marque a caixa para continuar.';
  };
  li.addEventListener('change', () => {
    dados.aceite = li.checked;
    continuar.disabled = !li.checked;
  });
  continuar.addEventListener('click', () => irParaEtapa(0, { entrando: true }));

  (async () => {
    try {
      leitor = await lerContrato($('[data-folhas]'), async () => {
        const r = await fetch(urlPdf, { credentials: 'same-origin', cache: 'no-store' });
        if (!r.ok) throw new Error(String(r.status));
        return new Uint8Array(await r.arrayBuffer());
      });
      $('[data-leitor-carregando]').hidden = true;
      new IntersectionObserver((entradas, obs) => {
        if (entradas.some((e) => e.isIntersecting)) {
          liberar();
          obs.disconnect();
        }
      }).observe(leitor.fim);
    } catch {
      // o navegador não conseguiu desenhar o PDF: a pessoa baixa, lê e então marca que leu
      $('[data-leitor-carregando]').hidden = true;
      $('[data-leitor-falhou]').hidden = false;
      dica.textContent = 'Baixe o contrato, leia e marque a caixa abaixo para continuar.';
      $('[data-baixar-leitura]').addEventListener('click', liberar, { once: true });
    }
  })();
}

/* ───────── etapas ───────── */
const painel = (n) => $(`[data-etapa="${n}"]`);
function irParaEtapa(n, { entrando = false } = {}) {
  if (entrando) mostrar('assinar', { foco: false });
  etapa = n;
  if (n !== 2) pararCamera();
  for (let i = 0; i < ETAPAS; i += 1) painel(i).hidden = i !== n;
  $('[data-passo]').textContent = `Passo ${n + 1} de ${ETAPAS}`;
  $('[data-barra-progresso]').style.width = `${((n + 1) / ETAPAS) * 100}%`;
  if (n === 4) pintarRevisao();
  window.scrollTo(0, 0);
  $('h1', painel(n))?.focus({ preventScroll: true });
}
const erroDaEtapa = (n, texto) => {
  const alvo = $('[data-erro-etapa]', painel(n)) ?? $('[data-erro-final]');
  if (alvo) alvo.textContent = texto;
};

/* etapa 0: dados */
const formDados = painel(0);
const selCargo = $('select[name="cargo"]', formDados);
selCargo.append(new Option('Selecione…', ''), ...CARGOS_SIGNATARIO.map((c) => new Option(c.rotulo, c.id)));
const campo = (nome) => $(`[name="${nome}"]`, formDados);
const erroCampo = (nome, texto = '') => {
  const alvo = $(`[data-erro-campo="${nome}"]`, formDados);
  if (alvo) alvo.textContent = texto;
  campo(nome)?.toggleAttribute('aria-invalid', Boolean(texto));
};
campo('cpf').addEventListener('input', (e) => {
  const d = soDigitos(e.target.value).slice(0, 11);
  e.target.value = d.replace(/^(\d{3})(\d{1,3})/, '$1.$2').replace(/^(\d{3}\.\d{3})(\d{1,3})/, '$1.$2').replace(/^(\d{3}\.\d{3}\.\d{3})(\d{1,2})/, '$1-$2');
});
formDados.addEventListener('submit', (e) => {
  e.preventDefault();
  const nome = campo('nome').value.trim().replace(/\s+/g, ' ');
  const cpf = soDigitos(campo('cpf').value);
  const cargo = campo('cargo').value;
  const consentimento = campo('consentimento').checked;
  erroCampo('nome', nomeCompletoValido(nome) ? '' : 'Informe o nome completo, como está no RG.');
  erroCampo('cpf', cpfValido(cpf) ? '' : 'Esse CPF não é válido. Confira os números.');
  erroCampo('cargo', cargo ? '' : 'Escolha a sua qualidade na empresa.');
  erroCampo('consentimento', consentimento ? '' : 'Marque a autorização para continuar.');
  if (!nomeCompletoValido(nome) || !cpfValido(cpf) || !cargo || !consentimento) {
    $('[aria-invalid]', formDados)?.focus();
    return;
  }
  Object.assign(dados, { nome, cpf, cargo, consentimento });
  irParaEtapa(1);
});

/* etapa 1: RG */
for (const bloco of $$('[data-doc]')) {
  const chave = bloco.dataset.doc;
  const arquivo = $('[data-arquivo]', bloco);
  const escolher = $('[data-escolher]', bloco);
  const previa = $('[data-previa]', bloco);
  const erro = $('[data-erro-doc]', bloco);
  escolher.addEventListener('click', () => arquivo.click());
  arquivo.addEventListener('change', async () => {
    const f = arquivo.files?.[0];
    arquivo.value = '';
    if (!f) return;
    erro.textContent = '';
    escolher.disabled = true;
    escolher.textContent = 'Preparando a foto…';
    try {
      dados[chave] = await arquivoParaJpeg(f);
      const img = document.createElement('img');
      img.src = dados[chave].dataUrl;
      img.alt = `Foto do ${chave === 'rgFrente' ? 'RG (frente)' : 'RG (verso)'}`;
      previa.replaceChildren(img);
      previa.classList.add('as-doc__previa--ok');
      escolher.textContent = chave === 'rgFrente' ? 'Tirar outra da frente' : 'Tirar outra do verso';
    } catch (err) {
      erro.textContent = err.message;
      escolher.textContent = dados[chave] ? 'Tirar outra' : chave === 'rgFrente' ? 'Tirar foto da frente' : 'Tirar foto do verso';
    } finally {
      escolher.disabled = false;
    }
  });
}

/* etapa 2: rosto */
const video = $('[data-video]');
const fotoRosto = $('[data-foto-rosto]');
const caixaCamera = $('[data-camera]');
const btnAbrir = $('[data-abrir-camera]');
const btnTirar = $('[data-tirar-rosto]');
const btnRefazer = $('[data-refazer-rosto]');
const erroCamera = $('[data-erro-camera]');
const vazioCamera = $('[data-camera-vazio]');
function pintarCamera({ ligada }) {
  caixaCamera.classList.toggle('as-camera--ligada', ligada);
  video.hidden = !ligada;
  fotoRosto.hidden = ligada || !dados.selfie;
  vazioCamera.hidden = ligada || Boolean(dados.selfie);
  btnAbrir.hidden = ligada || Boolean(dados.selfie);
  btnTirar.hidden = !ligada;
  btnRefazer.hidden = ligada || !dados.selfie;
}
function pararCamera() {
  desligarCamera(video);
  pintarCamera({ ligada: false });
}
btnAbrir.addEventListener('click', async () => {
  erroCamera.textContent = '';
  btnAbrir.disabled = true;
  try {
    await ligarCamera(video);
    pintarCamera({ ligada: true });
  } catch (err) {
    erroCamera.textContent = err.message;
  } finally {
    btnAbrir.disabled = false;
  }
});
btnTirar.addEventListener('click', async () => {
  erroCamera.textContent = '';
  btnTirar.disabled = true;
  try {
    dados.selfie = await tirarFoto(video);
    fotoRosto.src = dados.selfie.dataUrl;
    pararCamera();
  } catch (err) {
    erroCamera.textContent = err.message;
  } finally {
    btnTirar.disabled = false;
  }
});
btnRefazer.addEventListener('click', () => {
  dados.selfie = null;
  fotoRosto.removeAttribute('src');
  btnAbrir.click();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) pararCamera(); // câmera nunca fica ligada com a página escondida
});
addEventListener('pagehide', () => desligarCamera(video));
if (!cameraDisponivel()) erroCamera.textContent = 'Este navegador não consegue abrir a câmera. Abra o link no Chrome ou no Safari do celular.';

/* etapa 3: assinatura */
$('[data-pad]').append(pad.canvas);
$('[data-limpar-pad]').addEventListener('click', () => pad.limpar());

/* navegação das etapas 1–4 */
for (const n of [1, 2, 3, 4]) {
  $('[data-voltar]', painel(n))?.addEventListener('click', () => irParaEtapa(n - 1));
}
$('[data-avancar]', painel(1)).addEventListener('click', () => {
  if (!dados.rgFrente || !dados.rgVerso) return erroDaEtapa(1, !dados.rgFrente ? 'Falta a foto da frente do RG.' : 'Falta a foto do verso do RG.');
  erroDaEtapa(1, '');
  irParaEtapa(2);
});
$('[data-avancar]', painel(2)).addEventListener('click', () => {
  if (!dados.selfie) return erroDaEtapa(2, 'Tire a foto do seu rosto para continuar.');
  erroDaEtapa(2, '');
  irParaEtapa(3);
});
$('[data-avancar]', painel(3)).addEventListener('click', async (e) => {
  const botao = e.currentTarget; // depois de um await o navegador zera currentTarget
  botao.disabled = true;
  try {
    const base64 = await pad.png();
    if (!base64) return erroDaEtapa(3, 'Desenhe a sua assinatura no quadro (um risco curto não vale).');
    dados.assinatura = { base64, dataUrl: `data:image/png;base64,${base64}` };
    erroDaEtapa(3, '');
    irParaEtapa(4);
  } finally {
    botao.disabled = false;
  }
});

/* etapa 4: conferir e assinar */
function pintarRevisao() {
  const dl = $('[data-resumo-dados]');
  const linha = (rotulo, valor) => {
    const dt = document.createElement('dt');
    dt.textContent = rotulo;
    const dd = document.createElement('dd');
    dd.textContent = valor;
    return [dt, dd];
  };
  dl.replaceChildren(...linha('Contrato', `${contrato.arquivo} (${contrato.codigo})`), ...linha('Nome', dados.nome), ...linha('CPF', formatarCpf(dados.cpf)), ...linha('Qualidade', rotuloCargo(dados.cargo)));
  const mini = (src, alt) => {
    const f = document.createElement('figure');
    const i = document.createElement('img');
    i.src = src;
    i.alt = alt;
    const c = document.createElement('figcaption');
    c.textContent = alt;
    f.append(i, c);
    return f;
  };
  $('[data-miniaturas]').replaceChildren(mini(dados.rgFrente.dataUrl, 'RG · frente'), mini(dados.rgVerso.dataUrl, 'RG · verso'), mini(dados.selfie.dataUrl, 'Rosto'), mini(dados.assinatura.dataUrl, 'Assinatura'));
  $('[data-erro-final]').textContent = '';
}

const ETAPA_DO_CAMPO = { nome: 0, cpf: 0, cargo: 0, consentimento: 0, aceite: 0, rgFrente: 1, rgVerso: 1, selfie: 2, assinatura: 3 };
const btnAssinar = $('[data-assinar]');
btnAssinar.addEventListener('click', async () => {
  const erroFinal = $('[data-erro-final]');
  erroFinal.textContent = '';
  btnAssinar.disabled = true;
  btnAssinar.textContent = 'Assinando…';
  try {
    await chamar(`${api}/assinar`, {
      metodo: 'POST',
      tempoMs: 90_000,
      corpo: { nome: dados.nome, cpf: dados.cpf, cargo: dados.cargo, aceite: true, consentimento: true, rgFrente: dados.rgFrente.base64, rgVerso: dados.rgVerso.base64, selfie: dados.selfie.base64, assinatura: dados.assinatura.base64 },
    });
    concluir();
  } catch (err) {
    if (err instanceof ErroApi && err.status === 409 && err.codigo === 'JA_ASSINADO') {
      limparMemoria();
      return aviso('Este contrato já foi assinado', 'Cada contrato só pode ser assinado uma vez. Você ainda pode baixar a cópia assinada por este link.', { baixar: true });
    }
    if (err instanceof ErroApi && (err.status === 404 || err.status === 410 || err.status === 429)) return avisoDoErro(err);
    const campoComErro = err instanceof ErroApi && err.campos ? Object.keys(err.campos).find((k) => k in ETAPA_DO_CAMPO) : null;
    if (campoComErro) {
      // o servidor conferiu de novo e achou um problema: leva a pessoa até a etapa certa, com a mensagem dele
      const destino = ETAPA_DO_CAMPO[campoComErro];
      irParaEtapa(destino);
      if (destino === 0 && $(`[data-erro-campo="${campoComErro}"]`, formDados)) erroCampo(campoComErro, err.campos[campoComErro]);
      else erroDaEtapa(destino, err.campos[campoComErro]);
    } else {
      erroFinal.textContent = err.message || 'Não foi possível concluir a assinatura. Tente de novo.';
    }
  } finally {
    btnAssinar.disabled = false;
    btnAssinar.textContent = 'Assinar contrato';
  }
});

/** Depois de assinar (ou de descobrir que já estava assinado) nada pessoal fica na página. */
function limparMemoria() {
  pararCamera();
  pad.limpar();
  Object.assign(dados, { nome: '', cpf: '', cargo: '', consentimento: false, aceite: false, rgFrente: null, rgVerso: null, selfie: null, assinatura: null });
  $('[data-miniaturas]').replaceChildren();
  $('[data-resumo-dados]').replaceChildren();
  for (const p of $$('[data-previa]')) p.replaceChildren();
  fotoRosto.removeAttribute('src');
  formDados.reset();
  try {
    leitor?.destruir();
  } catch {
    /* liberar o leitor nunca pode atrapalhar a conclusão */
  }
  leitor = null;
}

function concluir() {
  limparMemoria();
  $('[data-sucesso-texto]').textContent = `Tudo certo! O contrato ${contrato.codigo} foi assinado por você e pela Caju e já está concluído.`;
  $('[data-baixar-assinado]').href = urlPdf;
  $('[data-sucesso-email]').textContent = `Também enviamos a cópia assinada para ${contrato.email}. Guarde o arquivo: ele é a sua via do contrato. Por segurança, este link só permite baixá-la por alguns dias.`;
  mostrar('sucesso');
}

/* ───────── início ───────── */
(async () => {
  if (!TOKEN_CONTRATO.test(token)) return aviso('Link não encontrado', 'Este endereço está incompleto. Abra o link exatamente como chegou no seu e-mail.');
  try {
    contrato = await chamar(api);
  } catch (err) {
    return avisoDoErro(err);
  }
  if (contrato.estado === 'assinado') {
    return aviso('Este contrato já foi assinado', `Assinado por ${contrato.signatario} em ${dataHora(contrato.assinadoEm)}. Cada contrato só pode ser assinado uma vez. Você pode baixar a cópia assinada abaixo.`, { baixar: true });
  }
  prepararLeitura();
  await abertura();
  mostrar('leitura');
})();
