-- Usuário do servidor da Caju: conecta direto no Postgres e SÓ enxerga as tabelas caju_*.
-- Não é superusuário, não ignora RLS e não recebe permissão em nenhuma outra tabela do projeto.
-- A senha NÃO fica aqui: é definida à parte (ALTER ROLE ... PASSWORD) e vive só no .env do servidor.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'caju_app') then
    create role caju_app login nosuperuser nocreatedb nocreaterole noinherit nobypassrls connection limit 10;
  end if;
end
$$;

alter role caju_app set statement_timeout = '10s';
alter role caju_app set idle_in_transaction_session_timeout = '15s';

grant usage on schema public to caju_app;
grant select, insert, update, delete on public.caju_agendamentos, public.caju_admin_codigos, public.caju_admin_sessoes to caju_app;
grant execute on function public.caju_admin_novo_codigo(text, text, timestamptz, integer) to caju_app;
grant execute on function public.caju_admin_tentar_codigo(text, text) to caju_app;

-- RLS continua ligada: sem política, ninguém lê. Estas políticas liberam SÓ o caju_app.
do $$
declare
  t text;
begin
  foreach t in array array['caju_agendamentos', 'caju_admin_codigos', 'caju_admin_sessoes'] loop
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = 'caju_app_total') then
      execute format('create policy caju_app_total on public.%I for all to caju_app using (true) with check (true)', t);
    end if;
  end loop;
end
$$;
