import { Router } from 'express';
import { ErroHttp } from '../lib/erros.js';
import { lerCookie } from '../lib/seguranca.js';
import { esquemaDiaEncaixe, esquemaEncaixe, esquemaEntrar, esquemaFiltro, esquemaId, esquemaPedirCodigo, esquemaRemarcarReuniao, esquemaRenomearConvidado, esquemaResultadoReuniao, validar } from '../lib/validacao.js';
import { HORA, MIN, NOME_COOKIE, exigir, exigirGestor, limitar } from './middleware.js';
import { rotasApresentacoes } from './rotas-apresentacoes.js';
import { rotasAtividade } from './rotas-atividade.js';
import { rotasCrm } from './rotas-crm.js';
import { rotasDesempenho } from './rotas-desempenho.js';
import { rotasEquipe } from './rotas-equipe.js';
import { rotasKpi } from './rotas-kpi.js';
import { rotasSdrIa } from './rotas-sdria.js';
import { rotasLigacoes } from './rotas-ligacoes.js';
import { rotasSdr } from './rotas-sdr.js';
import { rotasSuporte } from './rotas-suporte.js';
import { rotasMetas } from './rotas-metas.js';

export function rotasAdmin({ admin, agenda, reuniao, apresentacoes, sdr, abordagem, crm, contratos, equipe, whatsapp, ligacoes, prospeccao, followup, resultados, atividade, metas, kpi, desempenho, sdria, sdrAuto, acoes, config, limites, log = console }) {
  const r = Router();
  const opcoesCookie = { httpOnly: true, secure: config.producao, sameSite: 'strict', path: '/' };
  const token = (req) => lerCookie(req.get('cookie'), NOME_COOKIE);
  const fQuando = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  /** Anota "Reunião remarcada de … para …" no cartão do cliente do CRM (achado pelo WhatsApp). Sem cliente ou com erro: só segue (vai ao log). */
  async function anotarNoCliente(ator, { agendamento, anterior }) {
    try {
      const lead = agendamento.whatsapp ? await crm.leadPorTelefone(agendamento.whatsapp) : null;
      if (lead) await crm.anotarPara(lead.id, ator.nome, `Reunião remarcada de ${fQuando.format(new Date(anterior))} para ${fQuando.format(new Date(agendamento.inicio))}`);
    } catch (erro) {
      log.error('[agenda] não anotei a remarcação no CRM:', erro.message);
    }
  }

  // ── público: login ──
  r.post('/codigo', limitar(15 * MIN, limites.codigo), (req, res) => {
    const { email } = validar(esquemaPedirCodigo, req.body);
    admin.pedirCodigo(email);
    res.json({ ok: true, mensagem: 'Se o e-mail for o do administrador, o código foi enviado.' });
  });

  r.post('/entrar', limitar(15 * MIN, limites.entrar), async (req, res) => {
    const { email, codigo } = validar(esquemaEntrar, req.body);
    const novo = await admin.entrar(email, codigo);
    if (!novo) throw new ErroHttp(401, 'CODIGO_INVALIDO', 'Código inválido ou expirado.');
    admin.sessao(novo).then((u) => atividade.registrarMarco(u, 'entrada')).catch((e) => log.error('[atividade] entrada não registrada:', e.message)); // não atrasa nem derruba o login
    res.cookie(NOME_COOKIE, novo, { ...opcoesCookie, maxAge: config.sessaoHoras * HORA });
    res.json({ ok: true });
  });

  // ── tudo abaixo exige sessão de admin ──
  r.use(async (req, res, next) => {
    const s = await admin.sessao(token(req));
    if (!s) return next(new ErroHttp(401, 'NAO_AUTENTICADO', 'Faça login para continuar.'));
    req.admin = s;
    next();
  });
  r.use(limitar(MIN, limites.painel));

  // Cada área exige a permissão dela (o menu escondido no navegador é só conforto; quem recusa é o servidor).
  r.use('/apresentacoes', rotasApresentacoes({ apresentacoes, limites })); // PDFs da reunião: ler = anfitrião (Meet ou Reuniões); subir/apagar = área Apresentação (dentro do roteador)
  r.use('/sdr', exigir('sdr'), rotasSdr({ sdr, abordagem, crm, acoes, limites }));
  r.use('/suporte', exigir('suporte'), rotasSuporte({ whatsapp, crm, ligacoes, prospeccao, followup, limites }));
  r.use('/crm', exigir('crm'), rotasCrm({ crm, agenda, contratos, limites }));
  r.use('/ligacoes', rotasLigacoes({ ligacoes, limites })); // serve Suporte, CRM e SDR: a regra de cada uma está dentro
  r.use('/equipe', rotasEquipe({ equipe }));
  r.use('/atividade', rotasAtividade({ atividade, limites }));
  r.use('/sdria', rotasSdrIa({ sdria, sdrAuto, limites })); // conversas públicas para toda a equipe logada; mudar o que a IA aprendeu é só de dono e acesso total (dentro do roteador)
  r.use('/kpi', exigirGestor, rotasKpi({ kpi, limites })); // desempenho da equipe: só dono e quem tem acesso total
  r.use('/', rotasDesempenho({ desempenho, limites })); // /overview: toda pessoa logada · /desempenho: só dono e acesso total (dentro do roteador)
  r.use('/metas', rotasMetas({ metas, limites })); // sem permissão de área: toda pessoa logada tem as suas metas

  r.get('/sessao', (req, res) => {
    const u = req.admin;
    res.json({ email: u.email, nome: u.nome, papel: u.papel, funcao: u.funcao, permissoes: u.permissoes });
  });

  r.post('/sair', async (req, res) => {
    await admin.sessao(token(req)).then((u) => atividade.registrarMarco(u, 'saida')).catch((e) => log.error('[atividade] saída não registrada:', e.message));
    await admin.sair(token(req));
    res.clearCookie(NOME_COOKIE, opcoesCookie);
    res.json({ ok: true });
  });

  r.get('/agendamentos', exigir('reunioes'), async (req, res) => {
    const filtro = esquemaFiltro.parse(req.query.filtro);
    res.json({ filtro, agendamentos: await resultados.anexar(await admin.listar(filtro)) }); // cada reunião vem com o resultado e o andamento do follow-up
  });

  // Resultado da reunião: o que aconteceu (vendeu · não vendeu · venda agendada). Quem registra é a sessão; o servidor confere tudo.
  r.get('/resultados/pendentes', exigir('reunioes'), async (req, res) => res.json(await resultados.pendentes()));
  r.get('/resultados/vendas-agendadas', exigir('reunioes'), async (req, res) => res.json(await resultados.vendasAgendadas()));
  r.put('/agendamentos/:id/resultado', exigir('reunioes'), limitar(HORA, 120, 'Muitos registros seguidos. Aguarde um pouco.'), async (req, res) => {
    const id = validar(esquemaId, req.params.id);
    res.json({ ok: true, ...(await resultados.registrar(req.admin, id, validar(esquemaResultadoReuniao, req.body))) });
  });

  // Encaixe: o painel inclui uma reunião (inclusive para hoje). O servidor decide o relógio e a disponibilidade.
  r.get('/encaixes/horarios', exigir('reunioes'), async (req, res) => {
    const { data } = validar(esquemaDiaEncaixe, req.query);
    res.json(await agenda.horariosDoEncaixeNoDia(data));
  });

  r.post('/encaixes', exigir('reunioes'), limitar(HORA, 60, 'Muitos encaixes seguidos. Aguarde um pouco.'), async (req, res) => {
    res.status(201).json({ ok: true, ...(await agenda.encaixar(validar(esquemaEncaixe, req.body))) });
  });

  // "Meet": cria uma sala na hora (sem agendamento). Quem cria entra como anfitrião; os convidados entram pelo link.
  r.post('/salas', exigir('meet'), limitar(HORA, 30, 'Muitas salas criadas. Aguarde um pouco.'), async (req, res) => {
    res.status(201).json(await reuniao.criarSalaAvulsa());
  });

  r.patch('/agendamentos/:id', exigir('reunioes'), limitar(HORA, 120, 'Muitas alterações seguidas. Aguarde um pouco.'), async (req, res) => {
    const id = validar(esquemaId, req.params.id);
    const { nome } = validar(esquemaRenomearConvidado, req.body);
    res.json({ ok: true, ...(await admin.renomear(id, nome)) });
  });

  // Remarcar: a equipe troca o dia e o horário de uma reunião que ainda não começou (mesmo link da sala, lembretes recomeçam, o cliente é avisado).
  r.get('/agendamentos/:id/remarcar/horarios', exigir('reunioes'), async (req, res) => {
    const id = validar(esquemaId, req.params.id);
    const { data } = validar(esquemaDiaEncaixe, req.query);
    res.json(await agenda.horariosParaRemarcarNoDia(id, data));
  });

  r.post('/agendamentos/:id/remarcar', exigir('reunioes'), limitar(HORA, 60, 'Muitas remarcações seguidas. Aguarde um pouco.'), async (req, res) => {
    const id = validar(esquemaId, req.params.id);
    const feito = await agenda.remarcarPelaEquipe(id, validar(esquemaRemarcarReuniao, req.body));
    await anotarNoCliente(req.admin, feito); // histórico do cliente no CRM; falha aqui nunca desfaz a remarcação
    res.json({ ok: true, ...feito });
  });

  r.post('/agendamentos/:id/cancelar', exigir('reunioes'), async (req, res) => {
    const id = validar(esquemaId, req.params.id);
    res.json({ ok: true, ...(await admin.cancelar(id)) });
  });

  return r;
}
