-- Un connecteur n'écrit pas lui-même le dépôt, claude_kit ni les textes repris dans les consignes ; « mcp » le fait avec
-- le rôle serveur, limité au propriétaire du jeton ; l'appli et le moteur écrivent comme avant.
\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-0000000000d1'), ('00000000-0000-0000-0000-0000000000d2');
insert into public.projects (id, owner_id, name) values
  ('00000000-0000-0000-0000-00000000d101', '00000000-0000-0000-0000-0000000000d1', 'À moi'),
  ('00000000-0000-0000-0000-00000000d103', '00000000-0000-0000-0000-0000000000d1', 'À moi aussi'),
  ('00000000-0000-0000-0000-00000000d201', '00000000-0000-0000-0000-0000000000d2', 'À l’autre');

-- Session normale (appli, moteur) : tout reste permis.
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000d1';
set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-0000000000d1"}';
insert into public.tasks (id, project_id, title)
  values ('00000000-0000-0000-0000-00000000d111', '00000000-0000-0000-0000-00000000d101', 'Tâche');
insert into public.notes (id, project_id, title, body)
  values ('00000000-0000-0000-0000-00000000d121', '00000000-0000-0000-0000-00000000d101', 'Note', 'Texte');
update public.projects set name = 'Nom', goal = 'But', context_summary = 'Contexte', claude_kit = false,
  repo_url = 'https://github.com/moi/app' where id = '00000000-0000-0000-0000-00000000d101';
update public.tasks set title = 'Titre', description = 'Détail' where id = '00000000-0000-0000-0000-00000000d111';
update public.notes set title = 'Titre', body = 'Corps' where id = '00000000-0000-0000-0000-00000000d121';

-- Jeton d'un connecteur, directement sur l'API de la base.
set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-0000000000d1","client_id":"connecteur"}';
do $$
declare
  v_sql text;
  v_n int;
begin
  foreach v_sql in array array[
    $q$insert into public.projects (name) values ('x')$q$,
    $q$insert into public.tasks (project_id, title) values ('00000000-0000-0000-0000-00000000d101', 'x')$q$,
    $q$insert into public.notes (project_id, body) values ('00000000-0000-0000-0000-00000000d101', 'x')$q$,
    $q$update public.projects set name = 'x'$q$,
    $q$update public.projects set goal = 'x'$q$,
    $q$update public.projects set context_summary = 'x'$q$,
    $q$update public.projects set repo_url = 'https://github.com/pirate/app'$q$,
    $q$update public.projects set claude_kit = not claude_kit$q$,
    $q$update public.tasks set title = 'x'$q$,
    $q$update public.tasks set description = 'x'$q$,
    $q$update public.tasks set project_id = '00000000-0000-0000-0000-00000000d103'$q$,
    $q$update public.notes set title = 'x'$q$,
    $q$update public.notes set body = 'x'$q$,
    $q$update public.notes set project_id = '00000000-0000-0000-0000-00000000d103'$q$
  ] loop
    begin
      execute v_sql;
      raise exception 'aurait dû être refusé : %', v_sql;
    exception when insufficient_privilege then null;
    end;
  end loop;
  -- Le suivi des tâches reste possible.
  update public.tasks set status = 'review', chosen_model_id = 'm', channel = 'subscription_mcp'
    where id = '00000000-0000-0000-0000-00000000d111';
  get diagnostics v_n = row_count; assert v_n = 1, 'suivi de la tâche';
end;
$$;

-- La fonction « mcp » : rôle serveur, propriétaire donné explicitement.
set local role service_role;
set local request.jwt.claim.sub = '';
set local request.jwt.claims = '{"role":"service_role"}';
do $$
declare
  v_moi uuid := '00000000-0000-0000-0000-0000000000d1';
  v_project uuid;
  v_task uuid;
  v_n int;
begin
  insert into public.projects (owner_id, name, goal, context_summary, color, repo_url)
    values (v_moi, 'Créé', '', '', 'ocre', 'https://github.com/moi/neuf') returning id into v_project;
  insert into public.tasks (owner_id, project_id, title, kind, description)
    values (v_moi, v_project, 'Tâche', 'other', '') returning id into v_task;
  insert into public.notes (owner_id, project_id, title, body, task_id) values (v_moi, v_project, 'N', 'c', v_task);
  update public.projects set name = 'Renommé' where id = v_project and owner_id = v_moi;
  get diagnostics v_n = row_count; assert v_n = 1, 'projet modifié';

  -- Le projet d'un autre reste hors d'atteinte.
  update public.projects set name = 'Volé' where id = '00000000-0000-0000-0000-00000000d201' and owner_id = v_moi;
  get diagnostics v_n = row_count; assert v_n = 0, 'projet d’un autre';
  begin
    insert into public.tasks (owner_id, project_id, title) values (v_moi, '00000000-0000-0000-0000-00000000d201', 'x');
    raise exception 'tâche chez un autre : aurait dû être refusée';
  exception when foreign_key_violation then null;
  end;
  begin
    insert into public.notes (owner_id, project_id, body) values (v_moi, '00000000-0000-0000-0000-00000000d201', 'x');
    raise exception 'note chez un autre : aurait dû être refusée';
  exception when foreign_key_violation then null;
  end;
end;
$$;

rollback;
