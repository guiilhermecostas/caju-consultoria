-- Lembretes de reunião enviados ao cliente (3 h, 1 h e 20 min antes, por e-mail e WhatsApp).
-- A chave (reunião, lembrete, canal) garante que o mesmo aviso nunca sai duas vezes, nem com dois processos rodando.
-- Só cria objetos caju_* (o projeto Supabase é compartilhado com outro sistema). Idempotente.
create table if not exists public.caju_lembretes (
  agendamento_id uuid        not null references public.caju_agendamentos (id) on delete cascade,
  tipo           text        not null,
  canal          text        not null,
  estado         text        not null,
  tentativas     int         not null default 1,
  atualizado_em  timestamptz not null default now(),
  primary key (agendamento_id, tipo, canal),
  constraint caju_lembretes_tipo   check (tipo in ('3h', '1h', '20min')),
  constraint caju_lembretes_canal  check (canal in ('email', 'whatsapp')),
  constraint caju_lembretes_estado check (estado in ('enviando', 'enviado', 'falhou', 'ignorado')),
  constraint caju_lembretes_tent   check (tentativas between 1 and 20)
);

alter table public.caju_lembretes enable row level security;
revoke all on public.caju_lembretes from anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'caju_app') then
    grant select, insert, update on public.caju_lembretes to caju_app;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_lembretes' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_lembretes for all to caju_app using (true) with check (true);
    end if;
  end if;
end
$$;
