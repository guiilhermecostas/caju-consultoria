-- Retornos agendados do CRM ("ligar de novo ao cliente neste dia e horário"). Só cria objetos caju_* (projeto Supabase compartilhado). Idempotente.
create table if not exists public.caju_crm_retornos (
  id                uuid        primary key default gen_random_uuid(),
  lead_id           uuid        not null references public.caju_crm_leads (id) on delete cascade,
  quando            timestamptz not null,
  nota              text        not null default '',
  responsavel_email text        not null,
  criado_por        text        not null,
  feito_em          timestamptz,
  feito_por         text,
  criado_em         timestamptz not null default now(),
  atualizado_em     timestamptz not null default now(),
  constraint caju_crm_retornos_nota  check (char_length(nota) <= 300),
  constraint caju_crm_retornos_email check (char_length(responsavel_email) between 3 and 254 and char_length(criado_por) between 3 and 254),
  constraint caju_crm_retornos_feito check ((feito_em is null) = (feito_por is null))
);

create index if not exists caju_crm_retornos_lead on public.caju_crm_retornos (lead_id);
create index if not exists caju_crm_retornos_pendentes on public.caju_crm_retornos (quando) where feito_em is null;

alter table public.caju_crm_retornos enable row level security;
revoke all on public.caju_crm_retornos from anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'caju_app') then
    grant select, insert, update, delete on public.caju_crm_retornos to caju_app;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_crm_retornos' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_crm_retornos for all to caju_app using (true) with check (true);
    end if;
  end if;
end
$$;
