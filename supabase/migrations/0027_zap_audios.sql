-- Áudios das conversas do WhatsApp (aba Suporte): ouvir o que o cliente mandou e o que a equipe enviou.
-- Os BYTES são cifrados pelo servidor (AES-256-GCM, domínio próprio) antes de chegar aqui: o banco só vê dados ilegíveis.
-- Somem junto com a mensagem (on delete cascade): mesma retenção de 90 dias, "Desconectar" e troca de número também apagam.
-- Só cria objetos caju_* (projeto Supabase compartilhado). Idempotente.
create table if not exists public.caju_zap_audios (
  chat_id   text        not null,
  msg_id    text        not null,
  mime      text        not null,
  segundos  integer     not null,
  dados     bytea       not null,                      -- cifrado (versão | iv | tag | áudio)
  criado_em timestamptz not null default now(),
  primary key (chat_id, msg_id),
  constraint caju_zap_audios_mensagem foreign key (chat_id, msg_id) references public.caju_zap_mensagens (chat_id, msg_id) on delete cascade,
  constraint caju_zap_audios_mime     check (mime ~ '^audio/[a-z0-9.+-]{2,30}$'),
  constraint caju_zap_audios_segundos check (segundos between 0 and 3600),
  constraint caju_zap_audios_tamanho  check (octet_length(dados) between 30 and 6000000)
);

alter table public.caju_zap_audios enable row level security;
revoke all on public.caju_zap_audios from anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'caju_app') then
    grant select, insert, delete on public.caju_zap_audios to caju_app; -- sem update: o áudio guardado não se reescreve
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_zap_audios' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_zap_audios for all to caju_app using (true) with check (true);
    end if;
  end if;
end
$$;
