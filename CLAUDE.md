# Caju Consultoria — site

Versão atual (v4): site próprio, estrutura inspirada no marketing site da Calendly, identidade Caju (laranja chapado, Bricolage Grotesque, marca-texto amarelo; evitar cara de "template de IA": degradês multicoloridos, glow, grid de pontos, ícones pastel, mockups com barrinhas cinza) (pedido da dona; não copiar marca, textos ou assets). Vite sem framework, HTML + CSS + ~150 linhas de JS. **Sem GSAP/Lenis** de propósito (a dona reclamou de travamento nos primeiros designs). Animações são CSS puro (opacidade/transform), disparadas ao ativar uma cena (`.ativo`) e pausadas quando a seção sai da tela (`[data-anima].fora`, via IntersectionObserver). O avanço automático do "Como funciona" usa a animação CSS `prog` + evento `animationend` (sem timers). Estado base do CSS = estado final, então `prefers-reduced-motion` mostra tudo parado e completo.
Versões descartadas: `versoes/v2-tech/` (azul-noite), `versoes/v3-nubo/` (template Nubo, ProfitizeBuild), e `arquivos-taveira/` dentro da v2 (luxo).

## Negócio (não está no código)
- Funil: **boca do funil = sites baratos** para pequenos negócios com Instagram ativo; **upsell = consultoria com implantação de IA**, preço personalizado por demanda.
- A consultoria (upsell) tem 3 frentes: estratégia personalizada para o modelo de negócio, IA no dia a dia e estrutura própria e completa de **tráfego pago** para gerar vendas. Nunca falar só de IA. Sem números de resultado de tráfego nem preços (não inventar).
- Público: empresas sem site mas com Instagram ativo; donos presos no operacional.
- Meta do site: gerar contatos e agendar reunião. Depois: agendamento próprio com banco de dados e backend.

