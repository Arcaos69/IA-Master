-- Pause manuelle : tasks.paused_at se pose sur un chantier en file ou en cours, se retire (reprise), est refusé sur les
-- autres états, s'efface seul quand le chantier change d'état, garde sa date, et un autre utilisateur n'y touche pas.
\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-0000000000f1'), ('00000000-0000-0000-0000-0000000000f2');

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000f1';

insert into public.projects (id, name, repo_url) values
  ('00000000-0000-0000-0000-00000000a001', 'Recettes', 'https://github.com/antoine/recettes');
insert into public.tasks (id, project_id, title) values
  ('00000000-0000-0000-0000-00000000b001', '00000000-0000-0000-0000-00000000a001', 'Premier');

do $$
declare
  v_id constant uuid := '00000000-0000-0000-0000-00000000b001';
  v_first timestamptz;
  v_rows int;
begin
  assert (select paused_at is null from public.tasks where id = v_id), 'pas en pause par défaut';

  -- Un brouillon ne se met pas en pause.
  begin
    update public.tasks set paused_at = now() where id = v_id;
    raise exception 'pause acceptée sur un brouillon';
  exception when check_violation then null; end;

  -- En file : pause, puis reprise.
  update public.tasks set run_state = 'queued' where id = v_id;
  update public.tasks set paused_at = now() where id = v_id;
  assert (select paused_at is not null and run_state = 'queued' from public.tasks where id = v_id), 'pause en file';
  update public.tasks set paused_at = null where id = v_id;
  assert (select paused_at is null from public.tasks where id = v_id), 'reprise en file';

  -- En cours : pause, la date d'origine est gardée, reprise.
  update public.tasks set run_state = 'running' where id = v_id;
  update public.tasks set paused_at = '2026-12-18 10:00:00+00' where id = v_id;
  select paused_at into v_first from public.tasks where id = v_id;
  update public.tasks set paused_at = '2026-12-18 11:00:00+00' where id = v_id;
  assert (select paused_at = v_first from public.tasks where id = v_id), 'la date de la première pause est gardée';

  -- Le moteur remet le chantier en file : la pause reste.
  update public.tasks set run_state = 'queued' where id = v_id;
  assert (select paused_at = v_first from public.tasks where id = v_id), 'la pause survit au retour en file';
  update public.tasks set paused_at = null where id = v_id;
  assert (select paused_at is null from public.tasks where id = v_id), 'reprise';

  -- Un chantier mis en pause qui reçoit son rapport n'est plus en pause.
  update public.tasks set run_state = 'running' where id = v_id;
  update public.tasks set paused_at = now() where id = v_id;
  update public.tasks set run_state = 'reported' where id = v_id;
  assert (select paused_at is null from public.tasks where id = v_id), 'la pause disparaît avec l''état « rapporté »';

  -- Refus sur un chantier rapporté, puis fusionné.
  begin
    update public.tasks set paused_at = now() where id = v_id;
    raise exception 'pause acceptée sur un chantier rapporté';
  exception when check_violation then null; end;
  update public.tasks set run_state = 'merged' where id = v_id;
  begin
    update public.tasks set paused_at = now() where id = v_id;
    raise exception 'pause acceptée sur un chantier fusionné';
  exception when check_violation then null; end;
  assert (select paused_at is null from public.tasks where id = v_id), 'toujours pas de pause sur un chantier fusionné';

  -- Un chantier créé directement en file peut être créé en pause ; un brouillon non.
  insert into public.tasks (id, project_id, title, run_state, paused_at)
    values ('00000000-0000-0000-0000-00000000b002', '00000000-0000-0000-0000-00000000a001', 'Second', 'queued', now());
  begin
    insert into public.tasks (project_id, title, paused_at) values ('00000000-0000-0000-0000-00000000a001', 'Brouillon en pause', now());
    raise exception 'brouillon créé en pause';
  exception when check_violation then null; end;

  -- Un autre utilisateur ne voit ni ne modifie ce chantier.
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000f2';
  update public.tasks set paused_at = null where id = '00000000-0000-0000-0000-00000000b002';
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'un autre utilisateur a repris le chantier';
  update public.tasks set paused_at = now() where id = '00000000-0000-0000-0000-00000000b002';
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'un autre utilisateur a modifié la pause';
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000f1';
  assert (select paused_at is not null from public.tasks where id = '00000000-0000-0000-0000-00000000b002'), 'la pause du propriétaire est intacte';
end;
$$;

rollback;
