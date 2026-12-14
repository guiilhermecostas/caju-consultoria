// A regra do banco (CHECK caju_atividade_secao) precisa aceitar TODAS as áreas do painel. Em produção ela ficou para trás
// (faltavam Overview, SDR IA e KPI) e o registro de atividade falhava com 23514 a cada 2 s.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, test } from 'node:test';
import { IDS_AREAS } from '../shared/navegacao.js';

const PASTA = new URL('../supabase/migrations/', import.meta.url);

describe('atividade: áreas aceitas pelo banco', () => {
  test('a última definição de caju_atividade_secao lista exatamente as áreas do painel', () => {
    let lista = null;
    for (const arq of readdirSync(PASTA).filter((f) => f.endsWith('.sql')).sort()) {
      const sql = readFileSync(new URL(arq, PASTA), 'utf8');
      const m = /constraint\s+caju_atividade_secao\s+check\s*\(\s*secao is null or secao in \(([^)]*)\)/i.exec(sql);
      if (m) lista = m[1].split(',').map((x) => x.trim().replace(/^'|'$/g, '')).filter(Boolean);
    }
    assert.ok(lista, 'a regra existe em alguma migração');
    assert.deepEqual([...lista].sort(), [...IDS_AREAS].sort());
  });
});