## Rodar
- Node em `~/.fnm`: `export PATH="$HOME/.fnm/node-versions/v26.15.0/installation/bin:$PATH"`
- Front: `npm run dev` (http://127.0.0.1:5173, o Vite repassa `/api` para a API) · `npm run build`
- API: `npm run api` (porta 8787, recarrega sozinha) · produção: `npm run build && npm start` (um processo serve `dist/`, `/admin` e `/api`)
- Testes: `npm test` (unidade + API HTTP real + SQL no Postgres em memória + dist/)

## Estrutura
- `index.html` — página única: nav · hero (painel em degradê, 4 abas + cartão) · servicos (carrossel scroll-snap de 6 cartões escuros; o cartão visível ganha `.ativo` via IntersectionObserver e a animação dele começa; sem autoplay) · para-quem (seletor de tipo de negócio) · como-funciona (acordeão + cena escura) · consultoria-ia (passos que acendem em sequência) · contato (formulário com barra de progresso) · rodapé.
- `src/styles/site.css` — todo o CSS (tokens em `:root`).
- `src/main.js` — abas, acordeão, menu mobile, reveal, formulário.
- `src/config.js` — `WHATSAPP`, `EMAIL`. Enquanto o WhatsApp for `5500000000000`, `PROVISORIO` é true e o formulário só mostra um aviso de demonstração.

## Pendências (não inventar dados)
- Instagram da Caju: `[preencher]` / link `#`. CNPJ **68.316.349/0001-70** já está no rodapé (informado pela dona). WhatsApp e e-mail públicos estão em `src/config.js`.
- Os mockups (navegador, perfil, agenda, chat) são HTML ilustrativo, sem pessoas nem depoimentos. Trocar por prints de sites reais quando houver portfólio.
- Logo: `logo.png` (112×112); pedir versão maior/SVG.
- Preço dos pacotes: não definido.
- Desempenho: não foi medido na máquina da dona; se travar, perguntar onde.

## Celular primeiro (≈90% dos acessos)
- Testar sempre em 320/360/390 px, 768 e paisagem. Auditoria de estouro lateral e alvos de toque: rodar um script CDP (ex.: `audit.mjs` no scratchpad) varrendo `getBoundingClientRect` > largura da janela.
- Alvos de toque ≥ 44 px (`.elo`, `.pilulas span`, `.ponto` via `::before`, links do rodapé). Inputs com fonte ≥ 16 px (evita zoom no iOS).
- Barra fixa de contato (`[data-barra-cta]`, botão "Agendar reunião") só ≤ 900 px: aparece após rolar o início e some na seção de contato. Botão de WhatsApp só aparece quando `src/config.js` tiver número.
- `viewport-fit=cover` + `env(safe-area-inset-*)` na barra fixa e no topo.

## Backend: agenda + admin (passo a passo do contato)
- Formulário em 8 passos (`#contato`, `src/agenda/wizard.js`): nome, empresa, Instagram (ou N/A), equipe (select), faturamento (select), maior dor, **agenda própria**, e-mail/WhatsApp + confirmar. Opções e regras da agenda em `shared/opcoes.js` (fonte única, usada por front e servidor). Cuidado com nomes de classe: `.agenda*` já existe nos mockups; o seletor de horários usa `.marcador*`, `.dia`, `.hora`.
- Agenda: só D+1..D+7 (hoje não entra), 09:00–17:30 de 30 em 30 min (18 janelas), fuso `America/Sao_Paulo` decidido SEMPRE no servidor (`server/lib/tempo.js`). Todos os 7 dias valem (inclui sáb/dom, por pedido).
- Servidor (`server/`, Express 5): `app.js` (CSP/helmet, rotas), `http/` (rotas e middlewares: CSRF por Origin + JSON obrigatório, rate limit por IP), `services/` (regras), `repo/` (`postgres.js` e `memoria.js`, mesmo contrato, mesma bateria de testes), `mailer/` (Resend, memória, console + modelos HTML escapados; sem convite de calendário), `lib/` (validação zod, segurança, tempo).
- Anti-dupla-reserva: índice único parcial no banco (`caju_ag_horario_unico`, só `status='confirmado'`); conflito vira HTTP 409. Máx. 2 conversas ativas por e-mail. Campo-isca anti-robô (`site`). Falha de e-mail nunca desfaz a reserva (`email_enviado` fica false e o painel avisa).
- `/admin`: login SEM senha (código de 6 dígitos por e-mail via Resend, só para `ADMIN_EMAIL`; hash HMAC, 5 tentativas, 10 min, 5 códigos/h), sessão de 12 h em cookie HttpOnly + SameSite=Strict, token salvo só como SHA-256. Lista próximas/passadas/canceladas e cancela (avisa o cliente).
- Banco: Postgres da Supabase, conexão DIRETA (`DATABASE_URL`, pooler) com o usuário limitado `caju_app` (migração 0002): só enxerga as 3 tabelas `caju_*`, não cria/altera estrutura. O projeto Supabase usado (ref no `.env`) é COMPARTILHADO com outro sistema (49 tabelas de pagamentos/KYC) e o **Data API (PostgREST) dele está desligado de propósito: não religar** e não usar `supabase-js`/chave `service_role`. Migrações em `supabase/migrations/` (só criam; idempotentes); aplicar com `npm run db:migrar -- --projeto-compartilhado`. Senha do `caju_app` só no `.env`.
- `npm run email:testar` manda um e-mail de exemplo SÓ para o admin. Faixa `.prova` tem contador 0→20 em JS (valor final já no HTML; respeita reduzir movimento). Topo tem um único botão: "Agendar reunião".
- Segredos só em `.env` (fora do git, `chmod 600`) e só no servidor. Nunca em `src/`, `shared/` ou variável `VITE_*` (há teste que varre o `dist/`). `.env.example` lista tudo.
- Em dev, sem `DATABASE_URL` a API usa banco em memória e sem `RESEND_API_KEY` imprime o e-mail (e o código do admin) no terminal.
- Pendências do backend: rotacionar as chaves coladas no chat (Resend, token Supabase); hospedagem do processo Node (`TRUST_PROXY=1` atrás de proxy, `NODE_ENV=production`, **HTTPS obrigatório**: câmera/microfone só funcionam em https ou localhost; `SITE_URL` = endereço público); TURN já configurado com a **Cloudflare** (`CLOUDFLARE_TURN_KEY_ID` + `CLOUDFLARE_TURN_API_TOKEN` no `.env`; `server/services/ice.js` gera credenciais temporárias de 12 h, reaproveitadas por 1 h; se a Cloudflare falhar a sala cai para só STUN; testado: candidatos `relay` obtidos). Alternativa: TURN próprio via `TURN_URL/TURN_USERNAME/TURN_CREDENTIAL`.

## Reunião própria (substitui Google Agenda/Meet; sem `.ics`)
- Cada agendamento tem `sala` (token de 256 bits, migração 0004). O e-mail e a tela de confirmação levam o link `/reuniao/<sala>`. **Nada de convite de calendário**: a dona não quer Google Agenda.
- Página `reuniao/index.html` + `src/reuniao/` (saguão claro no estilo do site → sala escura). WebRTC em **malha** (máx. 4 pessoas, `config.reuniao.maxPessoas`): vídeo/áudio vão de navegador a navegador; o servidor só faz **sinalização por WebSocket** (`server/ws/salas.js`, `ws` com `noServer`, rota `/ws/reuniao/<sala>`, `ligarWebSocket` é chamado em `server/index.js` e em `tests/ajuda.js`).
- Sala abre 15 min antes do início e fecha 60 min após o fim (`situacao()` em `server/services/reuniao.js`); agendamento cancelado fecha a sala; a cada 30 s o servidor derruba quem ficou além da janela.
- **Anfitrião = cookie de admin válido** (decidido no servidor, nunca pelo cliente). Anfitrião remove pessoas e encerra para todos; convidado entra só com o link. Checagem de `Origin` no handshake, limites por IP, validação zod de toda mensagem, máx. 64 KB, ping/pong, chat como `textContent` (sem XSS).
- Botão **"Vendeu"** (só anfitrião, ao lado de Sair): o servidor repassa `vendeu` para TODOS na sala (convidado recebe `sem-permissao`; repetição em menos de 6 s é recusada) e cada navegador mostra logo + confete (canvas, sem biblioteca) + "Bem-vindo à Caju" por ~6 s; com "reduzir movimento" só a mensagem. A palavra "Vendeu" nunca aparece para o cliente.
- Salas criadas na hora no painel (aba **Meet**): tabela `caju_salas` (migração 0005), `POST /api/admin/salas`, valem 4 h (`config.reuniao.avulsaHoras`). Também dá para colar um link/código para entrar numa sala existente.
- CSP: `connect-src` inclui `ws(s)://` da `SITE_URL`; Permissions-Policy libera `camera/microphone/display-capture` só para o próprio site. Dev: o Vite repassa `/ws` (com `ws: true`) e reescreve `/reuniao/<token>` para a página.
- Lição: o formulário do saguão precisa ter o `submit` ligado ANTES de abrir a câmera (senão o clique recarrega a página); barra de controles precisa caber em 320 px (testado).
- Testes: `tests/reuniao.test.js` usa WebSocket real. E2E com 2 Chromes e câmera falsa (`--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`, perfis separados para o cookie de admin não vazar para o convidado).

## Painel `/admin` (abas)
- **Reuniões**: calendário do mês (contagem por dia, clicar mostra as reuniões do dia) + lista Próximas/Passadas/Canceladas; cada reunião tem "Entrar na sala" e "Copiar link". **Meet**: "Nova reunião" (cria sala avulsa), "Entrar em uma sala" (cola link/código) e "Reuniões de hoje". Aba escolhida fica no hash (`#meet`).

## SDR (aba do painel: busca inteligente de empresas por região)
- Painel tem **barra lateral** (Reuniões · Meet · SDR; no celular vira barra fixa embaixo). Seção no hash (`#meet`, `#sdr`). Código: `src/admin/{admin,sdr,dom}.js`.
- **Fonte única na tela: Claude + busca na web da Anthropic** (decisão da dona; ela removeu a opção Google Maps). `server/services/claude-leads.js` (SDK oficial `@anthropic-ai/sdk`, tool `web_search_20260318`, modelo padrão `claude-opus-5-5`, retoma `pause_turn`), `sdr.js` (`buscarIa`), `sdr-analise.js` (`montarEmpresaIa`). Chave `ANTHROPIC_API_KEY` só no `.env`. Variáveis: `SDR_IA_MODELO` (ex.: `claude-sonnet-5-5` custa ~metade), `SDR_IA_ESFORCO` (low/medium/high), `SDR_IA_BUSCAS_POR_DIA` (20), `SDR_IA_MAX_PESQUISAS` (pesquisas web por busca, padrão 8).
- Custo medido (Opus 5.5): ~US$ 0,35 por busca de 5 empresas (~70 mil tokens de entrada + pesquisas), 30–90 s. Cada "Carregar mais" é outra busca (máx. 3 rodadas). Teto diário, no máximo 2 buscas simultâneas (`IA_OCUPADA`), limite por minuto/IP; falha antes de cobrar devolve a cota.
- **Defesas contra IA inventar/injetar**: só entra empresa com ao menos 1 fonte que a busca na web REALMENTE retornou (`chaveUrl`); todo campo passa por formatos estritos (usuário de Instagram, número, URL http/https sem credenciais); o site próprio é aberto no servidor com defesa SSRF (`server/lib/rede-segura.js`) para confirmar/achar Instagram e WhatsApp; a IA só tem a ferramenta de busca (nada que mexa no servidor); texto da IA entra por `textContent`. A tela avisa que são dados lidos por IA e mostra as fontes.
- Instagram/WhatsApp são inferidos (a IA diz o que viu): "sem Instagram" = não encontrado; WhatsApp "confirmado" (link/número divulgado) ou "provável" (celular).
- **Faixa de seguidores** do Instagram (régua dupla logarítmica 0 → 1M+, campos digitáveis que aceitam `500`, `10k`, `1,5k`, `10 mil`, atalhos, "incluir sem número"). Parser/formatação/regra em `shared/sdr.js` (`lerSeguidores`, `formatarSeguidores`, `passaFiltros`). O Claude devolve `seguidores` (inteiro) só se viu o número; no teste real veio em ~2 de 5 empresas, por isso quem tem Instagram sem número fica FORA da faixa a menos que marque "incluir" (a tela conta quantas ficaram de fora). Faixa inválida (min>max) → 422.
- Perfil desejado (filtros Instagram/Site próprio/WhatsApp × tanto faz/com/sem) vai ao Claude para priorizar a pesquisa E filtra na hora no navegador (`shared/sdr.js`). CSV só do filtrado (BOM, `;`, anti-injeção de fórmula).
- O código do **Google Places** (`places.js`, `fonte:'maps'`, `GOOGLE_MAPS_API_KEY`) foi **removido** em 2026-12-11; a API só aceita `fonte:'ia'` (padrão). Não há paginação do Google.
- Testes: `tests/{sdr-ia,claude-leads,sdr,sdr-analise,rede-segura}.test.js`. Nada é salvo no banco ainda.

## Painel: equipe, Suporte, CRM, atividade, metas, lembretes
- **Áreas** (barra lateral fixa à esquerda; no celular, barra embaixo que rola na horizontal): Reuniões · Meet · SDR · CRM · Suporte · Metas · Equipe · Atividade. Dono = `ADMIN_EMAIL` (papel `dono`); convidados ficam em `caju_membros` (`admin` = acesso total, `membro` = áreas filtradas; `funcao` sdr/closer/atendente/gestao). Convite por e-mail (sem senha, mesmo login por código). `shared/acesso.js` é a fonte das áreas; o servidor decide (403), o navegador só esconde. **Metas** vale para todo usuário logado; **Atividade** só para o `dono`; gerir equipe = dono/admin.
- **Suporte** (`server/services/whatsapp.js`, Baileys, QR code): WhatsApp **não oficial** → risco de banimento pela Meta; usar número dedicado, sem envio em massa. Conversas só em memória do servidor (perdem-se ao reiniciar); sessão em disco (`WHATSAPP_PASTA`, precisa de disco persistente + HTTPS). A lista e o cabeçalho mostram as **etiquetas do CRM** do cliente (casa pelo número com `shared/zap.js` `chaveZap`, com ou sem o 9; só nome e cor saem). Limites: `WHATSAPP_ENVIOS_POR_MINUTO` (também vale para os lembretes) e `WHATSAPP_ABERTURAS_POR_DIA`.
- **CRM** (`server/services/crm.js`, `src/admin/crm.js`): 5 etapas (Primeiro contato, Lead quente, Reunião agendada, Vendido, Recuperação), etiquetas próprias, checklists, comentários, anexos (lista branca de tipos), vendas com parcelas. Valores financeiros ficam visíveis a quem tem acesso ao CRM (ideia: permissão "financeiro" separada). Arrastar não funciona no iPhone: o pop-up tem seletor de etapa.
- **SDR → WhatsApp**: "Enviar Olá" manda o texto fixo "Olá bom/boa dia|tarde|noite! Tudo bem?" (saudação decidida no servidor, fuso SP), cria o contato no CRM com etiqueta do SDR; não repete o contato; teto diário.
- **SDR, tela**: o formulário **recolhe** ao buscar (borda + seta; título "segmento · local"); resultados em **cartões ou lista** (preferência em `localStorage` `caju_sdr_vista`). Variáveis novas: `SDR_CNPJ_URL` (BrasilAPI), `SDR_IA_MAX_PESQUISAS` (padrão agora 8).
- **Atividade da equipe** (`shared/atividade.js`, `server/services/atividade.js`, `src/admin/rastro.js`, migração 0008): registra entrada/saída, navegação por área, cliques (só o rótulo do botão, `data-rastro`) e tempo ativo (baldes de 30 s). **Nunca grava o que se digita**; e-mails e sequências de 4+ dígitos são mascarados. Todos, menos o dono, veem um **aviso permanente** no painel (e no e-mail/pop-up de convite) — transparência exigida pela LGPD; só o dono vê o relatório; retenção de 180 dias.
- **Metas** (`shared/metas.js`, `server/services/metas.js`, migração 0010): o gestor designa metas (tipos manual / abordagens / leads novos / vendas; nicho, região, descrição, prazo). Progresso automático é calculado no servidor (abordagens e leads novos pelo `sdr_email`; vendas pelo closer). A pessoa vê **uma faixa fixa com suas metas em todas as abas** (`metas-faixa.js`) e recebe e-mail ao ser designada ou trocada. Limites: 20 ativas por pessoa, 500 no total.
- **Lembretes de reunião** (`shared/lembretes.js`, `server/services/lembretes.js`, migração 0009): 3 h, 1 h e 20 min antes, por e-mail (Resend, chave de idempotência) e WhatsApp (se conectado). Nunca enviam atrasados nem para cancelados; tabela `caju_lembretes` garante envio único, até 5 tentativas. O agendador roda a cada 30 s em `server/index.js`. O e-mail de confirmação já avisa que os lembretes virão (consentimento).

## Prova social
- Faixa "+ R$ 20 milhões em receita gerada para os clientes" logo abaixo do hero (`.prova`). O número foi informado pela dona; ter como comprovar (critério, período, clientes) é responsabilidade dela (CDC/CONAR).
