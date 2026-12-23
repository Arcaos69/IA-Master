-- Mode Urgence : tous les comptes Claude jusqu'à 100 % (5 h et semaine), pour une durée limitée.
-- urgence_until null = jusqu'à ce qu'Antoine l'arrête. Une date passée ne vaut plus rien (évaluée à chaque décision).
-- Mêmes droits que le mode focus : ceux de la table (seul le propriétaire lit et écrit sa ligne).

alter table public.ai_choices
  add column urgence_active boolean not null default false,
  add column urgence_until timestamptz;

-- Focus et Urgence s'excluent : activer l'un arrête l'autre, dans la même écriture (même depuis une appli pas à jour).
create function public.ai_choices_focus_urgence() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.focus_profile_id is not null and (tg_op = 'INSERT' or new.focus_profile_id is distinct from old.focus_profile_id) then
    new.urgence_active := false;
    new.urgence_until := null;
  elsif new.urgence_active then
    new.focus_profile_id := null;
    new.focus_until := null;
  end if;
  return new;
end;
$$;

create trigger ai_choices_focus_urgence
  before insert or update on public.ai_choices
  for each row execute function public.ai_choices_focus_urgence();

alter table public.ai_choices
  add constraint ai_choices_focus_ou_urgence check (not (urgence_active and focus_profile_id is not null));
