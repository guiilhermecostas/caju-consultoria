-- Metas rastreáveis da equipe (tarefa com alvo, prazo e responsável). Só cria objetos caju_* (projeto Supabase compartilhado). Idempotente.
create table if not exists public.caju_metas (
  id                uuid        primary key default gen_random_uuid(),
  titulo            text        not null,
  descricao         text        not null default '',
  responsavel_email text        not null,
  responsavel_nome  text        not null,
  tipo              text        not null,
  alvo              int         not null,
  nicho             text,
  regiao            text,
  inicio            date        not null,
  prazo             date        not null,
  progresso_manual  int         not null default 0,
  cancelada_em      timestamptz,
  criado_por        text        not null,
  criado_em         timestamptz not null default now(),
  atualizado_em     timestamptz not null default now(),
  constraint caju_metas_titulo   check (char_length(titulo) between 3 and 120),
  constraint caju_metas_desc     check (char_length(descricao) <= 1000),
  constraint caju_metas_tipo     check (tipo in ('manual', 'abordagens', 'leads_novos', 'vendas')),
  constraint caju_metas_alvo     check (alvo between 1 and 100000),
  constraint caju_metas_nicho    check (nicho is null or char_length(nicho) <= 80),
  constraint caju_metas_regiao   check (regiao is null or char_length(regiao) <= 100),
  constraint caju_metas_datas    check (prazo >= inicio and prazo <= inicio + 366),
  constraint caju_metas_progresso check (progresso_manual between 0 and 100000),
  constraint caju_metas_email    check (char_length(responsavel_email) between 3 and 254)
);

create index if not exists caju_metas_responsavel on public.caju_metas (responsavel_email, prazo);

alter table public.caju_metas enable row level security;
revoke all on public.caju_metas from anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'caju_app') then
    grant select, insert, update, delete on public.caju_metas to caju_app;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_metas' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_metas for all to caju_app using (true) with check (true);
    end if;
  end if;
end
$$;
