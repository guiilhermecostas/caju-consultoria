-- WhatsApp passa a ser obrigatório em novos agendamentos.
-- "not valid": vale para linhas novas e não mexe nas que já existem (que podem ter vindo sem WhatsApp).
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'caju_ag_whatsapp_obrigatorio') then
    alter table public.caju_agendamentos add constraint caju_ag_whatsapp_obrigatorio check (whatsapp is not null) not valid;
  end if;
end
$$;
