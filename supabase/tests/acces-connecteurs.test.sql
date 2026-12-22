-- Jeton d'un connecteur OAuth (claim client_id) : projets et tâches seulement, ni moteur, ni discussions, ni chantiers.
\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-0000000000c1');

-- Session normale : rien ne change.
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000c1';
set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-0000000000c1"}';
insert into public.chats (title) values ('Privée');
do $$ begin perform public.create_engine_pairing(); end; $$;

insert into public.projects (id, name) values ('00000000-0000-0000-0000-00000000c1a1', 'Projet');
insert into public.tasks (id, project_id, title)
  values ('00000000-0000-0000-0000-00000000c1a2', '00000000-0000-0000-0000-00000000c1a1', 'Tâche');

-- Même compte, avec le jeton d'un connecteur.
set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-0000000000c1","client_id":"connecteur"}';
do $$
declare
  v_n int;
  v_project uuid := '00000000-0000-0000-0000-00000000c1a1';
  v_task uuid := '00000000-0000-0000-0000-00000000c1a2';
begin
  begin
    perform public.create_engine_pairing();
    raise exception 'appairage : aurait dû être refusé';
  exception when insufficient_privilege then null;
  end;

  select count(*) into v_n from public.chats; assert v_n = 0, 'discussions invisibles';
  begin
    insert into public.chats (title) values ('Intruse');
    raise exception 'discussion : aurait dû être refusée';
  exception when insufficient_privilege then null;
  end;

  -- Ce que « mcp » fait avec le jeton reste possible (le reste : connecteurs-textes.test.sql).
  update public.tasks set status = 'in_progress' where id = v_task;
  get diagnostics v_n = row_count; assert v_n = 1, 'tâche mise à jour';

  begin
    update public.tasks set run_state = 'queued' where id = v_task;
    raise exception 'chantier : aurait dû être refusé';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.projects set auto_merge = false where id = v_project;
    raise exception 'fusion automatique : aurait dû être refusée';
  exception when insufficient_privilege then null;
  end;
  delete from public.projects where id = v_project;
  get diagnostics v_n = row_count; assert v_n = 0, 'pas de suppression';
end;
$$;

rollback;
