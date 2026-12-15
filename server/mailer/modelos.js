// Modelos de e-mail. Todo dado vindo do cliente passa por escaparHtml() antes de entrar no HTML.
import { AVISO_MONITORAMENTO } from '../../shared/atividade.js';
import { quandoFalta } from '../../shared/lembretes.js';
import { EQUIPES, FATURAMENTOS, rotuloDe } from '../../shared/opcoes.js';
import { escaparHtml as e } from '../lib/seguranca.js';
import { formatarSP } from '../lib/tempo.js';

const COR = '#ff6a1a';
const TINTA = '#0b1a33';

const diaLongo = (inicio) => formatarSP(inicio, { weekday: 'long', day: 'numeric', month: 'long' });
const diaCurto = (inicio) => formatarSP(inicio, { weekday: 'short', day: '2-digit', month: 'short' }).replace('.', '');
const hora = (inicio) => formatarSP(inicio, { hour: '2-digit', minute: '2-digit' });
const primeiroNome = (nome) => nome.split(' ')[0];

function moldura(titulo, corpo) {
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(titulo)}</title></head>
<body style="margin:0;padding:0;background:#fff7ee;font-family:Arial,Helvetica,sans-serif;color:${TINTA};">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#fff7ee;padding:24px 12px;"><tr><td align="center">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #f0dfcc;">
      <tr><td style="background:${COR};padding:18px 24px;font-size:20px;font-weight:700;color:#ffffff;">Caju Consultoria</td></tr>
      <tr><td style="padding:28px 24px;font-size:16px;line-height:1.55;">${corpo}</td></tr>
      <tr><td style="padding:16px 24px;background:#fff7ee;font-size:12px;color:#5b6577;">Caju Consultoria · você recebeu este e-mail por causa de uma solicitação feita no nosso site.</td></tr>
    </table>
  </td></tr></table>
</body></html>`;
}

const caixa = (linhas) =>
  `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#fff7ee;border-radius:12px;margin:16px 0;"><tr><td style="padding:16px 18px;">${linhas}</td></tr></table>`;
const rotulo = (nome, valor) => `<p style="margin:0 0 6px;"><span style="color:#5b6577;">${e(nome)}:</span> <strong>${e(valor)}</strong></p>`;

/** Reserva do site traz o questionário; encaixe do painel não. */
const temQuestionario = (ag) => !!(ag.equipe && ag.faturamento && ag.instagram && ag.dor);

export const linkDaSala = (cfg, ag) => `${cfg.siteUrl}/reuniao/${ag.sala}`;

