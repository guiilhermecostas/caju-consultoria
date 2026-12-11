-- Ligações feitas pelo painel (Twilio). Guarda quem ligou, para qual número, quanto durou e o resultado.
-- NÃO guarda áudio (a ligação não é gravada). Só cria objetos caju_* (projeto Supabase compartilhado). Idempotente.
create table if not exists public.caju_ligacoes (
  id            uuid        primary key default gen_random_uuid(),
  lead_id       uuid        references public.caju_crm_leads (id) on delete set null,
  numero        text        not null,
  nome          text        not null default '',
  membro_email  text        not null,
  membro_nome   text        not null default '',
  status        text        not null default 'preparada',
  call_sid      text,
  duracao_s     integer     not null default 0,
  resultado     text,
  nota          text        not null default '',
  criado_em     timestamptz not null default now(),
  iniciada_em   timestamptz,
  encerrada_em  timestamptz,
  constraint caju_ligacoes_status    check (status in ('preparada', 'chamando', 'atendida', 'nao-atendida', 'ocupado', 'cancelada', 'falhou')),
  constraint caju_ligacoes_resultado check (resultado is null or resultado in ('conversou', 'ligar-depois', 'caixa-postal', 'nao-atendeu', 'numero-errado')),
  constraint caju_ligacoes_numero    check (numero ~ '^\+55[0-9]{10,11}$'),
  constraint caju_ligacoes_nota      check (char_length(nota) <= 300 and char_length(nome) <= 200 and char_length(membro_nome) <= 200),
  constraint caju_ligacoes_duracao   check (duracao_s between 0 and 86400),
  constraint caju_ligacoes_email     check (char_length(membro_email) between 3 and 254)
);

create index if not exists caju_ligacoes_criado on public.caju_ligacoes (criado_em desc);
create index if not exists caju_ligacoes_numero on public.caju_ligacoes (numero, criado_em desc);

alter table public.caju_ligacoes enable row level security;
revoke all on public.caju_ligacoes from anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'caju_app') then
    grant select, insert, update on public.caju_ligacoes to caju_app; -- sem delete: o registro de ligações não se apaga pelo painel
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_ligacoes' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_ligacoes for all to caju_app using (true) with check (true);
    end if;
  end if;
end
$$;
