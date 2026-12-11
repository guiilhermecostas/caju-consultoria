-- Equipe convidada para o painel (acesso total ou filtrado por área) e CRM de leads.
-- Só CRIA objetos caju_*: não altera nem apaga nada de outro sistema do projeto. Pode rodar mais de uma vez.
-- O dono do painel é o e-mail de ADMIN_EMAIL (definido no servidor) e NÃO fica nesta tabela.

create table if not exists public.caju_membros (
  id            uuid primary key default gen_random_uuid(),
  email         text        not null,
  nome          text        not null,
  papel         text        not null default 'membro',
  funcao        text        not null default 'sdr',
  permissoes    text[]      not null default '{}',
  ativo         boolean     not null default true,
  convidado_por text,
  criado_em     timestamptz not null default now(),
  ultimo_acesso timestamptz,
  constraint caju_membros_email   check (email = lower(email) and char_length(email) between 5 and 254),
  constraint caju_membros_nome    check (char_length(nome) between 1 and 80),
  constraint caju_membros_papel   check (papel in ('admin', 'membro')),
  constraint caju_membros_funcao  check (funcao in ('sdr', 'closer', 'atendente', 'gestao')),
  constraint caju_membros_permissoes check (permissoes <@ array['reunioes', 'meet', 'sdr', 'crm', 'suporte']::text[])
);
create unique index if not exists caju_membros_email_unico on public.caju_membros (email);

create table if not exists public.caju_crm_leads (
  id            uuid primary key default gen_random_uuid(),
  chave         text        not null,
  nome          text        not null,
  categoria     text,
  endereco      text,
  whatsapp      text,
  telefone      text,
  instagram     text,
  seguidores    integer,
  site          text,
  cnpj          text,
  razao_social  text,
  socios        jsonb       not null default '[]'::jsonb,
  google_status text,
  origem        text        not null default 'sdr',
  etapa         text        not null default 'primeiro-contato',
  ordem         double precision not null default 0,
  sdr_email     text,
  closer_email  text,
  notas         text        not null default '',
  abordado_em   timestamptz,
  historico     jsonb       not null default '[]'::jsonb,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint caju_leads_chave     check (char_length(chave) between 3 and 200),
  constraint caju_leads_nome      check (char_length(nome) between 1 and 160),
  constraint caju_leads_categoria check (categoria is null or char_length(categoria) <= 120),
  constraint caju_leads_endereco  check (endereco is null or char_length(endereco) <= 300),
  constraint caju_leads_whatsapp  check (whatsapp is null or whatsapp ~ '^[0-9]{10,15}$'),
  constraint caju_leads_telefone  check (telefone is null or char_length(telefone) <= 40),
  constraint caju_leads_instagram check (instagram is null or instagram ~ '^[A-Za-z0-9._]{1,30}$'),
  constraint caju_leads_seguidores check (seguidores is null or seguidores between 0 and 2000000000),
  constraint caju_leads_site      check (site is null or char_length(site) <= 300),
  constraint caju_leads_cnpj      check (cnpj is null or cnpj ~ '^[0-9]{14}$'),
  constraint caju_leads_razao     check (razao_social is null or char_length(razao_social) <= 200),
  constraint caju_leads_google    check (google_status is null or google_status in ('on', 'off', 'desconhecido')),
  constraint caju_leads_origem    check (origem in ('sdr', 'manual')),
  constraint caju_leads_etapa     check (etapa in ('primeiro-contato', 'lead-quente', 'reuniao-agendada', 'vendido', 'recuperacao')),
  constraint caju_leads_sdr       check (sdr_email is null or char_length(sdr_email) <= 254),
  constraint caju_leads_closer    check (closer_email is null or char_length(closer_email) <= 254),
  constraint caju_leads_notas     check (char_length(notas) <= 4000),
  constraint caju_leads_socios    check (jsonb_typeof(socios) = 'array' and jsonb_array_length(socios) <= 12),
  constraint caju_leads_historico check (jsonb_typeof(historico) = 'array' and jsonb_array_length(historico) <= 100)
);
create unique index if not exists caju_leads_chave_unica on public.caju_crm_leads (chave);
create index if not exists caju_leads_etapa_idx on public.caju_crm_leads (etapa, ordem);
create index if not exists caju_leads_abordado_idx on public.caju_crm_leads (abordado_em) where abordado_em is not null;

