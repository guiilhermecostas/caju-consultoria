// Armazém da sessão do WhatsApp (credenciais + chaves Signal) CIFRADO em disco.
// Quem ler a pasta sem o SESSION_SECRET não consegue usar a sessão: cada arquivo é AES-256-GCM com a
// chave derivada por HKDF do segredo do servidor, e o "tipo+id" do registro entra como dado autenticado
// (um arquivo copiado para outro nome não decifra). Nomes de arquivo são hashes: nada vindo do WhatsApp
// vira caminho (sem path traversal). Gravação atômica (tmp + rename), pasta 0700 e arquivos 0600.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export class ErroAuth extends Error {
  constructor(tipo, mensagem) {
    super(mensagem);
    this.tipo = tipo; // 'ilegivel' | 'io'
  }
}

const VERSAO = 1;
const ARQUIVO_CREDS = 'creds.bin';
const EXTENSAO = '.bin';

export function derivarChave(segredo) {
  return Buffer.from(hkdfSync('sha256', Buffer.from(segredo, 'utf8'), Buffer.from('caju-whatsapp-auth-v1'), Buffer.from('aes-256-gcm'), 32));
}

function cifrar(chave, rotulo, valor) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', chave, iv);
  c.setAAD(Buffer.from(rotulo));
  const dados = Buffer.concat([c.update(valor, 'utf8'), c.final()]);
  return Buffer.concat([Buffer.from([VERSAO]), iv, c.getAuthTag(), dados]);
}

function decifrar(chave, rotulo, bytes) {
  if (bytes.length < 30 || bytes[0] !== VERSAO) throw new ErroAuth('ilegivel', 'Formato de sessão desconhecido.');
  const d = createDecipheriv('aes-256-gcm', chave, bytes.subarray(1, 13));
  d.setAAD(Buffer.from(rotulo));
  d.setAuthTag(bytes.subarray(13, 29));
  try {
    return Buffer.concat([d.update(bytes.subarray(29)), d.final()]).toString('utf8');
  } catch {
    throw new ErroAuth('ilegivel', 'Sessão ilegível (segredo do servidor mudou ou arquivo corrompido).');
  }
}

const nomeArquivo = (tipo, id) => `${createHash('sha256').update(`${tipo}\0${id}`).digest('hex')}${EXTENSAO}`;

/**
 * @param {{pasta: string, segredo: string, baileys: {initAuthCreds: Function, BufferJSON: object, proto: object}}} p
 *   `baileys` entra por parâmetro: assim os testes usam o mesmo código sem carregar a biblioteca inteira.
 */
export async function abrirAuthCifrada({ pasta, segredo, baileys }) {
  const { initAuthCreds, BufferJSON, proto } = baileys;
  const chave = derivarChave(segredo);
  await mkdir(pasta, { recursive: true, mode: 0o700 });
  await chmod(pasta, 0o700);

  const trancas = new Map(); // uma fila por arquivo: gravações do mesmo registro nunca se cruzam
  const emFila = (arquivo, tarefa) => {
    const anterior = trancas.get(arquivo) ?? Promise.resolve();
    const atual = anterior.catch(() => {}).then(tarefa);
    trancas.set(arquivo, atual);
    atual.finally(() => trancas.get(arquivo) === atual && trancas.delete(arquivo)).catch(() => {});
    return atual;
  };

  const gravar = (tipo, id, valor) => {
    const arquivo = nomeArquivo(tipo, id);
    return emFila(arquivo, async () => {
      const bytes = cifrar(chave, `${tipo}\0${id}`, JSON.stringify(valor, BufferJSON.replacer));
      const caminho = join(pasta, arquivo);
      await writeFile(`${caminho}.tmp`, bytes, { mode: 0o600 });
      await rename(`${caminho}.tmp`, caminho);
    });
  };

  const apagarRegistro = (tipo, id) => {
    const arquivo = nomeArquivo(tipo, id);
    return emFila(arquivo, () => rm(join(pasta, arquivo), { force: true }));
  };

  const ler = async (tipo, id) => {
    let bytes;
    try {
      bytes = await readFile(join(pasta, nomeArquivo(tipo, id)));
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw new ErroAuth('io', `Não foi possível ler a sessão: ${e.code ?? e.message}`);
    }
    try {
      return JSON.parse(decifrar(chave, `${tipo}\0${id}`, bytes), BufferJSON.reviver);
    } catch (e) {
      if (e instanceof ErroAuth) throw e;
      throw new ErroAuth('ilegivel', 'Sessão ilegível.');
    }
  };

  const credsSalvas = await ler('creds', ARQUIVO_CREDS);
  const creds = credsSalvas ?? initAuthCreds();

  const keys = {
    async get(tipo, ids) {
      const saida = {};
      await Promise.all(
        ids.map(async (id) => {
          let valor = await ler(tipo, id);
          if (valor && tipo === 'app-state-sync-key') valor = proto.Message.AppStateSyncKeyData.fromObject(valor);
          if (valor !== null && valor !== undefined) saida[id] = valor;
        }),
      );
      return saida;
    },
    async set(dados) {
      const tarefas = [];
      for (const tipo of Object.keys(dados)) {
        for (const id of Object.keys(dados[tipo])) {
          const valor = dados[tipo][id];
          tarefas.push(valor ? gravar(tipo, id, valor) : apagarRegistro(tipo, id));
        }
      }
      await Promise.all(tarefas);
    },
    async clear() {
      await apagarTudo();
    },
  };

  async function apagarTudo() {
    const nomes = await readdir(pasta).catch(() => []);
    await Promise.all(nomes.filter((n) => n.endsWith(EXTENSAO) || n.endsWith('.tmp')).map((n) => rm(join(pasta, n), { force: true })));
  }

  return {
    state: { creds, keys },
    /** Já existe uma sessão pareada guardada? (decide se dá para reconectar sozinho na subida) */
    temSessao: credsSalvas !== null && credsPareadas(credsSalvas),
    salvarCreds: () => gravar('creds', ARQUIVO_CREDS, creds),
    apagarTudo,
  };
}

/**
 * O aparelho já foi pareado? Pelo QR code a biblioteca só preenche `me` (o número conectado) e deixa `registered` falso;
 * `registered` só vira verdadeiro no pareamento por código de telefone. Por isso vale um OU outro.
 */
export const credsPareadas = (creds) => creds?.registered === true || (typeof creds?.me?.id === 'string' && creds.me.id.length > 0);

/** Há arquivo de credenciais guardado? (barato: não decifra nem carrega a biblioteca; decide se vale reconectar na subida) */
export async function existeSessao(pasta) {
  const nomes = await readdir(pasta).catch(() => []);
  return nomes.includes(nomeArquivo('creds', ARQUIVO_CREDS));
}

/** Apaga os arquivos da sessão direto do disco (serve também quando ela não decifra mais). Só mexe em *.bin e *.tmp da pasta. */
export async function apagarSessaoEmDisco(pasta) {
  const nomes = await readdir(pasta).catch(() => []);
  await Promise.all(nomes.filter((n) => n.endsWith(EXTENSAO) || n.endsWith('.tmp')).map((n) => rm(join(pasta, n), { force: true })));
}
