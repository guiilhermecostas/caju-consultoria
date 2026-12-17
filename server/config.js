// Lê e valida as variáveis de ambiente UMA vez, na subida. Falhar cedo é melhor que falhar na frente do cliente.
// Segredos só existem aqui (servidor). Nada disto pode ir para src/ nem para variáveis VITE_*.
import { resolve } from 'node:path';

function siteUrl(valor) {
  const u = new URL(valor); // lança erro claro se estiver mal formatada
  if (!/^https?:$/.test(u.protocol)) throw new Error('SITE_URL precisa começar com http:// ou https://');
  return u.origin;
}

function urlHttps(valor, producao, nome) {
  const u = new URL(valor);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && !producao)) throw new Error(`${nome} precisa ser https:// (http só fora de produção)`);
  return u.origin;
}

function urlComCaminho(valor, producao, nome) {
  const u = new URL(valor);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && !producao)) throw new Error(`${nome} precisa ser https:// (http só fora de produção)`);
  if (u.username || u.password) throw new Error(`${nome} não pode ter usuário e senha`);
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

function inteiro(valor, nome, min, max) {
  const n = Number(valor);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${nome} precisa ser um número inteiro entre ${min} e ${max}`);
  return n;
}

/** Nome do ator do Apify ("usuario~ator"): vai na URL, então só aceita os caracteres que o Apify usa. */
function nomeDeAtor(valor) {
  if (!/^[A-Za-z0-9_.-]{1,60}(?:~|\/)[A-Za-z0-9_.-]{1,100}$/.test(valor)) throw new Error('SDR_MAPS_ATOR inválido (use o formato usuario~ator).');
  return valor;
}

export function carregarConfig(env = process.env) {
  const producao = env.NODE_ENV === 'production';
  const ler = (nome) => (env[nome] ?? '').trim();
  const exigir = (nome) => {
    const v = ler(nome);
    if (!v) throw new Error(`Variável de ambiente ausente: ${nome}`);
    return v;
  };
  if (ler('CLOUDFLARE_TURN_KEY_ID') && !/^[a-f0-9]{16,64}$/i.test(ler('CLOUDFLARE_TURN_KEY_ID'))) throw new Error('CLOUDFLARE_TURN_KEY_ID inválido (esperado o "Turn Token ID", só letras a-f e números)');
  // Em produção estes são obrigatórios; em desenvolvimento ficam opcionais (usa e-mail no console / banco em memória).
  const obrigatorioEmProducao = (nome) => (producao ? exigir(nome) : ler(nome));

  const segredoSessao = exigir('SESSION_SECRET');
  if (segredoSessao.length < 32) throw new Error('SESSION_SECRET precisa ter 32+ caracteres (use: openssl rand -hex 32).');

  const contratosSegredo = ler('CONTRATOS_SEGREDO') || segredoSessao;
  if (contratosSegredo.length < 32) throw new Error('CONTRATOS_SEGREDO precisa ter 32+ caracteres (use: openssl rand -hex 32).');
  if (producao && contratosSegredo === segredoSessao) console.warn('[config] CONTRATOS_SEGREDO não definido: os documentos dos contratos usam a chave da sessão. Defina uma chave própria antes do primeiro contrato assinado.');

  const adminEmail = exigir('ADMIN_EMAIL').toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)) throw new Error('ADMIN_EMAIL inválido.');

  const porta = Number(ler('PORT') || 8787);
  if (!Number.isInteger(porta) || porta < 1 || porta > 65535) throw new Error('PORT inválida.');

  // Ligações pelo painel (Twilio). Tudo ou nada: com só parte das chaves, a subida falha dizendo o que falta.
  const twilioNomes = ['TWILIO_ACCOUNT_SID', 'TWILIO_API_KEY_SID', 'TWILIO_API_KEY_SECRET', 'TWILIO_TWIML_APP_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_NUMERO'];
  const twilioPreenchidas = twilioNomes.filter((n) => ler(n));
  if (twilioPreenchidas.length && twilioPreenchidas.length < twilioNomes.length) throw new Error(`Ligações: faltam ${twilioNomes.filter((n) => !ler(n)).join(', ')} (preencha todas ou nenhuma das variáveis TWILIO_*).`);
  const formatoTwilio = [['TWILIO_ACCOUNT_SID', /^AC[a-f0-9]{32}$/i], ['TWILIO_API_KEY_SID', /^SK[a-f0-9]{32}$/i], ['TWILIO_TWIML_APP_SID', /^AP[a-f0-9]{32}$/i], ['TWILIO_NUMERO', /^\+[1-9]\d{7,14}$/]];
  if (twilioPreenchidas.length) for (const [nome, regra] of formatoTwilio) if (!regra.test(ler(nome))) throw new Error(`${nome} em formato inválido.`);

  return Object.freeze({
    producao,
    porta,
    // Quantos proxies confiáveis existem na frente (0 = nenhum). Necessário para o limite por IP funcionar atrás de Render/Railway/Nginx.
    confiarProxy: Number(ler('TRUST_PROXY') || 0),
    adminEmail,
    // Origens extras aceitas em POST (só para o Vite em desenvolvimento). Em produção deixe vazio.
    origensPermitidas: ler('ORIGENS_PERMITIDAS').split(',').map((o) => o.trim()).filter(Boolean),
    segredoSessao,
    // Contrato digital: chave que cifra o RG, a selfie e a assinatura desenhada no banco. Separada da sessão de propósito: trocar o
    // SESSION_SECRET (o que se faz ao suspeitar de vazamento) NÃO pode deixar os documentos de contratos assinados ilegíveis.
    contratos: { segredo: contratosSegredo },
    sessaoHoras: 12,
    codigoMinutos: 10,
    codigosPorHora: 5,
    resendKey: obrigatorioEmProducao('RESEND_API_KEY'),
    remetente: ler('EMAIL_REMETENTE') || 'Caju Consultoria <agendamento@cajusub.com.br>',
    // Endereço público do site (vai nos links de reunião dos e-mails). Ex.: https://www.cajuconsultoria.com.br
    siteUrl: siteUrl(obrigatorioEmProducao('SITE_URL') || 'http://127.0.0.1:5173'),
    // Sala de vídeo própria (WebRTC). STUN descobre o IP público; TURN (opcional) garante a conexão em redes restritas.
    reuniao: {
      abreMin: 15, // a sala abre 15 min antes do horário
      fechaMin: 60, // e fecha 60 min depois do fim
      maxPessoas: 4,
      avulsaHoras: 4, // salas criadas na hora pelo painel ficam abertas por 4 h
      stun: (ler('STUN_URLS') || 'stun:stun.cloudflare.com:3478').split(',').map((u) => u.trim()).filter(Boolean),
      // TURN gerenciado da Cloudflare: o servidor troca a chave por credenciais temporárias (server/services/ice.js).
      cloudflare: ler('CLOUDFLARE_TURN_KEY_ID')
        ? { keyId: ler('CLOUDFLARE_TURN_KEY_ID'), token: exigir('CLOUDFLARE_TURN_API_TOKEN') }
        : null,
      turn: ler('TURN_URL') ? { urls: ler('TURN_URL').split(',').map((u) => u.trim()), username: exigir('TURN_USERNAME'), credential: exigir('TURN_CREDENTIAL') } : null,
    },
    // SDR (busca de empresas).
    sdr: {
      permitirLoopback: !producao && ler('SDR_PERMITIR_REDE_INTERNA') === '1', // só para testes; ignorado em produção
      // Busca inteligente: Claude + busca na web. Cada busca custa tokens + pesquisas na Anthropic, por isso tem teto próprio.
      anthropicKey: ler('ANTHROPIC_API_KEY'),
      iaModelo: ler('SDR_IA_MODELO') || 'claude-opus-5-5',
      iaEsforco: ['low', 'medium', 'high'].includes(ler('SDR_IA_ESFORCO')) ? ler('SDR_IA_ESFORCO') : 'medium',
      iaBuscasPorDia: inteiro(ler('SDR_IA_BUSCAS_POR_DIA') || '150', 'SDR_IA_BUSCAS_POR_DIA', 1, 5000),
      iaMaxPesquisas: inteiro(ler('SDR_IA_MAX_PESQUISAS') || '8', 'SDR_IA_MAX_PESQUISAS', 1, 20),
      // Consulta de CNPJ (dados públicos da Receita, via BrasilAPI): sem chave. Só se troca o endereço nos testes.
      cnpjUrl: urlHttps(ler('SDR_CNPJ_URL') || 'https://brasilapi.com.br', producao, 'SDR_CNPJ_URL'),
      // Reserva (Minha Receita, mesmo formato): só é usada se a BrasilAPI falhar. Vazio ("-") desliga.
      cnpjUrlReserva: ler('SDR_CNPJ_URL_RESERVA') === '-' ? null : urlHttps(ler('SDR_CNPJ_URL_RESERVA') || 'https://minhareceita.org', producao, 'SDR_CNPJ_URL_RESERVA'),
      // Pesquisa dedicada de CNPJ (segunda etapa, depois da lista): outra chamada ao Claude com busca na web, mais barata (esforço baixo).
      // 0 desliga. Tem teto diário próprio, separado das buscas de empresas.
      cnpjBuscasPorDia: inteiro(ler('SDR_CNPJ_BUSCAS_POR_DIA') || '300', 'SDR_CNPJ_BUSCAS_POR_DIA', 0, 5000),
      cnpjMaxPesquisas: inteiro(ler('SDR_CNPJ_MAX_PESQUISAS') || '12', 'SDR_CNPJ_MAX_PESQUISAS', 1, 30),
      cnpjModelo: ler('SDR_CNPJ_MODELO') || ler('SDR_IA_MODELO') || 'claude-opus-5-5',
      // Busca no Google Maps pelo Apify (sem IA): lugares com telefone, nota, avaliações e horário. Cobra por lugar (≈ US$ 0,004 no plano grátis).
      // Sem APIFY_API_TOKEN a opção fica desligada na tela. O token só existe no servidor.
      apifyToken: ler('APIFY_API_TOKEN'),
      mapsAtor: nomeDeAtor(ler('SDR_MAPS_ATOR') || 'compass~crawler-google-places'),
      mapsBuscasPorDia: inteiro(ler('SDR_MAPS_BUSCAS_POR_DIA') || '500', 'SDR_MAPS_BUSCAS_POR_DIA', 1, 5000),
      mapsPorBusca: inteiro(ler('SDR_MAPS_POR_BUSCA') || '20', 'SDR_MAPS_POR_BUSCA', 5, 100),
    },
    // WhatsApp conectado ao painel (aba Suporte). A sessão fica cifrada em disco: em hospedagem, aponte para um disco que não se apaga.
    whatsapp: {
      pasta: resolve(ler('WHATSAPP_PASTA') || '.data/whatsapp'),
      enviosPorMinuto: inteiro(ler('WHATSAPP_ENVIOS_POR_MINUTO') || '20', 'WHATSAPP_ENVIOS_POR_MINUTO', 1, 120),
      aberturasPorDia: inteiro(ler('WHATSAPP_ABERTURAS_POR_DIA') || '40', 'WHATSAPP_ABERTURAS_POR_DIA', 1, 500),
      // Atendimento automático de remarcação (responde quem pede para remarcar a reunião). WHATSAPP_REMARCAR_AUTO=0 desliga.
      remarcarAuto: !['0', 'off', 'false', 'nao'].includes(String(ler('WHATSAPP_REMARCAR_AUTO') || '1').toLowerCase()),
      maxConversas: 100,
      maxMensagens: 200,
      // Por quanto tempo as conversas ficam guardadas no banco (texto cifrado). Passou disso, o servidor apaga (LGPD: guarda só o necessário).
      retencaoDias: inteiro(ler('WHATSAPP_RETENCAO_DIAS') || '90', 'WHATSAPP_RETENCAO_DIAS', 1, 365),
      // Áudios das conversas (ouvir e enviar na aba Suporte): guardados cifrados, junto com a mensagem. 0 = não guarda (só aparece "[Áudio]").
      audiosMaxMb: inteiro(ler('WHATSAPP_AUDIOS_MAX_MB') || '300', 'WHATSAPP_AUDIOS_MAX_MB', 0, 5000),
    },
    // Prospecção automática por WhatsApp depois de ligação não atendida (SDR automático). PROSPECCAO_AUTO=0 desliga tudo.
    // A conversa usa o Claude (mesma ANTHROPIC_API_KEY do SDR); sem chave, ou com PROSPECCAO_IA_POR_DIA=0, usa frases prontas.
    // Retornos do CRM: mensagem automática ao cliente 30 min antes do horário combinado. RETORNO_AVISO_CLIENTE=0 desliga.
    retornos: { avisoCliente: !['0', 'off', 'false', 'nao'].includes(String(ler('RETORNO_AVISO_CLIENTE') || '1').toLowerCase()) },
    // SDR IA (o chat da equipe com a IA). A chave é a mesma ANTHROPIC_API_KEY. Modelo mais barato: SDRIA_MODELO=claude-sonnet-5-5.
    sdrIa: {
      modelo: ler('SDRIA_MODELO') || 'claude-opus-5-5',
      esforco: ['low', 'medium', 'high'].includes(ler('SDRIA_ESFORCO')) ? ler('SDRIA_ESFORCO') : 'medium',
      mensagensPorDia: Math.max(1, Number.parseInt(ler('SDRIA_MENSAGENS_POR_DIA') || '150', 10) || 150),
      mensagensPorPessoa: Math.max(1, Number.parseInt(ler('SDRIA_MENSAGENS_POR_PESSOA') || '50', 10) || 50), // cada colaborador, por dia
    },
    prospeccao: {
      // O que a IA do SDR tenta marcar: 'reuniao' (videochamada rápida de até 20 min na sala própria, o padrão) ou 'retorno' (uma ligação para quem ligou).
      alvo: String(ler('PROSPECCAO_ALVO') || 'reuniao').toLowerCase() === 'retorno' ? 'retorno' : 'reuniao',
      ativo: !['0', 'off', 'false', 'nao'].includes(String(ler('PROSPECCAO_AUTO') || '1').toLowerCase()),
      iaModelo: ler('PROSPECCAO_IA_MODELO') || 'claude-opus-5-5',
      iaEsforco: ['low', 'medium', 'high'].includes(ler('PROSPECCAO_IA_ESFORCO')) ? ler('PROSPECCAO_IA_ESFORCO') : 'low',
      iaPorDia: inteiro(ler('PROSPECCAO_IA_POR_DIA') || '400', 'PROSPECCAO_IA_POR_DIA', 0, 5000), // chamadas à IA por dia; passou disso, frases prontas
      aberturasPorDia: inteiro(ler('PROSPECCAO_ABERTURAS_POR_DIA') || '30', 'PROSPECCAO_ABERTURAS_POR_DIA', 1, 500), // conversas novas por dia (protege o número contra bloqueio)
    },
    // Modo SDR da SDR IA: prospecção automática com um site pré-pronto (feito pelo gerador de sites de um parceiro) a partir do Instagram.
    // A chave do parceiro só existe aqui, no servidor. Sem ela, o modo não liga. O endereço do site publicado só é aceito nestes domínios.
    sdrAuto: {
      sitesUrl: ler('PAINEL_SITES_URL') ? urlComCaminho(ler('PAINEL_SITES_URL'), producao, 'PAINEL_SITES_URL') : 'https://sinaiscertos-sistema.vercel.app/api/v1',
      sitesChave: ler('PAINEL_SITES_API_KEY'),
      sitesDominios: (ler('PAINEL_SITES_DOMINIOS') || 'vercel.app').split(',').map((d) => d.trim().toLowerCase()).filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)),
      porDia: inteiro(ler('SDRAUTO_POR_DIA') || '40', 'SDRAUTO_POR_DIA', 1, 200), // empresas novas chamadas por dia (protege o número de WhatsApp contra bloqueio)
      buscasPorDia: inteiro(ler('SDRAUTO_BUSCAS_POR_DIA') || '6', 'SDRAUTO_BUSCAS_POR_DIA', 1, 50), // buscas inteligentes que o modo pode gastar por dia
    },
    // Follow-up da SDR IA depois de uma reunião sem venda (WhatsApp). A IA usa a mesma chave e o mesmo modelo da prospecção.
    followup: {
      ativo: !['0', 'off', 'false', 'nao'].includes(String(ler('FOLLOWUP_AUTO') || '1').toLowerCase()),
      iaPorDia: inteiro(ler('FOLLOWUP_IA_POR_DIA') || '300', 'FOLLOWUP_IA_POR_DIA', 0, 5000), // chamadas à IA por dia; passou disso, frases prontas
      conversasPorDia: inteiro(ler('FOLLOWUP_CONVERSAS_POR_DIA') || '30', 'FOLLOWUP_CONVERSAS_POR_DIA', 1, 500), // conversas novas por dia (protege o número contra bloqueio)
    },
    // Ligar para clientes pelo navegador (aba Suporte). O segredo da chave e o token de autenticação só existem aqui, no servidor.
    twilio: twilioPreenchidas.length
      ? {
          accountSid: ler('TWILIO_ACCOUNT_SID'),
          apiKeySid: ler('TWILIO_API_KEY_SID'),
          apiKeySecret: ler('TWILIO_API_KEY_SECRET'), // assina o token de acesso que o navegador usa para discar
          appSid: ler('TWILIO_TWIML_APP_SID'), // o app aponta para /api/twilio/voz
          authToken: ler('TWILIO_AUTH_TOKEN'), // só confere a assinatura dos avisos que a Twilio manda ao servidor
          numero: ler('TWILIO_NUMERO'), // o número que o cliente vê tocando
          porDia: inteiro(ler('TWILIO_LIGACOES_POR_DIA') || '100', 'TWILIO_LIGACOES_POR_DIA', 1, 5000),
        }
      : null,
    // Conexão direta com o Postgres (usuário limitado caju_app). Ex.: postgresql://caju_app.REF:SENHA@aws-2-us-east-1.pooler.supabase.com:6543/postgres
    databaseUrl: obrigatorioEmProducao('DATABASE_URL'),
    databaseSsl: ler('DATABASE_SSL') !== 'off',
    pastaSite: ler('PASTA_SITE') || 'dist',
  });
}
