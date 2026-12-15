-- Contrato digital: a equipe anexa um PDF ao cliente do CRM (já com a assinatura da Caju), envia o link por e-mail e o representante
-- legal da empresa assina (CPF, RG frente e verso, verificação facial e assinatura desenhada). Só cria objetos caju_* (projeto
-- Supabase compartilhado). Idempotente. Aplicar ANTES de publicar o código.

-- 1) O contrato. O PDF original e o assinado ficam aqui; as fotos do representante ficam em outra tabela (e cifradas).
create table if not exists public.caju_contratos (
  id                   uuid        primary key default gen_random_uuid(),
  lead_id              uuid        not null references public.caju_crm_leads (id) on delete cascade,
  nome                 text        not null,
  pdf                  bytea       not null,
  pdf_sha256           text        not null,
  tamanho              integer     not null,
  paginas              integer     not null,
  status               text        not null default 'rascunho',
  -- quem assina pela Caju: copiado da configuração NA HORA em que o contrato é anexado (mudar a configuração depois não altera contratos antigos)
  caju_nome            text        not null,
  caju_cargo           text        not null,
  caju_assinatura      bytea       not null,
  caju_assinou_em      timestamptz not null default now(),
  -- envio: só o hash do token fica guardado (o link inteiro existe apenas no e-mail enviado)
  token_hash           text,
  enviado_para         text,
  enviado_em           timestamptz,
  expira_em            timestamptz,
  envios               integer     not null default 0,
  aberto_em            timestamptz,
  -- assinatura do representante legal
  signatario_nome      text,
  signatario_cpf       text,
  signatario_cargo     text,
  assinado_em          timestamptz,
  assinado_ip          text,
  assinado_agente      text,
  pdf_assinado         bytea,
  pdf_assinado_sha256  text,
  copias               integer     not null default 0,
  criado_por           text        not null,
  criado_por_nome      text        not null default '',
  criado_em            timestamptz not null default now(),
  atualizado_em        timestamptz not null default now(),
  constraint caju_ctr_status   check (status in ('rascunho', 'enviado', 'assinado', 'cancelado')),
  constraint caju_ctr_nome     check (char_length(nome) between 5 and 160),
  constraint caju_ctr_tamanho  check (tamanho between 1 and 8388608 and paginas between 1 and 150),
  constraint caju_ctr_hash     check (pdf_sha256 ~ '^[0-9a-f]{64}$' and (pdf_assinado_sha256 is null or pdf_assinado_sha256 ~ '^[0-9a-f]{64}$')),
  constraint caju_ctr_token    check (token_hash is null or token_hash ~ '^[0-9a-f]{64}$'),
  constraint caju_ctr_cpf      check (signatario_cpf is null or signatario_cpf ~ '^[0-9]{11}$'),
  constraint caju_ctr_envios   check (envios between 0 and 100 and copias between 0 and 100),
  -- enviado precisa de link, destinatário e prazo; assinado precisa de TODO o registro (não existe "meio assinado")
  constraint caju_ctr_enviado  check (status <> 'enviado' or (token_hash is not null and enviado_para is not null and expira_em is not null)),
  constraint caju_ctr_assinado check ((status = 'assinado') = (assinado_em is not null and signatario_nome is not null and signatario_cpf is not null and signatario_cargo is not null and pdf_assinado is not null and pdf_assinado_sha256 is not null))
);
create unique index if not exists caju_ctr_token_unico on public.caju_contratos (token_hash) where token_hash is not null;
create index        if not exists caju_ctr_lead        on public.caju_contratos (lead_id, criado_em desc);

-- 2) Fotos e assinatura do representante legal, CIFRADAS pelo servidor (AES-256-GCM): quem enxergar a tabela vê só texto ilegível.
-- Só inclusão: uma vez gravadas, não se alteram.
create table if not exists public.caju_contrato_provas (
  contrato_id  uuid        primary key references public.caju_contratos (id) on delete cascade,
  rg_frente    text        not null,
  rg_verso     text        not null,
  selfie       text        not null,
  assinatura   text        not null,
  criado_em    timestamptz not null default now(),
  constraint caju_prv_tamanho check (char_length(rg_frente) <= 4000000 and char_length(rg_verso) <= 4000000 and char_length(selfie) <= 4000000 and char_length(assinatura) <= 1000000)
);

-- 3) Trilha de eventos (quem fez o quê e quando). Só inclusão.
create table if not exists public.caju_contrato_eventos (
  id           bigint      generated always as identity primary key,
  contrato_id  uuid        not null references public.caju_contratos (id) on delete cascade,
  tipo         text        not null,
  por          text,
  ip           text,
  detalhes     jsonb       not null default '{}'::jsonb,
  em           timestamptz not null default now(),
  constraint caju_cev_tipo check (tipo in ('criado', 'enviado', 'aberto', 'assinado', 'copia-enviada', 'cancelado', 'provas-vistas', 'baixado'))
);
create index if not exists caju_cev_contrato on public.caju_contrato_eventos (contrato_id, em);

-- 4) Quem assina pela Caju (uma linha só): nome, cargo e a assinatura desenhada (PNG).
create table if not exists public.caju_contrato_config (
  id             smallint    primary key default 1,
  nome           text        not null,
  cargo          text        not null,
  assinatura     bytea       not null,
  atualizado_por text        not null,
  atualizado_em  timestamptz not null default now(),
  constraint caju_cfg_unica check (id = 1),
  constraint caju_cfg_texto check (char_length(nome) between 3 and 120 and char_length(cargo) between 2 and 80)
);

alter table public.caju_contratos         enable row level security;
alter table public.caju_contrato_provas   enable row level security;
alter table public.caju_contrato_eventos  enable row level security;
alter table public.caju_contrato_config   enable row level security;
revoke all on public.caju_contratos, public.caju_contrato_provas, public.caju_contrato_eventos, public.caju_contrato_config from anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'caju_app') then
    grant select, insert, update, delete on public.caju_contratos to caju_app; -- apagar só rascunho/cancelado (regra do servidor)
    grant select, insert on public.caju_contrato_provas  to caju_app;
    grant select, insert on public.caju_contrato_eventos to caju_app;
    grant select, insert, update on public.caju_contrato_config to caju_app;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_contratos' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_contratos for all to caju_app using (true) with check (true);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_contrato_provas' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_contrato_provas for all to caju_app using (true) with check (true);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_contrato_eventos' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_contrato_eventos for all to caju_app using (true) with check (true);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_contrato_config' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_contrato_config for all to caju_app using (true) with check (true);
    end if;
  end if;
end
$$;
