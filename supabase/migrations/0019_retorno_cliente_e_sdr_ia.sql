-- 1) Aviso AUTOMÁTICO ao cliente, pelo WhatsApp, 30 min antes do retorno combinado. `cliente_avisado_em` é o "já avisei":
--    a reserva é atômica no servidor (update ... where cliente_avisado_em is null), então nunca sai duas vezes.
alter table public.caju_crm_retornos add column if not exists cliente_avisado_em timestamptz;

-- 2) SDR IA: o chat da equipe com a IA e o que ela aprendeu. Só cria objetos caju_* (projeto Supabase compartilhado). Idempotente.
-- 2a) Conversa: TUDO fica guardado. Sem update nem delete para o app (o histórico não se reescreve).
create table if not exists public.caju_sdria_mensagens (
  id          uuid        primary key default gen_random_uuid(),
  autor_email text        not null,
  autor_nome  text        not null default '',
  papel       text        not null,
  texto       text        not null,
  criado_em   timestamptz not null default now(),
  constraint caju_sdria_msg_papel  check (papel in ('equipe', 'ia')),
  constraint caju_sdria_msg_texto  check (char_length(texto) between 1 and 12000),
  constraint caju_sdria_msg_autor  check (char_length(autor_email) between 3 and 254 and char_length(autor_nome) <= 200)
);
create index if not exists caju_sdria_msg_tempo on public.caju_sdria_mensagens (criado_em);

-- 2b) Conhecimento: o que a equipe ensinou (notas, sites, vídeos) e o que a IA aprendeu ou quer testar com os clientes.
-- A equipe edita, liga/desliga e apaga; o texto entra no pedido da IA que conversa com os clientes (nunca como ordem: ver prospeccao-ia.js).
create table if not exists public.caju_sdria_conhecimento (
  id            uuid        primary key default gen_random_uuid(),
  tipo          text        not null,
  titulo        text        not null,
  texto         text        not null,
  fonte_url     text,
  origem        text        not null default 'equipe',
  ativo         boolean     not null default true,
  criado_por    text        not null,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint caju_sdria_con_tipo   check (tipo in ('nota', 'site', 'video', 'aprendizado', 'experimento')),
  constraint caju_sdria_con_titulo check (char_length(titulo) between 1 and 120),
  constraint caju_sdria_con_texto  check (char_length(texto) between 1 and 4000),
  constraint caju_sdria_con_fonte  check (fonte_url is null or (char_length(fonte_url) <= 500 and fonte_url ~ '^https?://')),
  constraint caju_sdria_con_origem check (origem in ('equipe', 'ia')),
  constraint caju_sdria_con_autor  check (char_length(criado_por) between 3 and 254)
);
create index if not exists caju_sdria_con_ativo on public.caju_sdria_conhecimento (ativo, atualizado_em desc);

alter table public.caju_sdria_mensagens enable row level security;
alter table public.caju_sdria_conhecimento enable row level security;
revoke all on public.caju_sdria_mensagens from anon, authenticated;
revoke all on public.caju_sdria_conhecimento from anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'caju_app') then
    grant select, insert on public.caju_sdria_mensagens to caju_app;                          -- sem update/delete
    grant select, insert, update, delete on public.caju_sdria_conhecimento to caju_app;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_sdria_mensagens' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_sdria_mensagens for all to caju_app using (true) with check (true);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_sdria_conhecimento' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_sdria_conhecimento for all to caju_app using (true) with check (true);
    end if;
  end if;
end
$$;