// ───────── e-mail para o cliente ─────────
export function emailConfirmacao(ag, cfg) {
  const quando = `${diaLongo(ag.inicio)}, às ${hora(ag.inicio)}`;
  const url = linkDaSala(cfg, ag);
  const link = `<p style="margin:0 0 12px;"><a href="${e(url)}" style="display:inline-block;background:${TINTA};color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:999px;">Entrar na reunião</a></p>
     <p style="margin:0 0 16px;color:#5b6577;font-size:14px;">Ou copie este link: ${e(url)}<br>A sala abre 15 minutos antes e funciona direto no navegador, sem instalar nada.</p>`;
  const html = moldura(
    'Conversa confirmada',
    `<h1 style="margin:0 0 12px;font-size:24px;line-height:1.2;">Tudo certo, ${e(primeiroNome(ag.nome))}! Sua conversa está confirmada.</h1>
     ${caixa(`<p style="margin:0 0 4px;font-size:20px;font-weight:700;">${e(quando)}</p><p style="margin:0;color:#5b6577;">30 minutos · horário de Brasília</p>`)}
     ${link}
     ${temQuestionario(ag)
       ? `<p style="margin:0 0 6px;font-weight:700;">O que você nos contou</p>
     ${caixa(
       rotulo('Empresa', ag.empresa) +
         rotulo('Instagram', ag.instagram === 'N/A' ? 'não tem' : `@${ag.instagram}`) +
         rotulo('Equipe', rotuloDe(EQUIPES, ag.equipe)) +
         rotulo('Faturamento mensal', rotuloDe(FATURAMENTOS, ag.faturamento)) +
         `<p style="margin:0;"><span style="color:#5b6577;">Maior dor:</span><br><span style="white-space:pre-wrap;">${e(ag.dor)}</span></p>`,
     )}`
       : ag.dor
         ? `<p style="margin:0 0 6px;font-weight:700;">Combinado</p>${caixa(`<p style="margin:0;white-space:pre-wrap;">${e(ag.dor)}</p>`)}`
         : ''}
     <p style="margin:0 0 8px;">Na hora marcada, é só abrir o link acima. Vamos te lembrar por e-mail e WhatsApp 3 horas, 1 hora e 20 minutos antes. Precisa remarcar ou cancelar? É só responder este e-mail.</p>
     <p style="margin:0;">Até lá!<br><strong>Equipe Caju</strong></p>`,
  );
  const texto = [
    `Tudo certo, ${primeiroNome(ag.nome)}! Sua conversa com a Caju está confirmada.`,
    '',
    `Quando: ${quando} (30 minutos, horário de Brasília)`,
    `Link da reunião: ${url}`,
    '(a sala abre 15 minutos antes e funciona direto no navegador)',
    '',
    ...(temQuestionario(ag)
      ? [
          'O que você nos contou:',
          `Empresa: ${ag.empresa}`,
          `Instagram: ${ag.instagram === 'N/A' ? 'não tem' : '@' + ag.instagram}`,
          `Equipe: ${rotuloDe(EQUIPES, ag.equipe)}`,
          `Faturamento mensal: ${rotuloDe(FATURAMENTOS, ag.faturamento)}`,
          `Maior dor: ${ag.dor}`,
          '',
        ]
      : ag.dor
        ? ['Combinado:', ag.dor, '']
        : []),
    'Vamos te lembrar por e-mail e WhatsApp 3 horas, 1 hora e 20 minutos antes.',
    'Precisa remarcar ou cancelar? É só responder este e-mail.',
    '',
    'Equipe Caju',
  ].join('\n');
  return {
    assunto: `Conversa confirmada: ${diaCurto(ag.inicio)} às ${hora(ag.inicio)}`,
    html,
    texto,
  };
}

// ───────── aviso para o admin ─────────
export function emailAvisoAdmin(ag, cfg) {
  const url = linkDaSala(cfg, ag);
  const quando = `${diaLongo(ag.inicio)}, às ${hora(ag.inicio)}`;
  const zap = ag.whatsapp ? `https://wa.me/${ag.whatsapp}` : null;
  const html = moldura(
    'Novo agendamento',
    `<h1 style="margin:0 0 12px;font-size:22px;">Novo agendamento</h1>
     ${caixa(`<p style="margin:0;font-size:20px;font-weight:700;">${e(quando)}</p>`)}
     ${caixa(
       rotulo('Nome', ag.nome) +
         rotulo('Empresa', ag.empresa) +
         (ag.instagram ? rotulo('Instagram', ag.instagram === 'N/A' ? 'não tem' : `@${ag.instagram}`) : '') +
         (ag.equipe ? rotulo('Equipe', rotuloDe(EQUIPES, ag.equipe)) : '') +
         (ag.faturamento ? rotulo('Faturamento mensal', rotuloDe(FATURAMENTOS, ag.faturamento)) : '') +
         rotulo('E-mail', ag.email) +
         (zap ? rotulo('WhatsApp', ag.whatsapp) : '') +
         (ag.interesse ? rotulo('Veio de', ag.interesse) : '') +
         (ag.dor ? `<p style="margin:8px 0 0;"><span style="color:#5b6577;">Maior dor:</span><br><span style="white-space:pre-wrap;">${e(ag.dor)}</span></p>` : ''),
     )}
     <p style="margin:0;"><a href="${e(url)}" style="color:${COR};font-weight:700;">Entrar na sala</a> <span style="color:#5b6577;font-size:14px;">(entre antes no painel para entrar como anfitrião)</span></p>`,
  );
  const texto = [
    `Novo agendamento: ${quando}`,
    `Nome: ${ag.nome}`,
    `Empresa: ${ag.empresa}`,
    ag.instagram ? `Instagram: ${ag.instagram === 'N/A' ? 'não tem' : '@' + ag.instagram}` : '',
    ag.equipe ? `Equipe: ${rotuloDe(EQUIPES, ag.equipe)}` : '',
    ag.faturamento ? `Faturamento mensal: ${rotuloDe(FATURAMENTOS, ag.faturamento)}` : '',
    `E-mail: ${ag.email}`,
    zap ? `WhatsApp: ${zap}` : '',
    ag.dor ? `Maior dor: ${ag.dor}` : '',
    `Sala: ${url} (entre antes no painel para entrar como anfitrião)`,
  ]
    .filter(Boolean)
    .join('\n');
  return { assunto: `Novo agendamento: ${diaCurto(ag.inicio)} às ${hora(ag.inicio)} · ${ag.empresa}`, html, texto };
}

