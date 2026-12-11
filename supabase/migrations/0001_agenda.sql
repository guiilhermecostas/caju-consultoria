-- Caju Consultoria · agenda + login do admin
-- Segurança: RLS ligada e SEM políticas = anon/authenticated não leem nem escrevem nada.
-- Só o servidor (chave service_role, nunca exposta ao navegador) acessa estas tabelas.

-- ───────── agendamentos ─────────
create table if not exists public.caju_agendamentos (
  id               uuid primary key default gen_random_uuid(),
  inicio           timestamptz not null,
  fim              timestamptz not null,
  status           text        not null default 'confirmado',
  nome             text        not null,
  empresa          text        not null,
  instagram        text        not null,
  equipe           text        not null,
  faturamento      text        not null,
  dor              text        not null,
  email            text        not null,
  whatsapp         text,
  interesse        text,
  email_enviado    boolean     not null default false,
  criado_em        timestamptz not null default now(),
  cancelado_em     timestamptz,

  constraint caju_ag_status      check (status in ('confirmado', 'cancelado')),
  constraint caju_ag_nome        check (char_length(nome) between 3 and 120),
  constraint caju_ag_empresa     check (char_length(empresa) between 2 and 120),
  constraint caju_ag_instagram   check (instagram = 'N/A' or instagram ~ '^[A-Za-z0-9._]{1,30}$'),
  constraint caju_ag_equipe      check (equipe in ('1', '2-5', '6-10', '11-25', '26+')),
  constraint caju_ag_faturamento check (faturamento in ('0-5k', '5k-10k', '10k-30k', '30k-50k', '50k-100k', '100k-250k', '250k-500k', '500k-1M', '1M+')),
  constraint caju_ag_dor         check (char_length(dor) between 10 and 1000),
  constraint caju_ag_email       check (char_length(email) between 5 and 254),
  constraint caju_ag_whatsapp    check (whatsapp is null or whatsapp ~ '^[0-9]{10,13}$'),
  constraint caju_ag_interesse   check (interesse is null or char_length(interesse) <= 60),
  constraint caju_ag_duracao     check (fim = inicio + interval '30 minutes'),
  constraint caju_ag_grade       check (extract(minute from inicio) in (0, 30) and extract(second from inicio) = 0)
);

-- Duas pessoas NUNCA ficam com o mesmo horário: o próprio banco recusa (erro 23505).
-- É parcial: um horário cancelado volta a ficar livre.
create unique index if not exists caju_ag_horario_unico on public.caju_agendamentos (inicio) where status = 'confirmado';
create index if not exists caju_ag_inicio_idx on public.caju_agendamentos (inicio);
create index if not exists caju_ag_email_idx on public.caju_agendamentos (email) where status = 'confirmado';

-- ───────── login do admin por código de e-mail ─────────
create table if not exists public.caju_admin_codigos (
  id           uuid primary key default gen_random_uuid(),
  email        text        not null,
  codigo_hash  text        not null, -- HMAC do código; o código em si nunca é salvo
  tentativas   integer     not null default 0,
  criado_em    timestamptz not null default now(),
  expira_em    timestamptz not null,
  usado_em     timestamptz
);
create index if not exists caju_admin_codigos_email_idx on public.caju_admin_codigos (email, criado_em desc);

create table if not exists public.caju_admin_sessoes (
  token_hash  text primary key, -- SHA-256 do token do cookie; o token em si nunca é salvo
  email       text        not null,
  criado_em   timestamptz not null default now(),
  expira_em   timestamptz not null
);
create index if not exists caju_admin_sessoes_expira_idx on public.caju_admin_sessoes (expira_em);

-- ───────── funções atômicas (sem corrida entre tentativas simultâneas) ─────────
-- Cria um código novo, invalida os anteriores e respeita o limite por hora. Retorna false se passou do limite.
create or replace function public.caju_admin_novo_codigo(p_email text, p_hash text, p_expira_em timestamptz, p_max_hora integer)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_recentes integer;
begin
  perform pg_advisory_xact_lock(hashtext('caju_admin_codigo:' || p_email));
  select count(*) into v_recentes
    from public.caju_admin_codigos
   where email = p_email and criado_em > now() - interval '1 hour';
  if v_recentes >= p_max_hora then
    return false;
  end if;
  update public.caju_admin_codigos set usado_em = now() where email = p_email and usado_em is null;
  insert into public.caju_admin_codigos (email, codigo_hash, expira_em) values (p_email, p_hash, p_expira_em);
  return true;
end;
$$;

-- Confere o código. Cada erro gasta uma tentativa (máx. 5); o "for update" serializa tentativas paralelas.
create or replace function public.caju_admin_tentar_codigo(p_email text, p_hash text)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_id   uuid;
  v_hash text;
begin
  select id, codigo_hash into v_id, v_hash
    from public.caju_admin_codigos
   where email = p_email and usado_em is null and expira_em > now() and tentativas < 5
   order by criado_em desc
   limit 1
   for update;
  if v_id is null then
    return false;
  end if;
  if v_hash = p_hash then
    update public.caju_admin_codigos set usado_em = now() where id = v_id;
    return true;
  end if;
  update public.caju_admin_codigos set tentativas = tentativas + 1 where id = v_id;
  return false;
end;
$$;

-- ───────── permissões ─────────
alter table public.caju_agendamentos  enable row level security;
alter table public.caju_admin_codigos enable row level security;
alter table public.caju_admin_sessoes enable row level security;

revoke all on public.caju_agendamentos, public.caju_admin_codigos, public.caju_admin_sessoes from anon, authenticated;
revoke execute on function public.caju_admin_novo_codigo(text, text, timestamptz, integer) from public, anon, authenticated;
revoke execute on function public.caju_admin_tentar_codigo(text, text) from public, anon, authenticated;
grant execute on function public.caju_admin_novo_codigo(text, text, timestamptz, integer) to service_role;
grant execute on function public.caju_admin_tentar_codigo(text, text) to service_role;
