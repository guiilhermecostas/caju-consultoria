-- Modo SDR da SDR IA: prospecção automática (1 empresa nova a cada 10 minutos) com um site pré-pronto feito a partir do Instagram.
-- Só cria objetos caju_* (projeto Supabase compartilhado). Idempotente. Aplicar ANTES de publicar o código.
--
-- 1) caju_sdrauto_config  uma linha só (id = 1): ligado/desligado, o que buscar e quando começa o próximo preparo.
-- 2) caju_sdrauto_fila    cada empresa candidata: em que ponto está, o site criado e o link curto enviado. Nunca se apaga
--                         (uma empresa descartada continua registrada: não é sugerida de novo).
-- 3) caju_links           link curto próprio (/l/<código>) que leva ao site pré-pronto; conta quantas vezes foi aberto.

create table if not exists public.caju_sdrauto_config (
  id                smallint    primary key default 1,
  ligado            boolean     not null default false,                   -- começa DESLIGADO
  segmento          text        not null default '',
  regiao            text        not null default '',
  filtros           jsonb       not null default '{}'::jsonb,             -- só os filtros extras (site próprio, seguidores, avaliações); Instagram, WhatsApp e "aberta agora" são sempre obrigatórios
  responsavel_email text,                                                 -- quem ligou: é o "SDR" dos contatos criados e quem recebe os avisos
  proximo_em        timestamptz,                                          -- não começa outro preparo antes disto (cadência de 10 min)
  atualizado_em     timestamptz not null default now(),
  constraint caju_sdrauto_unica   check (id = 1),
  constraint caju_sdrauto_textos  check (char_length(segmento) <= 80 and char_length(regiao) <= 100),
  constraint caju_sdrauto_resp    check (responsavel_email is null or char_length(responsavel_email) between 3 and 254)
);

create table if not exists public.caju_sdrauto_fila (
  id             uuid        primary key default gen_random_uuid(),
  chave          text        not null,                                    -- WhatsApp normalizado (chaveZap): compara com ou sem o 9
  nome           text        not null,
  empresa        jsonb       not null,                                    -- o cartão da busca (já higienizado pelo servidor)
  nicho          text,
  regiao         text,
  estado         text        not null default 'espera',
  motivo         text,                                                    -- só quando descartada
  tentativas     integer     not null default 0,
  site_slug      text,                                                    -- identificador do site no painel do parceiro
  site_url       text,                                                    -- endereço público do site pré-pronto
  link_codigo    text,                                                    -- link curto enviado ao cliente
  prospeccao_id  uuid        references public.caju_prospeccoes (id) on delete set null,
  criado_em      timestamptz not null default now(),
  atualizado_em  timestamptz not null default now(),
  constraint caju_sdrauto_estado   check (estado in ('espera', 'criando', 'site-pronto', 'enviada', 'descartada')),
  constraint caju_sdrauto_motivo   check (motivo is null or motivo in ('no-crm', 'bloqueado', 'reuniao-marcada', 'em-followup', 'contatada-recentemente', 'sem-whatsapp', 'falha-site', 'expirou', 'busca-mudou')),
  constraint caju_sdrauto_fim      check ((estado = 'descartada') = (motivo is not null)),
  constraint caju_sdrauto_chave    check (chave ~ '^[0-9]{10,15}$'),
  constraint caju_sdrauto_contagem check (tentativas between 0 and 20),
  constraint caju_sdrauto_nome     check (char_length(nome) between 1 and 200),
  constraint caju_sdrauto_site     check (site_url is null or site_url ~ '^https://')
);
-- Uma empresa não entra duas vezes na fila (descartada não conta: a decisão dela já foi tomada, mas ela continua registrada abaixo).
create unique index if not exists caju_sdrauto_chave_ativa on public.caju_sdrauto_fila (chave) where estado <> 'descartada';
create index        if not exists caju_sdrauto_estado      on public.caju_sdrauto_fila (estado, criado_em);
create index        if not exists caju_sdrauto_chave       on public.caju_sdrauto_fila (chave);

create table if not exists public.caju_links (
  codigo         text        primary key,
  destino        text        not null,
  cliques        integer     not null default 0,
  ultimo_clique  timestamptz,
  criado_em      timestamptz not null default now(),
  constraint caju_links_codigo  check (codigo ~ '^[0-9A-Za-z]{6,16}$'),
  constraint caju_links_destino check (destino ~ '^https://' and char_length(destino) <= 300),
  constraint caju_links_cliques check (cliques >= 0)
);

alter table public.caju_sdrauto_config enable row level security;
alter table public.caju_sdrauto_fila   enable row level security;
alter table public.caju_links          enable row level security;
revoke all on public.caju_sdrauto_config from anon, authenticated;
revoke all on public.caju_sdrauto_fila   from anon, authenticated;
revoke all on public.caju_links          from anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'caju_app') then
    grant select, insert, update on public.caju_sdrauto_config to caju_app;
    grant select, insert, update on public.caju_sdrauto_fila   to caju_app; -- sem delete: o histórico de quem já foi sugerido não se apaga
    grant select, insert, update on public.caju_links          to caju_app;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_sdrauto_config' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_sdrauto_config for all to caju_app using (true) with check (true);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_sdrauto_fila' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_sdrauto_fila for all to caju_app using (true) with check (true);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_links' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_links for all to caju_app using (true) with check (true);
    end if;
  end if;
end
$$;
