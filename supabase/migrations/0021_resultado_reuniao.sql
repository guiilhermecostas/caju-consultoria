-- Resultado da reunião (vendeu / não vendeu / venda agendada) e follow-up automático da SDR IA por WhatsApp.
-- Só cria objetos caju_* (projeto Supabase compartilhado). Idempotente. Aplicar ANTES de publicar o código.

-- 1) O KPI do SDR ganha a ação "resultado-reuniao" (a lista de tipos do CHECK precisa conhecer o novo).
alter table public.caju_sdr_acoes drop constraint if exists caju_acoes_tipo;
alter table public.caju_sdr_acoes add constraint caju_acoes_tipo check (tipo in ('busca', 'lead-salvo', 'abordagem-whatsapp', 'ligacao', 'resultado-ligacao', 'lista-ligacoes', 'retorno-marcado', 'reuniao-marcada', 'etapa-alterada', 'venda-registrada', 'resultado-reuniao'));

-- 2) Resultado da reunião: no máximo UM por reunião (o que muda é atualizado, nunca duplicado).
create table if not exists public.caju_reuniao_resultados (
  id                    uuid        primary key default gen_random_uuid(),
  agendamento_id        uuid        not null unique references public.caju_agendamentos (id) on delete cascade,
  lead_id               uuid        references public.caju_crm_leads (id) on delete set null,
  resultado             text        not null,
  servico               text,                                             -- o que foi vendido (ou o que se espera vender)
  valor_centavos        bigint,
  forma                 text,
  parcelas              integer,
  motivo                text,                                             -- anotação da equipe (por que não vendeu / o que ficou combinado)
  fechamento_em         date,                                             -- venda agendada: o dia combinado para fechar
  venda_id              uuid        references public.caju_crm_vendas (id) on delete set null,
  motivo_cliente        text,                                             -- o que o cliente disse (follow-up ou equipe): preco, momento, socio…
  followup_auto         boolean     not null default false,               -- a SDR IA faz o follow-up desta reunião?
  fechamento_avisado_em timestamptz,                                      -- aviso do dia de fechar já enviado (uma vez só)
  registrado_por        text        not null,
  registrado_em         timestamptz not null default now(),
  atualizado_em         timestamptz not null default now(),
  constraint caju_res_resultado check (resultado in ('vendeu', 'nao-vendeu', 'venda-agendada')),
  constraint caju_res_servico   check (servico is null or char_length(servico) between 1 and 120),
  constraint caju_res_valor     check (valor_centavos is null or valor_centavos between 1 and 100000000000),
  constraint caju_res_forma     check (forma is null or forma in ('pix', 'cartao-credito', 'cartao-debito', 'boleto', 'transferencia', 'dinheiro', 'outro')),
  constraint caju_res_parcelas  check (parcelas is null or parcelas between 1 and 60),
  constraint caju_res_motivo    check (motivo is null or char_length(motivo) <= 500),
  constraint caju_res_motivo_cl check (motivo_cliente is null or motivo_cliente in ('preco', 'momento', 'socio', 'concorrente', 'duvida', 'sem-interesse', 'outro')),
  constraint caju_res_por       check (char_length(registrado_por) between 3 and 254),
  -- vendeu: precisa dizer o que e quanto; venda agendada: precisa do dia
  constraint caju_res_vendeu    check (resultado <> 'vendeu' or (servico is not null and valor_centavos is not null)),
  constraint caju_res_agendada  check (resultado <> 'venda-agendada' or fechamento_em is not null)
);
create index if not exists caju_res_fechar on public.caju_reuniao_resultados (fechamento_em) where resultado = 'venda-agendada';
create index if not exists caju_res_lead   on public.caju_reuniao_resultados (lead_id);

-- 3) Follow-up automático (uma conversa por vez por número). Não guarda texto de mensagem (ficam, cifradas, nas conversas do WhatsApp).
-- Sem `delete` para o app: o "pare" do cliente vale para sempre e `numeroBloqueado` também lê esta tabela.
create table if not exists public.caju_followups (
  id                 uuid        primary key default gen_random_uuid(),
  chave              text        not null,
  numero             text        not null,
  agendamento_id     uuid        references public.caju_agendamentos (id) on delete set null,
  lead_id            uuid        references public.caju_crm_leads (id) on delete set null,
  nome               text        not null default '',
  responsavel_email  text        not null,
  estado             text        not null default 'pendente',
  motivo_fim         text,
  contexto           jsonb       not null default '{}'::jsonb,
  toques             integer     not null default 0,
  msgs_bot           integer     not null default 0,
  tentativas_envio   integer     not null default 0,
  proximo_em         timestamptz,
  ultima_nossa_msg   text,
  ultima_nossa_em    timestamptz,
  ultima_cliente_em  timestamptz,
  criado_em          timestamptz not null default now(),
  atualizado_em      timestamptz not null default now(),
  constraint caju_fu_estado  check (estado in ('pendente', 'enviando', 'aguardando', 'conversando', 'encerrado')),
  constraint caju_fu_motivo  check (motivo_fim is null or motivo_fim in ('pediu-parar', 'recusou', 'sem-resposta', 'expirou', 'equipe-assumiu', 'passou-para-equipe', 'sem-whatsapp', 'falha-envio', 'vendeu', 'venda-agendada', 'retorno-marcado', 'reuniao-marcada', 'resultado-mudou')),
  constraint caju_fu_numero  check (numero ~ '^[0-9]{10,15}$' and chave ~ '^[0-9]{10,15}$'),
  constraint caju_fu_textos  check (char_length(nome) <= 200 and char_length(responsavel_email) between 3 and 254),
  constraint caju_fu_contagens check (toques between 0 and 20 and msgs_bot between 0 and 100 and tentativas_envio between 0 and 20),
  constraint caju_fu_fim     check ((estado = 'encerrado') = (motivo_fim is not null))
);
create unique index if not exists caju_fu_ativo   on public.caju_followups (chave) where estado <> 'encerrado';
create index        if not exists caju_fu_chave   on public.caju_followups (chave, criado_em desc);
create index        if not exists caju_fu_devidos on public.caju_followups (proximo_em) where estado <> 'encerrado';
create index        if not exists caju_fu_agenda  on public.caju_followups (agendamento_id);

alter table public.caju_reuniao_resultados enable row level security;
alter table public.caju_followups          enable row level security;
revoke all on public.caju_reuniao_resultados from anon, authenticated;
revoke all on public.caju_followups          from anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'caju_app') then
    grant select, insert, update on public.caju_reuniao_resultados to caju_app; -- o resultado muda (de "não vendeu" para "vendeu"), mas não se apaga
    grant select, insert, update on public.caju_followups          to caju_app;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_reuniao_resultados' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_reuniao_resultados for all to caju_app using (true) with check (true);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_followups' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_followups for all to caju_app using (true) with check (true);
    end if;
  end if;
end
$$;
