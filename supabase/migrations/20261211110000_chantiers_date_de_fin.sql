-- Date de fin d'un chantier : elle sert à ranger les vieux chantiers terminés (« Fermé » puis « Historique »).
-- « updated_at » change à chaque modification de la ligne, il ne convient donc pas.
--
-- Le rangement lui-même n'est qu'un affichage, calculé par l'app (packages/core/src/chantiers.ts, shelfOf) : aucun état
-- ne change, rien n'est supprimé, aucune tâche programmée.

alter table public.tasks add column finished_at timestamptz;

-- Chantiers déjà terminés : on reprend updated_at, sans modifier updated_at.
alter table public.tasks disable trigger tasks_updated_at;
update public.tasks set finished_at = updated_at where run_state in ('merged', 'closed', 'cancelled');
alter table public.tasks enable trigger tasks_updated_at;

-- La base seule écrit cette date (mêmes états que isFinished dans packages/core) : ce que l'app ou le moteur envoie est
-- toujours remplacé.
create function public.chantier_finished_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.run_state not in ('merged', 'closed', 'cancelled') then
    new.finished_at := null;
  elsif tg_op = 'UPDATE' and old.run_state in ('merged', 'closed', 'cancelled') then
    new.finished_at := old.finished_at;
  else
    new.finished_at := now();
  end if;
  return new;
end;
$$;

revoke all on function public.chantier_finished_at() from public, anon, authenticated;

create trigger tasks_finished_at before insert or update on public.tasks
  for each row execute function public.chantier_finished_at();

-- Page « Historique » : les chantiers terminés d'une personne, du plus récent au plus ancien.
create index tasks_finished_at_idx on public.tasks (owner_id, finished_at desc) where finished_at is not null;
