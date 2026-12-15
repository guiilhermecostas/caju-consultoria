-- Apresentação na reunião: a equipe guarda PDFs (aba Agendamento → Apresentação) e o anfitrião mostra um deles na sala.
-- Só cria objetos caju_* (projeto Supabase compartilhado) e amplia a regra de áreas do registro de atividade. Idempotente.
-- Aplicar ANTES de publicar o código.

-- 1) Os PDFs. O arquivo fica na própria linha (bytea); as listas nunca leem a coluna `pdf`.
create table if not exists public.caju_apresentacoes (
  id               uuid        primary key default gen_random_uuid(),
  titulo           text        not null,
  nome_arquivo     text        not null,
  pdf              bytea       not null,
  pdf_sha256       text        not null,
  tamanho          integer     not null,
  paginas          integer     not null,
  criado_por       text        not null,
  criado_por_nome  text        not null default '',
  criado_em        timestamptz not null default now(),
  atualizado_em    timestamptz not null default now(),
  constraint caju_apr_titulo  check (char_length(titulo) between 2 and 80),
  constraint caju_apr_nome    check (char_length(nome_arquivo) between 1 and 160),
  constraint caju_apr_tamanho check (tamanho between 1 and 16777216 and paginas between 1 and 200),
  constraint caju_apr_hash    check (pdf_sha256 ~ '^[0-9a-f]{64}$')
);
create index if not exists caju_apr_recentes on public.caju_apresentacoes (criado_em desc);

alter table public.caju_apresentacoes enable row level security;
revoke all on public.caju_apresentacoes from anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'caju_app') then
    grant select, insert, update, delete on public.caju_apresentacoes to caju_app; -- trocar o título e apagar (regras no servidor)
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_apresentacoes' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_apresentacoes for all to caju_app using (true) with check (true);
    end if;
  end if;
end
$$;

-- 2) O registro de atividade passa a aceitar a nova área (sem isto, navegar até ela daria erro 23514, como já aconteceu na 0023).
alter table public.caju_atividade drop constraint if exists caju_atividade_secao;
alter table public.caju_atividade add constraint caju_atividade_secao
  check (secao is null or secao in ('overview', 'reunioes', 'meet', 'apresentacao', 'sdr', 'crm', 'suporte', 'sdria', 'equipe', 'metas', 'atividade', 'kpi'));
