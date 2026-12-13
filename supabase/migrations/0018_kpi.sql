-- KPI do SDR: registro de TODAS as ações da equipe (só inclusão) + dados da empresa que servem para comparar resultados
-- (nicho explorado, região, avaliações e nota no Google). Só cria/altera objetos caju_* (projeto Supabase compartilhado).
-- Idempotente e sem apagar dados.

-- 1) Dados extras do cliente do CRM (vindos da busca do SDR). Cadastros antigos ficam com nulo.
alter table public.caju_crm_leads add column if not exists nicho      text;
alter table public.caju_crm_leads add column if not exists regiao     text;
alter table public.caju_crm_leads add column if not exists avaliacoes integer;
alter table public.caju_crm_leads add column if not exists nota       numeric(2, 1);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'caju_leads_nicho') then
    alter table public.caju_crm_leads add constraint caju_leads_nicho check (nicho is null or char_length(nicho) between 1 and 80);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'caju_leads_regiao') then
    alter table public.caju_crm_leads add constraint caju_leads_regiao check (regiao is null or char_length(regiao) between 1 and 100);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'caju_leads_avaliacoes') then
    alter table public.caju_crm_leads add constraint caju_leads_avaliacoes check (avaliacoes is null or avaliacoes between 0 and 10000000);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'caju_leads_nota') then
    alter table public.caju_crm_leads add constraint caju_leads_nota check (nota is null or nota between 0 and 5);
  end if;
end
$$;

-- 2) Ações da equipe: uma linha por ação. NÃO guarda texto de mensagem nem o que foi digitado, só quem fez, quando, em qual
-- empresa e um resumo curto (ex.: resultado da ligação). Sem update nem delete para o app: o histórico de desempenho não se reescreve.
create table if not exists public.caju_sdr_acoes (
  id           uuid        primary key default gen_random_uuid(),
  membro_email text        not null,
  membro_nome  text        not null default '',
  tipo         text        not null,
  lead_id      uuid        references public.caju_crm_leads (id) on delete set null,
  nicho        text,
  regiao       text,
  detalhes     jsonb       not null default '{}'::jsonb,
  criado_em    timestamptz not null default now(),
  constraint caju_acoes_tipo    check (tipo in ('busca', 'lead-salvo', 'abordagem-whatsapp', 'ligacao', 'resultado-ligacao', 'lista-ligacoes', 'retorno-marcado', 'reuniao-marcada', 'etapa-alterada', 'venda-registrada')),
  constraint caju_acoes_membro  check (char_length(membro_email) between 3 and 254 and char_length(membro_nome) <= 200),
  constraint caju_acoes_nicho   check (nicho is null or char_length(nicho) between 1 and 80),
  constraint caju_acoes_regiao  check (regiao is null or char_length(regiao) between 1 and 100),
  constraint caju_acoes_detalhes check (jsonb_typeof(detalhes) = 'object' and octet_length(detalhes::text) <= 1000)
);
create index if not exists caju_acoes_tempo  on public.caju_sdr_acoes (criado_em);
create index if not exists caju_acoes_lead   on public.caju_sdr_acoes (lead_id, criado_em) where lead_id is not null;
create index if not exists caju_acoes_membro on public.caju_sdr_acoes (membro_email, criado_em);

alter table public.caju_sdr_acoes enable row level security;
revoke all on public.caju_sdr_acoes from anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'caju_app') then
    grant select, insert on public.caju_sdr_acoes to caju_app; -- sem update/delete
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'caju_sdr_acoes' and policyname = 'caju_app_total') then
      create policy caju_app_total on public.caju_sdr_acoes for all to caju_app using (true) with check (true);
    end if;
  end if;
end
$$;

-- 3) Histórico que já existe (só roda se a tabela ainda está vazia, ou seja, na primeira vez): o painel não começa zerado.
-- Vem do que o CRM já guardava: quando o contato foi salvo, quando foi abordado pelo WhatsApp e quando virou "Reunião agendada"
-- (lido do histórico do cartão). Marcado como `retroativo`. As ligações já estão em caju_ligacoes e entram nos números sozinhas.
do $$
begin
  if not exists (select 1 from public.caju_sdr_acoes) then
    insert into public.caju_sdr_acoes (membro_email, membro_nome, tipo, lead_id, nicho, detalhes, criado_em)
    select l.sdr_email, coalesce(m.nome, l.sdr_email), 'lead-salvo', l.id, left(l.categoria, 80), jsonb_build_object('retroativo', true, 'origem', l.origem), l.criado_em
    from public.caju_crm_leads l left join public.caju_membros m on m.email = l.sdr_email
    where l.sdr_email is not null;

    insert into public.caju_sdr_acoes (membro_email, membro_nome, tipo, lead_id, nicho, detalhes, criado_em)
    select l.sdr_email, coalesce(m.nome, l.sdr_email), 'abordagem-whatsapp', l.id, left(l.categoria, 80), jsonb_build_object('retroativo', true), l.abordado_em
    from public.caju_crm_leads l left join public.caju_membros m on m.email = l.sdr_email
    where l.sdr_email is not null and l.abordado_em is not null;

    insert into public.caju_sdr_acoes (membro_email, membro_nome, tipo, lead_id, nicho, detalhes, criado_em)
    select distinct on (l.id) l.sdr_email, coalesce(m.nome, l.sdr_email), 'reuniao-marcada', l.id, left(l.categoria, 80), jsonb_build_object('retroativo', true), (h.item ->> 'em')::timestamptz
    from public.caju_crm_leads l
    left join public.caju_membros m on m.email = l.sdr_email
    cross join lateral jsonb_array_elements(l.historico) as h(item)
    where l.sdr_email is not null
      and (h.item ->> 'texto' like 'Marcou reunião para %' or h.item ->> 'texto' like 'Moveu de % para "Reunião agendada"')
    order by l.id, (h.item ->> 'em')::timestamptz;
  end if;
end
$$;
