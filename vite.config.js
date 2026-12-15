import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Em desenvolvimento: o Vite serve o site e repassa /api para o servidor (npm run api, porta 8787).
// Em produção: o servidor Node (npm start) serve dist/ e a API no mesmo endereço.
const API = 'http://127.0.0.1:8787';

// /admin (sem barra) abre admin/index.html também no servidor de desenvolvimento.
const rotaAdmin = {
  name: 'rota-admin',
  configureServer(servidor) {
    servidor.middlewares.use((req, res, next) => {
      if (req.url === '/admin' || req.url?.startsWith('/admin?')) req.url = '/admin/index.html';
      next();
    });
  },
};

// /reuniao/<token> abre sempre reuniao/index.html (a página lê o token do endereço).
const rotaReuniao = {
  name: 'rota-reuniao',
  configureServer(servidor) {
    servidor.middlewares.use((req, res, next) => {
      if (/^\/reuniao\/[A-Za-z0-9_-]+\/?(\?.*)?$/.test(req.url ?? '')) req.url = '/reuniao/index.html';
      next();
    });
  },
};

// /assinar/<token> abre sempre assinar/index.html (a página lê o token do endereço).
const rotaAssinar = {
  name: 'rota-assinar',
  configureServer(servidor) {
    servidor.middlewares.use((req, res, next) => {
      if (/^\/assinar\/[A-Za-z0-9_-]+\/?(\?.*)?$/.test(req.url ?? '')) req.url = '/assinar/index.html';
      next();
    });
  },
};

// Service worker do app do painel (PWA): sai em dist/admin/sw.js com a versão trocada por um hash dos arquivos do build,
// então todo deploy muda o arquivo e quem tem o app instalado recebe o aviso "Nova versão".
const swAdmin = {
  name: 'sw-admin',
  generateBundle(_opcoes, bundle) {
    const fonte = readFileSync(resolve(import.meta.dirname, 'admin/sw.js'), 'utf8');
    const versao = createHash('sha256').update(fonte).update(Object.keys(bundle).sort().join('|')).digest('hex').slice(0, 12);
    this.emitFile({ type: 'asset', fileName: 'admin/sw.js', source: fonte.replace("const VERSAO = '__VERSAO__'", `const VERSAO = '${versao}'`) });
  },
};

// Sinalização das salas de vídeo: WebSocket repassado para a API.
const PROXY = { '/api': API, '^/l/[0-9A-Za-z]+$': API, '/ws': { target: API.replace('http', 'ws'), ws: true } };

export default {
  base: '/',
  plugins: [rotaAdmin, rotaReuniao, rotaAssinar, swAdmin],
  server: { proxy: PROXY },
  preview: { proxy: PROXY },
  build: {
    rollupOptions: {
      input: { site: resolve(import.meta.dirname, 'index.html'), admin: resolve(import.meta.dirname, 'admin/index.html'), reuniao: resolve(import.meta.dirname, 'reuniao/index.html'), assinar: resolve(import.meta.dirname, 'assinar/index.html') },
    },
  },
};
