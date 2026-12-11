-- Salas criadas na hora pelo painel (reunião sem agendamento). Cada sala tem um token secreto e uma validade.
create table if not exists public.caju_salas (
  sala      text primary key check (sala ~ '^[A-Za-z0-9_-]{32,64}$'),
  criada_em timestamptz not null default now(),
  expira_em timestamptz not null,
  check (expira_em > criada_em)
);
create index if not exists caju_salas_expira on public.caju_salas (expira_em);

-- Mesma segurança das outras tabelas caju_*: RLS ligada, nada para anon/authenticated, tudo só para o usuário do servidor.
alter table public.caju_salas enable row level security;
revoke all on public.caju_salas from anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'caju_app') then
    grant select, insert, update, delete on public.caju_salas to caju_app;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_salas' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_salas for all to caju_app using (true) with check (true);
    end if;
  end if;
end
$$;