-- Comentários e arquivos de cada lead (somem junto com o lead). Arquivos ficam no próprio banco (limite de 5 MB cada, conferido no servidor).
create table if not exists public.caju_crm_comentarios (
  id          uuid primary key default gen_random_uuid(),
  lead_id     uuid        not null references public.caju_crm_leads (id) on delete cascade,
  autor_email text        not null,
  autor_nome  text        not null,
  texto       text        not null,
  criado_em   timestamptz not null default now(),
  constraint caju_coment_texto check (char_length(texto) between 1 and 2000),
  constraint caju_coment_autor check (char_length(autor_email) <= 254 and char_length(autor_nome) <= 80)
);
create index if not exists caju_coment_lead_idx on public.caju_crm_comentarios (lead_id, criado_em);

create table if not exists public.caju_crm_arquivos (
  id          uuid primary key default gen_random_uuid(),
  lead_id     uuid        not null references public.caju_crm_leads (id) on delete cascade,
  nome        text        not null,
  tipo        text        not null,
  tamanho     integer     not null,
  conteudo    bytea       not null,
  enviado_por text        not null,
  criado_em   timestamptz not null default now(),
  constraint caju_arq_nome    check (char_length(nome) between 1 and 120),
  constraint caju_arq_tipo    check (char_length(tipo) between 3 and 100),
  constraint caju_arq_tamanho check (tamanho between 1 and 5242880 and tamanho = octet_length(conteudo)),
  constraint caju_arq_enviado check (char_length(enviado_por) <= 254)
);
create index if not exists caju_arq_lead_idx on public.caju_crm_arquivos (lead_id, criado_em);

-- Etiquetas livres (ex.: "Entregue", "Aguardando pagamento") que a equipe cria e aplica nos leads. A cor vem de uma lista fixa.
create table if not exists public.caju_crm_etiquetas (
  id        uuid primary key default gen_random_uuid(),
  nome      text        not null,
  cor       text        not null default 'cinza',
  criado_em timestamptz not null default now(),
  constraint caju_etiq_nome check (char_length(nome) between 1 and 30),
  constraint caju_etiq_cor  check (cor in ('laranja', 'amarelo', 'verde', 'azul', 'roxo', 'rosa', 'vermelho', 'cinza'))
);
create unique index if not exists caju_etiq_nome_unico on public.caju_crm_etiquetas (lower(nome));

create table if not exists public.caju_crm_lead_etiquetas (
  lead_id     uuid not null references public.caju_crm_leads (id) on delete cascade,
  etiqueta_id uuid not null references public.caju_crm_etiquetas (id) on delete cascade,
  primary key (lead_id, etiqueta_id)
);
create index if not exists caju_lead_etiq_idx on public.caju_crm_lead_etiquetas (etiqueta_id);

-- Checklists dentro do lead (ex.: "Antes da venda", "Pós-venda"), cada uma com suas tarefas.
create table if not exists public.caju_crm_checklists (
  id        uuid primary key default gen_random_uuid(),
  lead_id   uuid        not null references public.caju_crm_leads (id) on delete cascade,
  titulo    text        not null,
  criado_em timestamptz not null default now(),
  constraint caju_check_titulo check (char_length(titulo) between 1 and 60)
);
create index if not exists caju_check_lead_idx on public.caju_crm_checklists (lead_id, criado_em);

create table if not exists public.caju_crm_tarefas (
  id           uuid primary key default gen_random_uuid(),
  checklist_id uuid        not null references public.caju_crm_checklists (id) on delete cascade,
  texto        text        not null,
  feito        boolean     not null default false,
  feito_por    text,
  feito_em     timestamptz,
  criado_em    timestamptz not null default now(),
  constraint caju_tarefa_texto check (char_length(texto) between 1 and 200),
  constraint caju_tarefa_feito_por check (feito_por is null or char_length(feito_por) <= 80)
);
create index if not exists caju_tarefa_check_idx on public.caju_crm_tarefas (checklist_id, criado_em);