// ───────── cancelamento ─────────
export function emailCancelamento(ag) {
  const quando = `${diaLongo(ag.inicio)}, às ${hora(ag.inicio)}`;
  const html = moldura(
    'Conversa cancelada',
    `<h1 style="margin:0 0 12px;font-size:22px;">Sua conversa foi cancelada</h1>
     <p style="margin:0 0 12px;">Olá, ${e(primeiroNome(ag.nome))}. A conversa marcada para <strong>${e(quando)}</strong> foi cancelada.</p>
     <p style="margin:0;">Quer escolher outro horário? Volte ao nosso site ou responda este e-mail.</p>`,
  );
  const texto = `Olá, ${primeiroNome(ag.nome)}. A conversa marcada para ${quando} foi cancelada.\nQuer escolher outro horário? Volte ao nosso site ou responda este e-mail.`;
  return { assunto: `Conversa cancelada: ${diaCurto(ag.inicio)} às ${hora(ag.inicio)}`, html, texto };
}

// ───────── reunião remarcada (pelo cliente, no WhatsApp) ─────────
/** Para o cliente: o novo horário e o MESMO link da sala (o do e-mail de confirmação continua valendo). */
export function emailRemarcacao(ag, cfg, inicioAnterior) {
  const quando = `${diaLongo(ag.inicio)}, às ${hora(ag.inicio)}`;
  const antes = `${diaLongo(inicioAnterior)}, às ${hora(inicioAnterior)}`;
  const url = linkDaSala(cfg, ag);
  const html = moldura(
    'Conversa remarcada',
    `<h1 style="margin:0 0 12px;font-size:24px;line-height:1.2;">Remarcado, ${e(primeiroNome(ag.nome))}! Sua conversa tem novo horário.</h1>
     ${caixa(`<p style="margin:0 0 4px;font-size:20px;font-weight:700;">${e(quando)}</p><p style="margin:0;color:#5b6577;">30 minutos · horário de Brasília</p>`)}
     <p style="margin:0 0 12px;"><a href="${e(url)}" style="display:inline-block;background:${TINTA};color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:999px;">Entrar na reunião</a></p>
     <p style="margin:0 0 16px;color:#5b6577;font-size:14px;">Ou copie este link: ${e(url)}<br>É o mesmo link de antes. A sala abre 15 minutos antes do novo horário.</p>
     <p style="margin:0 0 8px;color:#5b6577;font-size:14px;">Antes estava marcada para ${e(antes)}. Vamos te lembrar por e-mail e WhatsApp 3 horas, 1 hora e 20 minutos antes do novo horário.</p>
     <p style="margin:0;">Até lá!<br><strong>Equipe Caju</strong></p>`,
  );
  const texto = [
    `Remarcado, ${primeiroNome(ag.nome)}! Sua conversa com a Caju tem novo horário.`,
    '',
    `Quando: ${quando} (30 minutos, horário de Brasília)`,
    `Link da reunião: ${url} (o mesmo de antes; a sala abre 15 minutos antes)`,
    `Antes estava marcada para: ${antes}`,
    '',
    'Até lá!',
    'Equipe Caju',
  ].join('\n');
  return { assunto: `Conversa remarcada: ${diaCurto(ag.inicio)} às ${hora(ag.inicio)}`, html, texto };
}

