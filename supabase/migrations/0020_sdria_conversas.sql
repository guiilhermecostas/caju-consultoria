-- SDR IA: várias conversas (como num chat de IA), PÚBLICAS para toda a equipe. Cada mensagem passa a pertencer a uma conversa.
-- Só cria/altera objetos caju_* (projeto Supabase compartilhado). Idempotente e sem apagar dados: o que já foi conversado vira
-- a "Conversa inicial". A conversa nunca se apaga (caju_app só lê, cria e atualiza a hora da última mensagem).
create table if not exists public.caju_sdria_conversas (
  id               uuid        primary key default gen_random_uuid(),
  titulo           text        not null,
  criada_por_email text        not null,
  criada_por_nome  text        not null default '',
  criada_em        timestamptz not null default now(),
  atualizada_em    timestamptz not null default now(),
  constraint caju_sdria_conv_titulo check (char_length(titulo) between 1 and 120),
  constraint caju_sdria_conv_autor  check (char_length(criada_por_email) between 3 and 254 and char_length(criada_por_nome) <= 200)
);
create index if not exists caju_sdria_conv_recente on public.caju_sdria_conversas (atualizada_em desc);

alter table public.caju_sdria_mensagens add column if not exists conversa_id uuid references public.caju_sdria_conversas (id);

do $$
declare nova uuid;
begin
  if exists (select 1 from public.caju_sdria_mensagens where conversa_id is null) then
    insert into public.caju_sdria_conversas (titulo, criada_por_email, criada_por_nome, criada_em, atualizada_em)
    select 'Conversa inicial',
           coalesce((select autor_email from public.caju_sdria_mensagens where papel = 'equipe' order by criado_em limit 1), 'sdr-ia@caju'),
           coalesce((select autor_nome from public.caju_sdria_mensagens where papel = 'equipe' order by criado_em limit 1), ''),
           min(criado_em), max(criado_em)
    from public.caju_sdria_mensagens where conversa_id is null
    returning id into nova;
    update public.caju_sdria_mensagens set conversa_id = nova where conversa_id is null;
  end if;
end
$$;

alter table public.caju_sdria_mensagens alter column conversa_id set not null;
create index if not exists caju_sdria_msg_conversa on public.caju_sdria_mensagens (conversa_id, criado_em);

alter table public.caju_sdria_conversas enable row level security;
revoke all on public.caju_sdria_conversas from anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'caju_app') then
    grant select, insert, update on public.caju_sdria_conversas to caju_app; -- sem delete: o histórico não se apaga
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_sdria_conversas' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_sdria_conversas for all to caju_app using (true) with check (true);
    end if;
  end if;
end
$$;