-- Vendas fechadas (valor em centavos + forma de pagamento) e suas parcelas com data fixa de pagamento.
-- Um lead pode ter várias vendas (ex.: o site e depois a consultoria). Valores sempre inteiros, em centavos.
create table if not exists public.caju_crm_vendas (
  id             uuid primary key default gen_random_uuid(),
  lead_id        uuid        not null references public.caju_crm_leads (id) on delete cascade,
  descricao      text,
  valor_centavos bigint      not null,
  forma          text        not null,
  vendido_em     date        not null,
  criado_por     text        not null,
  criado_em      timestamptz not null default now(),
  constraint caju_venda_descricao check (descricao is null or char_length(descricao) <= 120),
  constraint caju_venda_valor     check (valor_centavos between 1 and 100000000000),
  constraint caju_venda_forma     check (forma in ('pix', 'cartao-credito', 'cartao-debito', 'boleto', 'transferencia', 'dinheiro', 'outro')),
  constraint caju_venda_criado    check (char_length(criado_por) <= 80)
);
create index if not exists caju_venda_lead_idx on public.caju_crm_vendas (lead_id, criado_em);

create table if not exists public.caju_crm_parcelas (
  id             uuid primary key default gen_random_uuid(),
  venda_id       uuid   not null references public.caju_crm_vendas (id) on delete cascade,
  numero         integer not null,
  valor_centavos bigint  not null,
  vencimento     date    not null,
  pago_em        date,
  constraint caju_parcela_numero check (numero between 1 and 60),
  constraint caju_parcela_valor  check (valor_centavos between 1 and 100000000000),
  constraint caju_parcela_unica  unique (venda_id, numero)
);

-- Mesma segurança das outras tabelas caju_*: RLS ligada, nada para anon/authenticated, tudo só para o usuário do servidor.
alter table public.caju_membros enable row level security;
alter table public.caju_crm_leads enable row level security;
alter table public.caju_crm_comentarios enable row level security;
alter table public.caju_crm_arquivos enable row level security;
alter table public.caju_crm_etiquetas enable row level security;
alter table public.caju_crm_checklists enable row level security;
alter table public.caju_crm_tarefas enable row level security;
alter table public.caju_crm_vendas enable row level security;
alter table public.caju_crm_parcelas enable row level security;
alter table public.caju_crm_lead_etiquetas enable row level security;
revoke all on public.caju_membros, public.caju_crm_leads, public.caju_crm_comentarios, public.caju_crm_arquivos, public.caju_crm_etiquetas, public.caju_crm_lead_etiquetas, public.caju_crm_checklists, public.caju_crm_tarefas, public.caju_crm_vendas, public.caju_crm_parcelas from anon, authenticated;

do $$
declare
  t text;
begin
  if exists (select 1 from pg_roles where rolname = 'caju_app') then
    grant select, insert, update, delete on public.caju_membros, public.caju_crm_leads, public.caju_crm_comentarios, public.caju_crm_arquivos, public.caju_crm_etiquetas, public.caju_crm_lead_etiquetas, public.caju_crm_checklists, public.caju_crm_tarefas, public.caju_crm_vendas, public.caju_crm_parcelas to caju_app;
    foreach t in array array['caju_membros', 'caju_crm_leads', 'caju_crm_comentarios', 'caju_crm_arquivos', 'caju_crm_etiquetas', 'caju_crm_lead_etiquetas', 'caju_crm_checklists', 'caju_crm_tarefas', 'caju_crm_vendas', 'caju_crm_parcelas'] loop
      if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = 'caju_app_total') then
        execute format('create policy caju_app_total on public.%I for all to caju_app using (true) with check (true)', t);
      end if;
    end loop;
  end if;
end
$$;