/** Para a equipe: o cliente remarcou sozinho pelo WhatsApp (ninguém precisa descobrir pela agenda). */
export function emailAvisoRemarcacao(ag, cfg, inicioAnterior) {
  const quando = `${diaLongo(ag.inicio)}, às ${hora(ag.inicio)}`;
  const antes = `${diaLongo(inicioAnterior)}, às ${hora(inicioAnterior)}`;
  const html = moldura(
    'Cliente remarcou',
    `<h1 style="margin:0 0 12px;font-size:22px;">Cliente remarcou pelo WhatsApp</h1>
     ${caixa(rotulo('Cliente', ag.nome) + rotulo('Empresa', ag.empresa) + rotulo('Antes', antes) + rotulo('Agora', quando) + (ag.whatsapp ? rotulo('WhatsApp', ag.whatsapp) : ''))}
     <p style="margin:0;color:#5b6577;font-size:14px;">Quem respondeu foi o atendimento automático do Suporte. A agenda e os lembretes já estão com o novo horário.</p>`,
  );
  const texto = `Cliente remarcou pelo WhatsApp.\nCliente: ${ag.nome} (${ag.empresa})\nAntes: ${antes}\nAgora: ${quando}\nQuem respondeu foi o atendimento automático do Suporte; a agenda e os lembretes já estão com o novo horário.`;
  return { assunto: `Remarcou: ${ag.nome}, agora ${diaCurto(ag.inicio)} às ${hora(ag.inicio)}`, html, texto };
}

/** Para a equipe: o atendimento automático parou e passou o cliente para uma pessoa responder. */
export function emailAvisoAtendimento(ag, motivo) {
  const quando = ag ? `${diaLongo(ag.inicio)}, às ${hora(ag.inicio)}` : null;
  const html = moldura(
    'Cliente precisa de atendimento',
    `<h1 style="margin:0 0 12px;font-size:22px;">Cliente aguardando resposta no WhatsApp</h1>
     <p style="margin:0 0 12px;">${e(motivo)}</p>
     ${ag ? caixa(rotulo('Cliente', ag.nome) + rotulo('Empresa', ag.empresa) + rotulo('Reunião marcada', quando) + (ag.whatsapp ? rotulo('WhatsApp', ag.whatsapp) : '')) : ''}
     <p style="margin:0;color:#5b6577;font-size:14px;">Abra a aba Suporte do painel para responder. O atendimento automático já parou nesta conversa.</p>`,
  );
  const texto = `${motivo}\n${ag ? `Cliente: ${ag.nome} (${ag.empresa}) · reunião: ${quando}\n` : ''}Abra a aba Suporte do painel para responder. O atendimento automático já parou nesta conversa.`;
  return { assunto: `Cliente aguardando no WhatsApp${ag ? `: ${ag.nome}` : ''}`, html, texto };
}

/** Para quem ligou: a prospecção automática combinou um retorno, passou o cliente para a equipe ou foi pedida para parar. */
export function emailAvisoProspeccao({ titulo, texto, nome, numero }) {
  const html = moldura(
    titulo,
    `<h1 style="margin:0 0 12px;font-size:22px;">${e(titulo)}</h1>
     <p style="margin:0 0 12px;">${e(texto)}</p>
     ${caixa(rotulo('Contato', nome || 'Sem nome') + (numero ? rotulo('WhatsApp', numero) : ''))}
     <p style="margin:0;color:#5b6577;font-size:14px;">Veja a conversa na aba Suporte e o retorno na aba CRM do painel.</p>`,
  );
  return { assunto: titulo, html, texto: `${texto}\nContato: ${nome || 'sem nome'}${numero ? ` · WhatsApp ${numero}` : ''}\nVeja a conversa na aba Suporte e o retorno na aba CRM do painel.` };
}

