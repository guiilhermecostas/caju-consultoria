// Aplica supabase/migrations/*.sql no projeto Supabase (via Management API) e imprime um relatório.
// Uso: npm run db:migrar            (precisa de SUPABASE_ACCESS_TOKEN e SUPABASE_PROJECT_REF no .env)
// Uso: npm run db:migrar -- --projeto-compartilhado --a-partir-de=0027   (só as migrações novas; refazer as antigas pode falhar quando uma
//      restrição foi alargada depois e já existem linhas no formato novo, ex.: 0023 contra linhas da 0026)
// Segurança: se o projeto já tiver tabelas de OUTRO sistema, aborta, a menos que você passe --projeto-compartilhado.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { SUPABASE_ACCESS_TOKEN: token, SUPABASE_PROJECT_REF: ref } = process.env;
if (!token || !ref) {
  console.error('Defina SUPABASE_ACCESS_TOKEN e SUPABASE_PROJECT_REF no .env.');
  process.exit(1);
}
if (!/^[a-z0-9]{20}$/.test(ref)) {
  console.error('SUPABASE_PROJECT_REF inválido (são 20 letras/números).');
  process.exit(1);
}

const api = (caminho, opcoes = {}) =>
  fetch(`https://api.supabase.com/v1/projects/${ref}${caminho}`, {
    ...opcoes,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(60_000),
  });
const sql = async (query) => {
  const r = await api('/database/query', { method: 'POST', body: JSON.stringify({ query }) });
  const corpo = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`Supabase respondeu ${r.status}: ${corpo?.message ?? 'erro'}`);
  return corpo;
};

const projeto = await (await fetch('https://api.supabase.com/v1/projects', { headers: { Authorization: `Bearer ${token}` } })).json();
const alvo = projeto.find?.((p) => p.ref === ref);
if (!alvo) {
  console.error('Esse projeto não existe nesta conta Supabase.');
  process.exit(1);
}
console.info(`Projeto: ${alvo.name} (${ref}, ${alvo.region})`);

const estranhas = await sql(
  `select table_name from information_schema.tables where table_schema = 'public' and table_name not like 'caju\\_%' order by 1`,
);
if (estranhas.length && !process.argv.includes('--projeto-compartilhado')) {
  console.error(`\nABORTADO: este projeto já tem ${estranhas.length} tabelas de outro sistema (ex.: ${estranhas.slice(0, 4).map((t) => t.table_name).join(', ')}).`);
  console.error('Use um projeto Supabase só da Caju. Se tem certeza, rode de novo com --projeto-compartilhado.');
  process.exit(2);
}

const pasta = new URL('../supabase/migrations/', import.meta.url);
const aPartirDe = process.argv.find((a) => a.startsWith('--a-partir-de='))?.split('=')[1] ?? '';
if (aPartirDe && !/^\d{4}$/.test(aPartirDe)) {
  console.error('--a-partir-de espera 4 dígitos, ex.: --a-partir-de=0027.');
  process.exit(1);
}
for (const arquivo of readdirSync(pasta).filter((f) => f.endsWith('.sql') && f.slice(0, 4) >= (aPartirDe || '0000')).sort()) {
  await sql(readFileSync(join(fileURLToPath(pasta), arquivo), 'utf8'));
  console.info(`✓ ${arquivo}`);
}

const tabelas = await sql(`select table_name from information_schema.tables where table_schema = 'public' and table_name like 'caju\\_%' order by 1`);
const rls = await sql(`select relname, relrowsecurity from pg_class where relname like 'caju\\_%' and relkind = 'r' order by 1`);
console.info('Tabelas:', tabelas.map((t) => t.table_name).join(', '));
console.info('RLS ligada:', rls.every((t) => t.relrowsecurity) ? 'sim, em todas' : 'ATENÇÃO: alguma tabela sem RLS');
