-- Pause manuelle d'un chantier : Antoine peut mettre en pause un chantier « en file » ou « en cours », puis le reprendre.
--
-- Une seule colonne : paused_at (date de la mise en pause), null = pas en pause. Le chantier garde son état
-- (queued ou running) ; c'est le moteur qui lit paused_at : il ne lance pas un chantier en pause et arrête celui qui
-- tourne (sans le traiter comme abandonné : dossier et session Claude Code gardés, retour en « queued »).
-- Ce n'est pas la reprise programmée après une limite de compte (table reprises_programmees) : les deux coexistent.
--
-- Règles (déclencheur, car la sécurité par ligne de « tasks » laisse déjà le propriétaire modifier toutes les colonnes) :
--   - paused_at ne peut être posé que si le chantier est « queued » ou « running » ;
--   - dès que le chantier quitte ces deux états (rapport, échec, abandon, fusion…), paused_at est remis à null ;
--   - une pause déjà posée garde sa date d'origine.
-- Les droits et la sécurité par ligne de « tasks » couvrent déjà la nouvelle colonne (20261208080000_droits_api.sql) :
-- un autre utilisateur ne voit et ne modifie aucune ligne. La table est déjà publiée en temps réel : l'app voit la pause en direct.
-- Ce déclencheur passe après tasks_chantier_guard et tasks_depends_on_guard (ordre alphabétique) et avant tasks_updated_at.

alter table public.tasks add column paused_at timestamptz;

create function public.chantier_paused_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.paused_at is null then
    return new;
  end if;
  if new.run_state not in ('queued', 'running') then
    -- Pas de pause possible hors file / en cours ; si l'état vient de changer, on efface la pause sans refuser.
    if tg_op = 'UPDATE' and old.paused_at is not null then
      new.paused_at := null;
      return new;
    end if;
    raise exception 'Seul un chantier en file ou en cours peut être mis en pause.' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' and old.paused_at is not null then
    new.paused_at := old.paused_at;
  end if;
  return new;
end;
$$;

revoke all on function public.chantier_paused_guard() from public, anon, authenticated;

create trigger tasks_paused_guard before insert or update of paused_at, run_state on public.tasks
  for each row execute function public.chantier_paused_guard();
