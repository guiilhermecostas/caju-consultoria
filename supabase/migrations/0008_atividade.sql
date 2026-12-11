-- Contador de tempo e atividade da equipe no painel (entrada/saída, áreas abertas, cliques por NOME do botão, tempo ativo).
-- Nunca guarda o que a pessoa digita. Só cria objetos caju_* (o projeto Supabase é compartilhado com outro sistema).
create table if not exists public.caju_atividade (
  id         uuid primary key default gen_random_uuid(),
  email      text not null,
  nome       text not null,
  tipo       text not null,
  secao      text,
  alvo       text,
  em         timestamptz not null,
  criado_em  timestamptz not null default now(),
  constraint caju_atividade_tipo  check (tipo in ('entrada', 'saida', 'navegacao', 'clique', 'ativo')),
  constraint caju_atividade_secao check (secao is null or secao in ('reunioes', 'meet', 'sdr', 'crm', 'suporte', 'equipe', 'metas', 'atividade')),
  constraint caju_atividade_alvo  check (alvo is null or char_length(alvo) <= 80),
  constraint caju_atividade_email check (char_length(email) between 3 and 254)
);

create index if not exists caju_atividade_pessoa_em on public.caju_atividade (email, em);
create index if not exists caju_atividade_em on public.caju_atividade (em);

alter table public.caju_atividade enable row level security;
revoke all on public.caju_atividade from anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'caju_app') then
    grant select, insert, delete on public.caju_atividade to caju_app;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_atividade' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_atividade for all to caju_app using (true) with check (true);
    end if;
  end if;
end
$$;