/** Para a equipe: dia de fechar a venda, venda agendada que não fechou ou resultado que pede atenção (aba Reuniões). */
export function emailAvisoReuniao({ titulo, texto, nome, empresa, numero }) {
  const html = moldura(
    titulo,
    `<h1 style="margin:0 0 12px;font-size:22px;">${e(titulo)}</h1>
     <p style="margin:0 0 12px;">${e(texto)}</p>
     ${caixa(rotulo('Cliente', nome || 'Sem nome') + (empresa ? rotulo('Empresa', empresa) : '') + (numero ? rotulo('WhatsApp', numero) : ''))}
     <p style="margin:0;color:#5b6577;font-size:14px;">Veja os detalhes na aba Reuniões do painel.</p>`,
  );
  return { assunto: titulo, html, texto: `${texto}\nCliente: ${nome || 'sem nome'}${empresa ? ` · ${empresa}` : ''}${numero ? ` · WhatsApp ${numero}` : ''}\nVeja os detalhes na aba Reuniões do painel.` };
}

// ───────── lembrete da reunião (3 h, 1 h e 20 min antes) ─────────
export function emailLembrete(ag, cfg, tipo, restanteMin) {
  const faltam = quandoFalta(tipo, restanteMin);
  const quando = `${diaLongo(ag.inicio)}, às ${hora(ag.inicio)}`;
  const url = linkDaSala(cfg, ag);
  const html = moldura(
    'Lembrete da sua conversa',
    `<h1 style="margin:0 0 12px;font-size:24px;line-height:1.2;">${e(primeiroNome(ag.nome))}, sua conversa com a Caju começa em ${e(faltam)}.</h1>
     ${caixa(`<p style="margin:0 0 4px;font-size:20px;font-weight:700;">${e(quando)}</p><p style="margin:0;color:#5b6577;">30 minutos · horário de Brasília</p>`)}
     <p style="margin:0 0 12px;"><a href="${e(url)}" style="display:inline-block;background:${TINTA};color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:999px;">Entrar na reunião</a></p>
     <p style="margin:0 0 16px;color:#5b6577;font-size:14px;">Ou copie este link: ${e(url)}<br>A sala abre 15 minutos antes e funciona direto no navegador, sem instalar nada.</p>
     <p style="margin:0 0 8px;">Não vai conseguir participar? É só responder este e-mail que a gente remarca.</p>
     <p style="margin:0;">Até já!<br><strong>Equipe Caju</strong></p>`,
  );
  const texto = [
    `${primeiroNome(ag.nome)}, sua conversa com a Caju começa em ${faltam}.`,
    '',
    `Quando: ${quando} (30 minutos, horário de Brasília)`,
    `Link da reunião: ${url}`,
    '(a sala abre 15 minutos antes e funciona direto no navegador)',
    '',
    'Não vai conseguir participar? É só responder este e-mail que a gente remarca.',
    '',
    'Equipe Caju',
  ].join('\n');
  return { assunto: `Lembrete: sua conversa com a Caju começa em ${faltam} (${hora(ag.inicio)})`, html, texto };
}

