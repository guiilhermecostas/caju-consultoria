// Camada única de chamadas à API (site e painel usam a mesma). Sempre mesmo domínio, sem cache, com tempo-limite.
export class ErroApi extends Error {
  constructor(status, codigo, mensagem, campos) {
    super(mensagem);
    this.status = status;
    this.codigo = codigo;
    this.campos = campos;
  }
}

export async function chamar(caminho, { metodo = 'GET', corpo, tempoMs = 15_000 } = {}) {
  let resp;
  try {
    resp = await fetch(`/api${caminho}`, {
      method: metodo,
      headers: metodo === 'GET' ? undefined : { 'Content-Type': 'application/json' },
      body: metodo === 'GET' ? undefined : JSON.stringify(corpo ?? {}),
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(tempoMs),
    });
  } catch {
    throw new ErroApi(0, 'REDE', 'Sem conexão com o servidor. Confira a internet e tente de novo.');
  }
  let json = null;
  try {
    json = await resp.json();
  } catch {
    /* resposta sem corpo JSON */
  }
  if (!resp.ok) throw new ErroApi(resp.status, json?.codigo ?? 'ERRO', json?.mensagem ?? 'Algo deu errado. Tente de novo.', json?.campos);
  return json;
}
