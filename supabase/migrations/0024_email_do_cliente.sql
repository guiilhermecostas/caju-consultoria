-- E-mail do cliente no CRM (editável pela equipe; também lido do site da empresa na busca do SDR).
-- Serve para a reunião marcada pelo cartão do cliente (confirmação e lembretes de 3 h / 1 h / 20 min por e-mail).
-- Só mexe em objeto caju_* (projeto Supabase compartilhado). Idempotente. Aplicar ANTES de publicar o código.

alter table public.caju_crm_leads add column if not exists email text;

alter table public.caju_crm_leads drop constraint if exists caju_crm_email;
alter table public.caju_crm_leads add constraint caju_crm_email check (
  email is null or (char_length(email) between 5 and 254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' and email !~* '@whatsapp\.invalid$')
);
