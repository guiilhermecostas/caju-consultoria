-- Conversas do WhatsApp (aba Suporte) guardadas por tempo limitado (90 dias por padrão; quem apaga é o servidor).
-- Antes viviam só na memória do servidor e sumiam a cada reinício/deploy.
-- O TEXTO das mensagens é cifrado pelo servidor (AES-256-GCM) antes de chegar aqui: o banco só vê texto ilegível.
-- Só cria objetos caju_* (projeto Supabase compartilhado). Idempotente.
create table if not exists public.caju_zap_conversas (
  id           text        primary key,                 -- '<digitos>-s' (telefone) ou '<digitos>-l' (id oculto do WhatsApp)
  jid          text        not null,
  numero       text,
  nome         text,
  dono_numero  text,                                    -- número do aparelho conectado quando a conversa chegou (se trocar de número, o antigo é apagado)
  nao_lidas    integer     not null default 0,
  ultimo_em    timestamptz not null,
  criado_em    timestamptz not null default now(),
  constraint caju_zap_conversas_id        check (id ~ '^[0-9]{5,20}-[sl]$'),
  constraint caju_zap_conversas_jid       check (char_length(jid) between 5 and 80),
  constraint caju_zap_conversas_nome      check (nome is null or char_length(nome) <= 80),
  constraint caju_zap_conversas_numero    check (numero is null or numero ~ '^[0-9]{5,20}$'),
  constraint caju_zap_conversas_dono      check (dono_numero is null or dono_numero ~ '^[0-9]{5,20}$'),
  constraint caju_zap_conversas_nao_lidas check (nao_lidas between 0 and 100000)
);

create table if not exists public.caju_zap_mensagens (
  chat_id        text        not null references public.caju_zap_conversas (id) on delete cascade,
  msg_id         text        not null,
  de_mim         boolean     not null,
  texto_cifrado  text        not null,
  midia          boolean     not null default false,
  em             timestamptz not null,
  primary key (chat_id, msg_id),
  constraint caju_zap_mensagens_msg_id check (char_length(msg_id) between 1 and 64),
  constraint caju_zap_mensagens_texto  check (char_length(texto_cifrado) between 1 and 30000)
);

create index if not exists caju_zap_conversas_ultimo on public.caju_zap_conversas (ultimo_em desc);
create index if not exists caju_zap_mensagens_chat   on public.caju_zap_mensagens (chat_id, em desc);
create index if not exists caju_zap_mensagens_em     on public.caju_zap_mensagens (em);

alter table public.caju_zap_conversas enable row level security;
alter table public.caju_zap_mensagens enable row level security;
revoke all on public.caju_zap_conversas from anon, authenticated;
revoke all on public.caju_zap_mensagens from anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'caju_app') then
    grant select, insert, update, delete on public.caju_zap_conversas to caju_app; -- delete: retenção de 90 dias e "Desconectar" apagam
    grant select, insert, update, delete on public.caju_zap_mensagens to caju_app;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_zap_conversas' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_zap_conversas for all to caju_app using (true) with check (true);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_zap_mensagens' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_zap_mensagens for all to caju_app using (true) with check (true);
    end if;
  end if;
end
$$;
