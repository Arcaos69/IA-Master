-- Depuis le 30/05/2026, Supabase n'accorde plus automatiquement aux rôles de l'API
-- (anon, authenticated, service_role) l'accès aux nouvelles tables du schéma public.
-- Sans ces droits, toute requête de l'app échoue (« permission denied for table »).
-- La sécurité par ligne (RLS « propriétaire uniquement ») reste la barrière principale ;
-- anon ne reçoit rien.

grant usage on schema public to authenticated, service_role;

-- Abonnements et clés : lecture et suppression ; insertion et modification restent
-- limitées aux colonnes accordées dans la migration initiale (jamais secret_id ni key_hint).
grant select, delete on public.provider_accounts to authenticated;

grant select, insert, update, delete on
  public.projects, public.tasks, public.runs, public.notes
  to authenticated;

-- Fonctions Edge (serveur MCP, lancement par API).
grant select, insert, update, delete on
  public.provider_accounts, public.projects, public.tasks, public.runs, public.notes
  to service_role;
