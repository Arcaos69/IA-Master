-- Renfort Opus : tasks.renfort vaut false par défaut, son propriétaire le pose et le retire, il suit le chantier dans la
-- file, et un autre utilisateur n'y touche pas.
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
begin
  assert (select not renfort from public.tasks where id = v_id), 'pas de renfort par défaut';
  update public.tasks set renfort = true, run_state = 'queued' where id = v_id;
  update public.tasks set run_state = 'running' where id = v_id;
  update public.tasks set run_state = 'queued' where id = v_id;
  assert (select renfort from public.tasks where id = v_id), 'le renfort suit le chantier remis en file';
  begin
    update public.tasks set renfort = null where id = v_id;
    raise exception 'renfort nul accepté';
  exception when not_null_violation then null; end;
end $$;

set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000f2';

do $$
declare v_rows int;
begin
  update public.tasks set renfort = false where id = '00000000-0000-0000-0000-00000000b001';
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'un autre utilisateur ne touche pas au renfort';
end $$;

rollback;
