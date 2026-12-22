-- Connecteurs OAuth : plus d'écriture directe, par l'API de la base, de l'adresse du dépôt, de claude_kit ni des textes
-- repris dans les consignes des IA (projets, tâches, notes). La fonction « mcp » les écrit désormais avec le rôle serveur,
-- après avoir identifié l'utilisateur. L'appli et le moteur (sessions normales) ne sont pas concernés.
-- Aucune donnée n'est modifiée.

/**
 * Refuse à un connecteur toute création, et toute modification d'une des colonnes passées en arguments du déclencheur.
 * Une création est toujours refusée : chacune de ces tables a au moins un texte repris dans les consignes.
 */
create function public.refuse_textes_connecteur()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not public.is_oauth_client() then
    return new;
  end if;
  if tg_op = 'UPDATE' and not exists (
    select 1 from unnest(tg_argv) as c(colonne)
    where (to_jsonb(new) -> c.colonne) is distinct from (to_jsonb(old) -> c.colonne)
  ) then
    return new;
  end if;
  raise exception 'Écriture directe refusée : passe par les outils d’IA Master (si le serveur se met à jour, réessaie dans une minute).'
    using errcode = '42501';
end;
$$;

revoke all on function public.refuse_textes_connecteur() from public, anon, authenticated;

create trigger projects_refuse_textes_connecteur before insert or update on public.projects
  for each row execute function public.refuse_textes_connecteur('name', 'goal', 'context_summary', 'repo_url', 'claude_kit');
-- project_id : déplacer une tâche ou une note ferait entrer son texte dans les consignes d'un autre projet.
create trigger tasks_refuse_textes_connecteur before insert or update on public.tasks
  for each row execute function public.refuse_textes_connecteur('title', 'description', 'project_id');
create trigger notes_refuse_textes_connecteur before insert or update on public.notes
  for each row execute function public.refuse_textes_connecteur('title', 'body', 'project_id');
