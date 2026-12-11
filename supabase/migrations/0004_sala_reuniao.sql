-- Cada agendamento ganha uma sala de reunião própria: um token secreto e imprevisível que vai no link (/reuniao/<sala>).
-- Linhas antigas recebem um token gerado aqui; as novas recebem do servidor.
-- A regra "WhatsApp obrigatório" (0003) é NOT VALID: vale para linhas novas e também para QUALQUER update, inclusive o
-- preenchimento abaixo. Por isso ela sai por um instante e volta idêntica no fim (tudo na mesma transação, e sem alterar
-- nenhum dado das linhas antigas além da coluna nova).
alter table public.caju_agendamentos drop constraint if exists caju_ag_whatsapp_obrigatorio;

alter table public.caju_agendamentos add column if not exists sala text;

update public.caju_agendamentos
   set sala = replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')
 where sala is null;

alter table public.caju_agendamentos alter column sala set not null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'caju_ag_sala') then
    alter table public.caju_agendamentos add constraint caju_ag_sala check (sala ~ '^[A-Za-z0-9_-]{32,64}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'caju_ag_whatsapp_obrigatorio') then
    alter table public.caju_agendamentos add constraint caju_ag_whatsapp_obrigatorio check (whatsapp is not null) not valid;
  end if;
end
$$;

create unique index if not exists caju_ag_sala_unica on public.caju_agendamentos (sala);
