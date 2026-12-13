-- Prospecção automática por WhatsApp depois de uma ligação que não foi atendida (SDR automático).
-- Uma linha por tentativa: guarda em que ponto a conversa está, quem ligou (a quem o retorno pertence), quando é a próxima ação
-- e, principalmente, quem pediu para NÃO ser procurado (esse bloqueio é permanente: por isso a tabela não tem `delete`).
-- NÃO guarda o texto das mensagens (elas ficam, cifradas, nas conversas do WhatsApp). Só cria objetos caju_* (projeto Supabase
-- compartilhado). Idempotente.
create table if not exists public.caju_prospeccoes (
  id                 uuid        primary key default gen_random_uuid(),
  chave              text        not null,                                  -- número normalizado (chaveZap): compara com ou sem o 9
  numero             text        not null,                                  -- só dígitos, com 55: o que o WhatsApp recebe
  lead_id            uuid        references public.caju_crm_leads (id) on delete set null,
  ligacao_id         uuid        references public.caju_ligacoes (id) on delete set null,
  nome               text        not null default '',
  responsavel_email  text        not null,
  estado             text        not null default 'abertura-pendente',
  motivo_fim         text,
  contexto           jsonb       not null default '{}'::jsonb,              -- fase da conversa e horários oferecidos
  toques             integer     not null default 0,                        -- lembretes enviados sem resposta
  msgs_bot           integer     not null default 0,
  tentativas_envio   integer     not null default 0,
  remarcacoes        integer     not null default 0,
  proximo_em         timestamptz,                                           -- quando o servidor deve agir de novo
  ultima_nossa_msg   text,
  ultima_nossa_em    timestamptz,
  ultima_cliente_em  timestamptz,
  lida_em            timestamptz,
  retorno_id         uuid        references public.caju_crm_retornos (id) on delete set null,
  criado_em          timestamptz not null default now(),
  atualizado_em      timestamptz not null default now(),
  constraint caju_prosp_estado  check (estado in ('abertura-pendente', 'enviando', 'aguardando', 'conversando', 'agendado', 'encerrado')),
  constraint caju_prosp_motivo  check (motivo_fim is null or motivo_fim in ('pediu-parar', 'recusou', 'sem-resposta', 'agendado', 'equipe-assumiu', 'sem-whatsapp', 'reuniao-marcada', 'passou-para-equipe', 'falha-envio', 'expirou')),
  constraint caju_prosp_numero  check (numero ~ '^[0-9]{10,15}$' and chave ~ '^[0-9]{10,15}$'),
  constraint caju_prosp_textos  check (char_length(nome) <= 200 and char_length(responsavel_email) between 3 and 254),
  constraint caju_prosp_contagens check (toques between 0 and 20 and msgs_bot between 0 and 100 and tentativas_envio between 0 and 20 and remarcacoes between 0 and 20),
  constraint caju_prosp_fim check ((estado = 'encerrado') = (motivo_fim is not null))
);

-- Uma ligação perdida gera no máximo UMA prospecção (o aviso da Twilio pode chegar repetido).
create unique index if not exists caju_prosp_ligacao on public.caju_prospeccoes (ligacao_id) where ligacao_id is not null;
-- Só uma conversa ativa por número: duas ligações perdidas seguidas não geram duas mensagens.
create unique index if not exists caju_prosp_ativa on public.caju_prospeccoes (chave) where estado <> 'encerrado';
create index if not exists caju_prosp_chave on public.caju_prospeccoes (chave, criado_em desc);
create index if not exists caju_prosp_devidas on public.caju_prospeccoes (proximo_em) where estado <> 'encerrado';

alter table public.caju_prospeccoes enable row level security;
revoke all on public.caju_prospeccoes from anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'caju_app') then
    grant select, insert, update on public.caju_prospeccoes to caju_app; -- sem delete: o bloqueio de quem pediu para parar não se apaga
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_prospeccoes' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_prospeccoes for all to caju_app using (true) with check (true);
    end if;
  end if;
end
$$;
