// Menu do painel: o HTML, os grupos (shared/navegacao.js), as permissões e o registro de uso precisam continuar combinando.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { IDS_SECOES, SECOES } from '../shared/acesso.js';
import { AREAS_AVULSAS, GRUPOS_NAV, IDS_AREAS, ROTULO_SECAO, grupoDaSecao } from '../shared/navegacao.js';
import { esquemaAtividade } from '../server/lib/validacao.js';

const html = readFileSync(new URL('../admin/index.html', import.meta.url), 'utf8');
const nav = html.slice(html.indexOf('<nav class="adm-lateral"'), html.indexOf('</nav>'));

describe('menu do painel em grupos', () => {
  test('cada área está em exatamente um grupo, e os grupos são Agendamento, Clientes e Time na ordem pedida', () => {
    assert.deepEqual(GRUPOS_NAV.map((g) => [g.id, g.secoes]), [['agendamento', ['reunioes', 'meet', 'apresentacao']], ['clientes', ['sdr', 'crm', 'suporte', 'sdria']], ['time', ['equipe', 'metas', 'atividade', 'kpi']]]);
    assert.equal(new Set(IDS_AREAS).size, IDS_AREAS.length, 'nenhuma área repetida');
    assert.deepEqual([...IDS_AREAS].sort(), Object.keys(ROTULO_SECAO).sort(), 'toda área tem nome e grupo');
    for (const id of IDS_AREAS) assert.equal(GRUPOS_NAV.filter((g) => g.secoes.includes(id)).length, AREAS_AVULSAS.includes(id) ? 0 : 1, id);
    assert.equal(grupoDaSecao('crm'), 'clientes');
    assert.equal(grupoDaSecao('nao-existe'), null);
  });

  test('o Overview é a primeira área do menu, solta no topo (fora dos grupos), e é a que abre ao entrar', () => {
    assert.deepEqual(AREAS_AVULSAS, ['overview']);
    assert.equal(IDS_AREAS[0], 'overview');
    assert.equal(grupoDaSecao('overview'), null);
    assert.equal(ROTULO_SECAO.overview, 'Overview');
    const antesDosGrupos = nav.slice(0, nav.indexOf('<div class="adm-grupo-nav"'));
    assert.match(antesDosGrupos, /data-secao="overview" aria-current="page"[^>]*>.*<span>Overview<\/span>/);
    assert.ok(!/data-secao="overview" hidden/.test(nav), 'todo mundo que entra vê o Overview');
  });

  test('"SDR" virou "Novos clientes" na tela, mas o id (permissão, endereço #sdr, registros) continua "sdr"', () => {
    assert.equal(ROTULO_SECAO.sdr, 'Novos clientes');
    assert.equal(SECOES.find((s) => s.id === 'sdr').rotulo, 'Novos clientes', 'também na lista de permissões da aba Equipe');
    assert.ok(IDS_SECOES.includes('sdr'));
    assert.match(nav, /data-secao="sdr"[^>]*>.*<span>Novos clientes<\/span>/);
    assert.ok(!/<span>SDR<\/span>/.test(nav));
  });

  test('o HTML do menu tem os mesmos grupos, na mesma ordem, com os mesmos botões e nomes', () => {
    const grupos = [...nav.matchAll(/<div class="adm-grupo-nav" data-grupo="([a-z]+)">([\s\S]*?)\n        <\/div>/g)];
    assert.deepEqual(grupos.map((g) => g[1]), GRUPOS_NAV.map((g) => g.id));
    for (const [, id, corpo] of grupos) {
      const grupo = GRUPOS_NAV.find((g) => g.id === id);
      const botoes = [...corpo.matchAll(/data-secao="([a-z]+)"[^>]*><svg[\s\S]*?<span>([^<]+)<\/span>/g)].map((m) => [m[1], m[2]]);
      assert.deepEqual(botoes, grupo.secoes.map((s) => [s, ROTULO_SECAO[s]]), id);
      assert.match(corpo, new RegExp(`data-grupo-botao="${id}" aria-expanded="false" aria-controls="grupo-${id}"`));
      assert.match(corpo, new RegExp(`id="grupo-${id}" role="group"`));
    }
    assert.equal([...nav.matchAll(/data-secao="/g)].length, IDS_AREAS.length, 'nenhum botão sobrando ou faltando');
  });

  test('as sub-abas começam FECHADAS (aria-expanded=false) e cada grupo tem um espaço para o nome da área aberta', () => {
    assert.equal([...nav.matchAll(/aria-expanded="false"/g)].length, GRUPOS_NAV.length);
    assert.ok(!/aria-expanded="true"/.test(nav));
    assert.equal([...nav.matchAll(/class="adm-grupo-nav__atual"/g)].length, GRUPOS_NAV.length);
  });

  test('só uma área abre marcada como atual, e as áreas restritas começam escondidas (o painel libera por permissão)', () => {
    assert.equal([...nav.matchAll(/aria-current="page"/g)].length, 1);
    assert.match(nav, /data-secao="overview" aria-current="page"/, 'e é o Overview que abre marcado');
    for (const id of ['equipe', 'atividade', 'kpi']) assert.match(nav, new RegExp(`data-secao="${id}" hidden`), id);
    for (const id of ['reunioes', 'meet', 'sdr', 'crm', 'suporte', 'metas', 'sdria']) assert.ok(!new RegExp(`data-secao="${id}" hidden`).test(nav), id);
  });

  test('toda área tem o seu espaço na página (data-conteudo)', () => {
    for (const id of IDS_AREAS) assert.match(html, new RegExp(`data-conteudo="${id}"`), id);
  });

  test('o servidor aceita registrar a navegação em TODAS as áreas do menu (o contador de atividade não recusa nenhuma)', () => {
    for (const id of IDS_AREAS) assert.equal(esquemaAtividade.safeParse({ eventos: [{ t: 'navegacao', secao: id }] }).success, true, id);
  });
});
