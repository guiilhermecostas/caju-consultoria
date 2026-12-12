-- Aviso automático dos retornos do CRM: guarda quando o e-mail "hora de ligar" saiu, para nunca avisar duas vezes.
-- Só altera objeto caju_* (projeto Supabase compartilhado). Idempotente. O papel caju_app já tem update na tabela (0011).
alter table public.caju_crm_retornos add column if not exists avisado_em timestamptz;
