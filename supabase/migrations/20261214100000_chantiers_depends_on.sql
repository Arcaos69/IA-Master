-- Dépendance entre chantiers : un chantier peut être créé tout de suite, en file, avec « après X ». Le moteur ne le
-- démarre qu'une fois X fusionné (ou terminé) : son dossier est cloné à ce moment-là, donc il part du code à jour.
--
-- Colonne nullable ; si le chantier X disparaît, la dépendance disparaît avec lui (on delete set null).
-- Règles (déclencheur, car la création passe par un simple insert du moteur) :
--   - pas de dépendance sur soi-même ;
--   - le chantier dont on dépend est du même projet.
-- Pas de cycle possible : la dépendance doit exister avant le chantier, et on ne la change qu'à l'insertion (ou en la
-- vidant), jamais vers un chantier plus récent.
-- Les droits et la sécurité par ligne de « tasks » couvrent déjà la nouvelle colonne (20261208080000_droits_api.sql).

alter table public.tasks add column depends_on uuid references public.tasks (id) on delete set null;

create index tasks_depends_on_idx on public.tasks (depends_on) where depends_on is not null;

create function public.chantier_depends_on_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  dep_project uuid;
  dep_created timestamptz;
begin
  if new.depends_on is null then
    return new;
  end if;
  if new.depends_on = new.id then
    raise exception 'Un chantier ne peut pas dépendre de lui-même.' using errcode = '23514';
  end if;
  select project_id, created_at into dep_project, dep_created from public.tasks where id = new.depends_on;
  if dep_project is null then
    raise exception 'Le chantier dont celui-ci dépend n’existe pas.' using errcode = '23514';
  end if;
  if dep_project <> new.project_id then
    raise exception 'Un chantier ne peut dépendre que d’un chantier du même projet.' using errcode = '23514';
  end if;
  -- Sur une mise à jour : seulement vers un chantier plus ancien (aucun cycle possible).
  if tg_op = 'UPDATE' and new.depends_on is distinct from old.depends_on and dep_created > new.created_at then
    raise exception 'Un chantier ne peut dépendre que d’un chantier créé avant lui.' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.chantier_depends_on_guard() from public, anon, authenticated;

create trigger tasks_depends_on_guard before insert or update of depends_on, project_id on public.tasks
  for each row execute function public.chantier_depends_on_guard();
