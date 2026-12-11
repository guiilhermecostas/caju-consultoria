-- Encaixe: reunião incluída pelo painel (pode ser no mesmo dia, sem o formulário de qualificação do site).
-- Só altera caju_agendamentos (tabela caju_*, projeto Supabase compartilhado). Idempotente e sem apagar dados.
alter table public.caju_agendamentos add column if not exists origem text not null default 'site';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'caju_ag_origem') then
    alter table public.caju_agendamentos add constraint caju_ag_origem check (origem in ('site', 'encaixe'));
  end if;
end
$$;

-- No encaixe não existe o questionário do site (Instagram, equipe, faturamento, dor): esses campos passam a aceitar nulo...
alter table public.caju_agendamentos alter column instagram drop not null;
alter table public.caju_agendamentos alter column equipe drop not null;
alter table public.caju_agendamentos alter column faturamento drop not null;
alter table public.caju_agendamentos alter column dor drop not null;

-- ...mas reservas do SITE continuam obrigadas a trazê-los (os CHECKs de formato acima seguem valendo quando há valor).
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'caju_ag_qualificacao_do_site') then
    alter table public.caju_agendamentos
      add constraint caju_ag_qualificacao_do_site
      check (origem = 'encaixe' or (instagram is not null and equipe is not null and faturamento is not null and dor is not null));
  end if;
end
$$;
