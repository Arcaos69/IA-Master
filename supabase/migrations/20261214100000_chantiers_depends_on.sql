-- Dépendance entre chantiers : un chantier peut être créé tout de suite, en file, avec « après X ». Le moteur ne le
-- démarre qu'une fois X fusionné (ou terminé) : son dossier est cloné à ce moment-là, donc il part du code à jour.
--
-- Colonne nullable ; si le chantier X disparaît, la dépendance disparaît avec lui (on delete set null).
-- Règles (déclencheur, car la création passe par un simple insert du moteur) :
--   - pas de dépendance sur soi-même ;
--   - le chantier dont on dépend est du même projet.
--   - pas de cycle : on suit la chaîne des dépendances depuis le chantier visé (50 maillons au plus) ; si elle repasse
--     par le chantier modifié, c'est refusé. Cela ne dépend d'aucune date de création.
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
  cur uuid;
  hops int := 0;
begin
  if new.depends_on is null then
    return new;
  end if;
  if new.depends_on = new.id then
    raise exception 'Un chantier ne peut pas dépendre de lui-même.' using errcode = '23514';
  end if;
  select project_id into dep_project from public.tasks where id = new.depends_on;
  if dep_project is null then
    raise exception 'Le chantier dont celui-ci dépend n’existe pas.' using errcode = '23514';
  end if;
  if dep_project <> new.project_id then
    raise exception 'Un chantier ne peut dépendre que d’un chantier du même projet.' using errcode = '23514';
  end if;
  -- Pas de cycle : on remonte la chaîne depuis la dépendance visée ; la retrouver sur le chantier modifié = cycle.
  cur := new.depends_on;
  while cur is not null loop
    if cur = new.id then
      raise exception 'Cette dépendance créerait un cycle entre chantiers.' using errcode = '23514';
    end if;
    hops := hops + 1;
    if hops > 50 then
      raise exception 'Chaîne de dépendances trop longue (50 au plus).' using errcode = '23514';
    end if;
    select depends_on into cur from public.tasks where id = cur;
  end loop;
  return new;
end;
$$;

revoke all on function public.chantier_depends_on_guard() from public, anon, authenticated;

create trigger tasks_depends_on_guard before insert or update of depends_on, project_id on public.tasks
  for each row execute function public.chantier_depends_on_guard();
