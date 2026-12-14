-- Registro de atividade: aceita as áreas que surgiram depois da migração 0008 (Overview, SDR IA e KPI).
-- Bug em produção: o CHECK caju_atividade_secao só listava 8 áreas; navegar/clicar no Overview (a aba que abre ao entrar),
-- na SDR IA ou no KPI fazia o INSERT falhar (23514) e a tela repetia a tentativa a cada 2 s. Só mexe numa regra de caju_atividade;
-- não apaga nem altera linhas. Idempotente (projeto Supabase compartilhado: nada fora de caju_*).
alter table public.caju_atividade drop constraint if exists caju_atividade_secao;
alter table public.caju_atividade add constraint caju_atividade_secao
  check (secao is null or secao in ('overview', 'reunioes', 'meet', 'sdr', 'crm', 'suporte', 'sdria', 'equipe', 'metas', 'atividade', 'kpi'));
