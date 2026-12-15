// "Colinha" do script dentro do painel da ligação: fica FECHADA (oculta) e a pessoa abre quando quiser consultar.
// Tudo é texto fixo da dona (shared/script-ligacao.js) montado com textContent; nada vem do servidor nem do contato,
// exceto o nome da empresa que está sendo chamada, que entra no lugar de "[nome da empresa]" (também por textContent).
import { SCRIPT_LIGACAO, partesDoScript } from '../../shared/script-ligacao.js';
import { el } from './dom.js';

export function criarColinha() {
  let empresa = '';
  const corpo = el('div', { className: 'adm-lig__script-corpo' });
  const raiz = el('details', { className: 'adm-lig__script', hidden: true }, el('summary', { textContent: 'Colinha do script' }), corpo);

  const fala = (texto) => {
    const p = el('p', { className: 'adm-lig__fala' });
    for (const parte of partesDoScript(texto)) {
      if (!parte.campo) p.append(parte.texto);
      else if (parte.texto === '[nome da empresa]' && empresa) p.append(el('mark', { className: 'adm-lig__campo-script adm-lig__campo-script--cheio', textContent: empresa }));
      else p.append(el('mark', { className: 'adm-lig__campo-script', textContent: parte.texto }));
    }
    return p;
  };

  function pintar() {
    corpo.replaceChildren(
      el(
        'ol',
        { className: 'adm-lig__passos' },
        ...SCRIPT_LIGACAO.map((passo) => el('li', {}, el('strong', { textContent: passo.titulo }), ...passo.falas.map(fala), ...(passo.dica ? [el('p', { className: 'adm-pequeno adm-lig__script-dica', textContent: passo.dica })] : []))),
      ),
    );
  }
  pintar();

  return {
    raiz,
    /** Quem está sendo chamado agora (preenche "[nome da empresa]"). A pessoa que abriu a colinha a mantém aberta de uma ligação para outra. */
    empresa(nome) {
      const novo = String(nome ?? '').trim();
      if (novo === empresa) return;
      empresa = novo;
      pintar();
    },
    /** Só aparece durante a chamada; some na tela de resultado. */
    mostrar(sim) {
      raiz.hidden = !sim;
    },
  };
}
