-- 1) Remarcar uma reunião (pelo atendimento automático do WhatsApp): o horário muda e os lembretes (3 h, 1 h, 20 min) precisam
--    valer para o horário NOVO. Para isso o papel caju_app apaga as linhas de lembrete daquela reunião (só dela, na mesma instrução
--    que muda o horário).
-- 2) Encaixe em QUALQUER minuto (ex.: 09:15, 04:10): a regra antiga caju_ag_grade (0001) só aceitava reuniões começando em :00 ou :30
--    e o banco recusaria o encaixe. Passa a exigir só segundos zerados; a duração (30 min) e o horário único continuam valendo.
-- Só altera objetos caju_* (projeto Supabase compartilhado). Idempotente.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'caju_app') then
    grant delete on public.caju_lembretes to caju_app;
  end if;

  if exists (select 1 from pg_constraint where conname = 'caju_ag_grade') then
    alter table public.caju_agendamentos drop constraint caju_ag_grade;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'caju_ag_segundos_zerados') then
    alter table public.caju_agendamentos add constraint caju_ag_segundos_zerados check (extract(second from inicio) = 0);
  end if;
end
$$;