// ───────── meta designada a alguém da equipe ─────────
const dataBr = (d) => `${d.slice(8)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
export function emailNovaMeta({ nome, designadoPor, meta, tipoRotulo, unidade, url }) {
  const linhas = [
    rotulo('Meta', `${meta.alvo} ${unidade}`),
    rotulo('Tipo', tipoRotulo),
    ...(meta.nicho ? [rotulo('Nicho', meta.nicho)] : []),
    ...(meta.regiao ? [rotulo('Região', meta.regiao)] : []),
    rotulo('Período', `${dataBr(meta.inicio)} a ${dataBr(meta.prazo)}`),
  ].join('');
  const html = moldura(
    'Nova meta para você',
    `<h1 style="margin:0 0 12px;font-size:22px;line-height:1.25;">${e(primeiroNome(nome))}, você recebeu uma meta</h1>
     <p style="margin:0 0 12px;">${e(designadoPor)} designou esta meta para você no painel da Caju:</p>
     <p style="margin:0 0 4px;font-size:19px;font-weight:700;">${e(meta.titulo)}</p>
     ${meta.descricao ? `<p style="margin:0 0 8px;white-space:pre-wrap;">${e(meta.descricao)}</p>` : ''}
     ${caixa(linhas)}
     <p style="margin:0 0 16px;"><a href="${e(url)}" style="display:inline-block;background:${TINTA};color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:999px;">Abrir o painel</a></p>
     <p style="margin:0;color:#5b6577;font-size:14px;">A meta fica sempre à vista no topo do painel, com o andamento. Qualquer dúvida, fale com quem designou.</p>`,
  );
  const texto = [
    `${primeiroNome(nome)}, você recebeu uma meta de ${designadoPor} no painel da Caju.`,
    '',
    meta.titulo,
    ...(meta.descricao ? ['', meta.descricao] : []),
    '',
    `Meta: ${meta.alvo} ${unidade} (${tipoRotulo})`,
    ...(meta.nicho ? [`Nicho: ${meta.nicho}`] : []),
    ...(meta.regiao ? [`Região: ${meta.regiao}`] : []),
    `Período: ${dataBr(meta.inicio)} a ${dataBr(meta.prazo)}`,
    '',
    `Abrir o painel: ${url}`,
  ].join('\n');
  return { assunto: `Nova meta para você: ${meta.titulo.slice(0, 80)}`, html, texto };
}

// ───────── hora de ligar (retorno do CRM) ─────────
export function emailRetorno({ nome, cliente, quando, nota, telefone, url }) {
  const horario = `${diaLongo(quando)}, às ${hora(quando)}`;
  const html = moldura(
    'Hora de ligar',
    `<h1 style="margin:0 0 12px;font-size:22px;line-height:1.25;">${e(primeiroNome(nome))}, é hora de ligar para ${e(cliente)}</h1>
     ${caixa(`<p style="margin:0 0 4px;font-size:20px;font-weight:700;">${e(horario)}</p>${telefone ? `<p style="margin:0;color:#5b6577;">${e(telefone)}</p>` : ''}`)}
     ${nota ? `<p style="margin:0 0 4px;color:#5b6577;font-size:14px;">Observação do retorno:</p><p style="margin:0 0 16px;white-space:pre-wrap;">${e(nota)}</p>` : ''}
     <p style="margin:0 0 16px;"><a href="${e(url)}" style="display:inline-block;background:${TINTA};color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:999px;">Abrir o painel</a></p>
     <p style="margin:0;color:#5b6577;font-size:14px;">No painel, o botão Ligar do cliente já abre a chamada. Depois de ligar, marque “Já liguei” para o aviso sumir.</p>`,
  );
  const texto = [
    `${primeiroNome(nome)}, é hora de ligar para ${cliente}.`,
    '',
    `Quando: ${horario}`,
    ...(telefone ? [`Telefone: ${telefone}`] : []),
    ...(nota ? ['', `Observação: ${nota}`] : []),
    '',
    `Abrir o painel: ${url}`,
    'Depois de ligar, marque "Já liguei" no retorno.',
  ].join('\n');
  return { assunto: `Hora de ligar para ${cliente.slice(0, 80)} (${hora(quando)})`, html, texto };
}

/** Mensagem curta do WhatsApp (sem formatação especial; o nome vem do cliente, então só vai como texto). */
export function mensagemLembreteWhatsapp(ag, cfg, tipo, restanteMin) {
  const mesmoDia = formatarSP(ag.inicio, { day: '2-digit', month: '2-digit' }) === formatarSP(cfg.agora ?? new Date(), { day: '2-digit', month: '2-digit' });
  const quando = `${mesmoDia ? 'hoje' : diaCurto(ag.inicio)} às ${hora(ag.inicio)}`;
  return [
    `Olá, ${primeiroNome(ag.nome)}! Lembrete da Caju Consultoria: sua conversa começa em ${quandoFalta(tipo, restanteMin)} (${quando}).`,
    `Para entrar, abra o link (a sala abre 15 minutos antes): ${linkDaSala(cfg, ag)}`,
    'Não vai conseguir? É só responder esta mensagem que a gente remarca.',
  ].join('\n\n');
}

// ───────── código de acesso do admin ─────────
export function emailCodigoAdmin(codigo, minutos) {
  const html = moldura(
    'Código de acesso',
    `<h1 style="margin:0 0 12px;font-size:22px;">Seu código de acesso</h1>
     <p style="margin:0 0 8px;">Use este código para entrar no painel da Caju:</p>
     ${caixa(`<p style="margin:0;font-size:34px;letter-spacing:8px;font-weight:700;text-align:center;">${e(codigo)}</p>`)}
     <p style="margin:0;color:#5b6577;">Vale por ${minutos} minutos e só funciona uma vez. Se não foi você, ignore este e-mail.</p>`,
  );
  const texto = `Seu código de acesso ao painel da Caju: ${codigo}\nVale por ${minutos} minutos e só funciona uma vez. Se não foi você, ignore este e-mail.`;
  return { assunto: 'Código de acesso ao painel da Caju', html, texto };
}

// ───────── convite para a equipe do painel ─────────
export function emailConviteEquipe({ nome, convidadoPor, papel, secoes, url }) {
  const acesso = papel === 'admin' ? 'acesso total ao painel' : `acesso às áreas: ${secoes.join(', ') || 'nenhuma ainda'}`;
  const html = moldura(
    'Convite para o painel da Caju',
    `<h1 style="margin:0 0 12px;font-size:22px;">Você foi convidado(a) para o painel da Caju</h1>
     <p style="margin:0 0 12px;">Olá, ${e(primeiroNome(nome))}. ${e(convidadoPor)} liberou para você ${e(acesso)}.</p>
     <p style="margin:0 0 16px;"><a href="${e(url)}" style="display:inline-block;background:${TINTA};color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:999px;">Abrir o painel</a></p>
     <p style="margin:0;color:#5b6577;font-size:14px;">Não existe senha: na tela de entrada, digite este mesmo e-mail e enviaremos um código de 6 números. Se você não esperava este convite, ignore a mensagem.</p>
     <p style="margin:12px 0 0;color:#5b6577;font-size:14px;">${e(AVISO_MONITORAMENTO)}</p>`,
  );
  const texto = `Olá, ${primeiroNome(nome)}. ${convidadoPor} liberou para você ${acesso} no painel da Caju.\nAbra: ${url}\nNão existe senha: digite este mesmo e-mail e enviaremos um código de 6 números.\nSe você não esperava este convite, ignore a mensagem.\n${AVISO_MONITORAMENTO}`;
  return { assunto: 'Você foi convidado(a) para o painel da Caju', html, texto };
}

// ───────── contrato digital ─────────
const dataLonga = (instante) => formatarSP(instante, { day: 'numeric', month: 'long', year: 'numeric' });
const dataEHora = (instante) => `${formatarSP(instante, { day: '2-digit', month: '2-digit', year: 'numeric' })}, às ${hora(instante)}`;
const botao = (href, rotuloBotao) => `<p style="margin:0 0 16px;"><a href="${e(href)}" style="display:inline-block;background:${TINTA};color:#ffffff;text-decoration:none;font-weight:700;padding:14px 26px;border-radius:999px;">${e(rotuloBotao)}</a></p>`;

/** Para o cliente: o link para ler e assinar o contrato. O link vale uma única assinatura e tem prazo. */
export function emailContrato({ empresa, arquivo, link, expiraEm }) {
  const html = moldura(
    'Contrato para assinatura',
    `<h1 style="margin:0 0 12px;font-size:24px;line-height:1.2;">Seu contrato com a Caju está pronto para assinar</h1>
     <p style="margin:0 0 12px;">A Caju Consultoria enviou o contrato da empresa <strong>${e(empresa)}</strong> para ser assinado de forma digital. A assinatura leva poucos minutos e pode ser feita pelo celular.</p>
     ${botao(link, 'Ler e assinar o contrato')}
     ${caixa(`<p style="margin:0 0 6px;font-weight:700;">Quem assina é o representante legal da empresa. Tenha em mãos:</p>
       <p style="margin:0 0 4px;">• seu nome completo e CPF;</p>
       <p style="margin:0 0 4px;">• o RG (frente e verso), para fotografar;</p>
       <p style="margin:0;">• uma câmera para a verificação facial.</p>`)}
     <p style="margin:0 0 6px;color:#5b6577;font-size:14px;">Documento: ${e(arquivo)}. O link vale até ${e(dataLonga(expiraEm))} e permite uma única assinatura. Se o botão não abrir, copie este endereço:<br>${e(link)}</p>
     <p style="margin:0;color:#5b6577;font-size:14px;">Não esperava este contrato? Ignore este e-mail: nada é assinado sem a sua ação.</p>`,
  );
  const texto = [
    `A Caju Consultoria enviou o contrato da empresa ${empresa} para assinatura digital.`,
    '',
    `Ler e assinar: ${link}`,
    '',
    'Quem assina é o representante legal da empresa. Tenha em mãos: nome completo e CPF, o RG (frente e verso) para fotografar e uma câmera para a verificação facial.',
    `Documento: ${arquivo}. O link vale até ${dataLonga(expiraEm)} e permite uma única assinatura.`,
    'Não esperava este contrato? Ignore este e-mail: nada é assinado sem a sua ação.',
  ].join('\n');
  return { assunto: 'Contrato para assinatura · Caju Consultoria', html, texto };
}

/** Para o cliente, depois de assinar (e para quem receber uma cópia): o PDF assinado vai anexado. */
export function emailContratoAssinado({ empresa, arquivo, codigo, assinadoEm, copia = false }) {
  const html = moldura(
    'Contrato assinado',
    `<h1 style="margin:0 0 12px;font-size:24px;line-height:1.2;">${copia ? 'Cópia do contrato assinado' : 'Contrato assinado com sucesso'}</h1>
     <p style="margin:0 0 12px;">${copia ? 'Segue em anexo a cópia' : 'Segue em anexo a sua cópia'} do contrato da empresa <strong>${e(empresa)}</strong> com a Caju Consultoria, já assinado pelas duas partes.</p>
     ${caixa(rotulo('Documento', arquivo) + rotulo('Código', codigo) + rotulo('Assinado em', dataEHora(assinadoEm)))}
     <p style="margin:0;color:#5b6577;font-size:14px;">A última página do PDF traz a folha de assinaturas com a data, o horário e o código de integridade do documento. Guarde este arquivo.</p>`,
  );
  const texto = [`${copia ? 'Cópia do contrato assinado' : 'Contrato assinado com sucesso'}: ${empresa}.`, `Documento: ${arquivo}`, `Código: ${codigo}`, `Assinado em: ${dataEHora(assinadoEm)}`, '', 'O PDF assinado segue em anexo. A última página traz a folha de assinaturas.'].join('\n');
  return { assunto: `${copia ? 'Cópia do contrato assinado' : 'Contrato assinado'} · Caju Consultoria`, html, texto };
}

/** Para a equipe: o cliente assinou. */
export function emailContratoAssinadoEquipe({ empresa, signatario, cpfMascarado, assinadoEm, codigo, url }) {
  const html = moldura(
    'Contrato assinado',
    `<h1 style="margin:0 0 12px;font-size:22px;line-height:1.25;">${e(empresa)} assinou o contrato</h1>
     ${caixa(rotulo('Assinou', `${signatario} · CPF ${cpfMascarado}`) + rotulo('Quando', dataEHora(assinadoEm)) + rotulo('Código', codigo))}
     ${botao(url, 'Abrir o cliente no painel')}
     <p style="margin:0;color:#5b6577;font-size:14px;">No CRM, aba Contrato, você baixa o PDF assinado e confere o RG e a verificação facial.</p>`,
  );
  const texto = [`${empresa} assinou o contrato.`, `Assinou: ${signatario} · CPF ${cpfMascarado}`, `Quando: ${dataEHora(assinadoEm)}`, `Código: ${codigo}`, '', `Abrir no painel: ${url}`].join('\n');
  return { assunto: `Contrato assinado: ${empresa.slice(0, 80)}`, html, texto };
}
