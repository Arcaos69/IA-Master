-- IA gratuites (Groq, OpenRouter) ajoutées avec une clé API depuis l'app.
-- La clé n'est jamais gardée en base : elle passe par engine_commands.code, que le moteur efface aussitôt.

-- Nouvelle commande « add_ai » (le retrait réutilise « logout »).
alter table public.engine_commands drop constraint engine_commands_kind_check;
alter table public.engine_commands
  add constraint engine_commands_kind_check check (kind in ('login', 'logout', 'update', 'refresh', 'add_ai'));

-- Les nouveaux outils sont acceptés dans les mesures de quotas.
alter table public.quota_readings drop constraint quota_readings_tool_check;
alter table public.quota_readings
  add constraint quota_readings_tool_check check (tool in ('claude', 'antigravity', 'groq', 'openrouter'));
