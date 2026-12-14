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

// Sinalização das salas de vídeo: WebSocket repassado para a API.
const PROXY = { '/api': API, '^/l/[0-9A-Za-z]+$': API, '/ws': { target: API.replace('http', 'ws'), ws: true } };

export default {
  base: '/',
  plugins: [rotaAdmin, rotaReuniao],
  server: { proxy: PROXY },
  preview: { proxy: PROXY },
  build: {
    rollupOptions: {
      input: { site: resolve(import.meta.dirname, 'index.html'), admin: resolve(import.meta.dirname, 'admin/index.html'), reuniao: resolve(import.meta.dirname, 'reuniao/index.html') },
    },
  },
};
