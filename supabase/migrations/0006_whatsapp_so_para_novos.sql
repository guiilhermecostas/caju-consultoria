-- Conserta o cancelamento de agendamentos ANTIGOS (feitos antes de o WhatsApp ser obrigatório).
-- A regra da 0003 era "whatsapp is not null" NOT VALID: não olha linhas antigas na criação, mas é conferida em QUALQUER
-- update, então cancelar um agendamento antigo (sem WhatsApp) dava erro 23514. Agora a regra vale para tudo criado
-- depois do corte; o que já existia sem WhatsApp continua podendo ser cancelado. Não altera nenhum dado.
alter table public.caju_agendamentos drop constraint if exists caju_ag_whatsapp_obrigatorio;
alter table public.caju_agendamentos
  add constraint caju_ag_whatsapp_obrigatorio
  check (whatsapp is not null or criado_em < timestamptz '2026-12-10 22:35:00+00') not valid;
