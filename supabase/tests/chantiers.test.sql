-- Le Master et les chantiers : colonnes, états et passages permis, Master et sessions de travail, suppression,
-- messages automatiques, réponse du Master demandée par le moteur, notifications, sécurité par ligne.
\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-0000000000f1'), ('00000000-0000-0000-0000-0000000000f2');

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000f1';

insert into public.projects (id, name, repo_url)
  values ('00000000-0000-0000-0000-00000000a001', 'Recettes', 'https://github.com/antoine/recettes');
insert into public.engines (id, name) values ('00000000-0000-0000-0000-00000000e001', 'Serveur');

-- Projet : « Fusion automatique » activée par défaut, modifiable.
do $$
begin
  assert (select auto_merge from public.projects where id = '00000000-0000-0000-0000-00000000a001'), 'fusion automatique activée par défaut';
  update public.projects set auto_merge = false where id = '00000000-0000-0000-0000-00000000a001';
  assert not (select auto_merge from public.projects), 'interrupteur modifiable';
  update public.projects set auto_merge = true;
end;
$$;

-- Chantier : valeurs par défaut (une ancienne partie créée sans rien de nouveau est « en attente »).
insert into public.tasks (id, project_id, title) values ('00000000-0000-0000-0000-00000000b001', '00000000-0000-0000-0000-00000000a001', 'Connexion');
do $$
declare t public.tasks;
begin
  select * into t from public.tasks where id = '00000000-0000-0000-0000-00000000b001';
  assert t.run_state = 'draft' and t.status = 'todo' and t.attempt = 0 and t.branch = '' and t.pr_number is null
    and t.pr_url = '' and t.prompt = '' and t.last_report = '' and t.attention = '' and t.worker_chat_id is null
    and t.engine_id is null and t.queued_at is null, 'un chantier neuf est en attente';

  -- Formats contrôlés par la base.
  begin update public.tasks set run_state = 'perdu' where id = t.id; raise exception 'état inconnu accepté'; exception when check_violation then null; end;
  begin update public.tasks set branch = 'main' where id = t.id; raise exception 'branche hors ia-master/ acceptée'; exception when check_violation then null; end;
  begin update public.tasks set branch = 'ia-master/xyz-connexion' where id = t.id; raise exception 'identifiant court invalide accepté'; exception when check_violation then null; end;
  begin update public.tasks set branch = 'ia-master/3f9a1c2b-Connexion' where id = t.id; raise exception 'majuscule acceptée'; exception when check_violation then null; end;
  update public.tasks set branch = 'ia-master/3f9a1c2b-connexion' where id = t.id;
  begin update public.tasks set pr_url = 'https://evil.example/pull/1' where id = t.id; raise exception 'PR hors GitHub acceptée'; exception when check_violation then null; end;
  begin update public.tasks set pr_url = 'https://github.com/antoine/recettes' where id = t.id; raise exception 'adresse sans /pull/ acceptée'; exception when check_violation then null; end;
  update public.tasks set pr_url = 'https://github.com/antoine/recettes/pull/12', pr_number = 12 where id = t.id;
  begin update public.tasks set pr_number = 0 where id = t.id; raise exception 'PR n° 0 acceptée'; exception when check_violation then null; end;
  begin update public.tasks set attempt = -1 where id = t.id; raise exception 'tentative négative acceptée'; exception when check_violation then null; end;
  begin update public.tasks set attention = repeat('x', 1001) where id = t.id; raise exception 'motif démesuré accepté'; exception when check_violation then null; end;
  -- Deux chantiers d'un projet ne partagent pas une branche.
  begin
    insert into public.tasks (project_id, title, branch) values ('00000000-0000-0000-0000-00000000a001', 'Autre', 'ia-master/3f9a1c2b-connexion');
    raise exception 'branche en double acceptée';
  exception when unique_violation then null;
  end;
  -- Un chantier ne vise qu'un moteur à lui.
  begin update public.tasks set engine_id = gen_random_uuid() where id = t.id; raise exception 'moteur inconnu accepté'; exception when foreign_key_violation then null; end;
end;
$$;

-- Machine d'états : les 81 couples, comparés au tableau de packages/core/src/chantiers.test.ts.
do $$
declare
  states text[] := array['draft', 'queued', 'running', 'reported', 'merging', 'merged', 'failed', 'cancelled', 'closed'];
  allowed text[] := array[
    'draft>queued', 'draft>cancelled', 'draft>closed',
    'queued>running', 'queued>cancelled',
    'running>reported', 'running>failed', 'running>cancelled', 'running>queued',
    'reported>queued', 'reported>merging', 'reported>merged', 'reported>cancelled',
    'merging>merged', 'merging>reported', 'merging>cancelled',
    'failed>queued', 'failed>cancelled',
    'cancelled>queued'
  ];
  a text; b text; ok boolean; v_id uuid; n int := 0;
begin
  foreach a in array states loop
    foreach b in array states loop
      if a = b then continue; end if;
      insert into public.tasks (project_id, title, run_state) values ('00000000-0000-0000-0000-00000000a001', 'essai ' || a || '>' || b, a) returning tasks.id into v_id;
      ok := (a || '>' || b) = any (allowed);
      assert public.chantier_transition_allowed(a, b) = ok, 'fonction : ' || a || ' > ' || b;
      begin
        update public.tasks set run_state = b where tasks.id = v_id;
        assert ok, 'passage interdit accepté : ' || a || ' > ' || b;
      exception when check_violation then
        assert not ok, 'passage permis refusé : ' || a || ' > ' || b;
      end;
      n := n + 1;
    end loop;
  end loop;
  assert n = 72, 'tous les couples ont été essayés';
  assert public.chantier_transition_allowed('merged', 'merged'), 'rester dans le même état est permis';
  delete from public.tasks where title like 'essai %';
end;
$$;

-- tasks.status suit run_state et attention (même tableau que le test du paquet core).
do $$
declare
  states text[] := array['draft', 'queued', 'running', 'reported', 'merging', 'merged', 'failed', 'cancelled', 'closed'];
  without_attention text[] := array['todo', 'in_progress', 'in_progress', 'in_progress', 'in_progress', 'done', 'in_progress', 'done', 'done'];
  with_attention text[] := array['review', 'review', 'review', 'review', 'review', 'done', 'review', 'done', 'done'];
  i int; v_id uuid;
begin
  for i in 1 .. 9 loop
    assert public.chantier_status(states[i], '')::text = without_attention[i], 'sans attention : ' || states[i];
    assert public.chantier_status(states[i], 'à toi')::text = with_attention[i], 'avec attention : ' || states[i];
    assert public.chantier_status(states[i], '  ')::text = without_attention[i], 'motif blanc : ' || states[i];
  end loop;

  -- Dans la table : le déclencheur recalcule « status » quand l'état ou le motif change.
  insert into public.tasks (project_id, title) values ('00000000-0000-0000-0000-00000000a001', 'Suivi') returning tasks.id into v_id;
  update public.tasks set run_state = 'queued' where tasks.id = v_id;
  assert (select status from public.tasks where tasks.id = v_id) = 'in_progress', 'lancé : en cours';
  assert (select queued_at from public.tasks where tasks.id = v_id) is not null, 'entrée en file datée';
  update public.tasks set run_state = 'running' where tasks.id = v_id;
  update public.tasks set run_state = 'failed', attention = 'Le travail a planté.' where tasks.id = v_id;
  assert (select status from public.tasks where tasks.id = v_id) = 'review', 'échec : à relire';
  update public.tasks set run_state = 'queued', attention = '' where tasks.id = v_id;
  assert (select status from public.tasks where tasks.id = v_id) = 'in_progress', 'relancé : en cours';
  update public.tasks set run_state = 'running' where tasks.id = v_id;
  update public.tasks set run_state = 'reported' where tasks.id = v_id;
  update public.tasks set attention = 'Fusion refusée.' where tasks.id = v_id;
  assert (select status from public.tasks where tasks.id = v_id) = 'review', 'attend Antoine : à relire';
  update public.tasks set run_state = 'merged' where tasks.id = v_id;
  assert (select status from public.tasks where tasks.id = v_id) = 'done', 'fusionné : fini même avec un motif';
  begin update public.tasks set run_state = 'queued' where tasks.id = v_id; raise exception 'un chantier fusionné a été relancé'; exception when check_violation then null; end;

  -- Une ancienne partie (draft) garde son statut manuel : seul run_state / attention le recalculent.
  insert into public.tasks (project_id, title, status) values ('00000000-0000-0000-0000-00000000a001', 'Ancienne', 'review') returning tasks.id into v_id;
  update public.tasks set title = 'Ancienne partie' where tasks.id = v_id;
  assert (select status from public.tasks where tasks.id = v_id) = 'review', 'statut manuel conservé';
  update public.tasks set status = 'done' where tasks.id = v_id;
  assert (select status from public.tasks where tasks.id = v_id) = 'done', 'marquée finie à la main';
end;
$$;

-- Date de fin (finished_at) : écrite par la base à l'entrée dans un état terminé, gardée ensuite, impossible à fausser.
do $$
declare v_id uuid; v_state text;
begin
  insert into public.tasks (project_id, title, finished_at)
    values ('00000000-0000-0000-0000-00000000a001', 'date ouverte', '2020-01-01') returning tasks.id into v_id;
  assert (select finished_at from public.tasks where tasks.id = v_id) is null, 'pas de date de fin tant que non terminé';
  update public.tasks set finished_at = '2020-01-01' where tasks.id = v_id;
  assert (select finished_at from public.tasks where tasks.id = v_id) is null, 'date refusée sur un chantier ouvert';
  update public.tasks set run_state = 'queued' where tasks.id = v_id;
  update public.tasks set run_state = 'running' where tasks.id = v_id;
  update public.tasks set run_state = 'failed' where tasks.id = v_id;
  assert (select finished_at from public.tasks where tasks.id = v_id) is null, 'un échec n''est pas une fin';
  update public.tasks set run_state = 'cancelled', finished_at = '2020-01-01' where tasks.id = v_id;
  assert (select finished_at from public.tasks where tasks.id = v_id) = now(), 'abandon daté par la base';
  update public.tasks set run_state = 'queued' where tasks.id = v_id;
  assert (select finished_at from public.tasks where tasks.id = v_id) is null, 'date effacée à la relance';

  -- Insertion directe dans un état terminé.
  foreach v_state in array array['merged', 'closed', 'cancelled'] loop
    insert into public.tasks (project_id, title, run_state, finished_at)
      values ('00000000-0000-0000-0000-00000000a001', 'date ' || v_state, v_state, '2020-01-01') returning tasks.id into v_id;
    assert (select finished_at from public.tasks where tasks.id = v_id) = now(), 'insertion datée : ' || v_state;
  end loop;
end;
$$;
-- Une date ancienne (posée en administrateur, sans le déclencheur) reste telle quelle quand la ligne est modifiée.
reset role;
alter table public.tasks disable trigger tasks_finished_at;
update public.tasks set finished_at = '2026-01-01T00:00:00Z' where title = 'date merged';
alter table public.tasks enable trigger tasks_finished_at;
set local role authenticated;
do $$
begin
  update public.tasks set title = 'date merged (renommé)', attention = 'x' where title = 'date merged';
  update public.tasks set finished_at = null where title = 'date merged (renommé)';
  update public.tasks set run_state = 'merged', finished_at = now() where title = 'date merged (renommé)';
  assert (select finished_at from public.tasks where title = 'date merged (renommé)') = '2026-01-01T00:00:00Z', 'date de fin conservée';
  delete from public.tasks where title like 'date %';
end;
$$;

-- Le Master : une conversation par projet, toujours liée à un projet. Les sessions de travail : une par chantier.
insert into public.chats (id, project_id, kind, effort, model, title)
  values ('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-00000000a001', 'master', 'high', 'opus', 'Master · Recettes');
insert into public.chats (id, project_id, task_id, kind, model, title)
  values ('00000000-0000-0000-0000-00000000c002', '00000000-0000-0000-0000-00000000a001', '00000000-0000-0000-0000-00000000b001', 'worker', 'sonnet', 'Chantier');
-- Un ancien pilotage et une discussion libre restent possibles sur le même chantier.
insert into public.chats (project_id, task_id, kind, effort) values ('00000000-0000-0000-0000-00000000a001', '00000000-0000-0000-0000-00000000b001', 'pilot', 'high');
insert into public.chats (project_id, task_id) values ('00000000-0000-0000-0000-00000000a001', '00000000-0000-0000-0000-00000000b001');
do $$
begin
  begin insert into public.chats (project_id, kind) values ('00000000-0000-0000-0000-00000000a001', 'master'); raise exception 'second Master accepté'; exception when unique_violation then null; end;
  begin insert into public.chats (kind) values ('master'); raise exception 'Master sans projet accepté'; exception when check_violation then null; end;
  begin insert into public.chats (project_id, task_id, kind) values ('00000000-0000-0000-0000-00000000a001', '00000000-0000-0000-0000-00000000b001', 'worker'); raise exception 'seconde session accepté'; exception when unique_violation then null; end;
  begin insert into public.chats (kind) values ('worker'); raise exception 'session sans chantier acceptée'; exception when check_violation then null; end;
  begin insert into public.chats (kind) values ('autre'); raise exception 'genre inconnu accepté'; exception when check_violation then null; end;
  update public.tasks set worker_chat_id = '00000000-0000-0000-0000-00000000c002' where id = '00000000-0000-0000-0000-00000000b001';
end;
$$;

-- Messages : genres, résultat des actions, rapport lié à un chantier.
insert into public.chat_messages (id, chat_id, role, content, status) values
  ('00000000-0000-0000-0000-00000000d001', '00000000-0000-0000-0000-00000000c001', 'user', 'Lance la connexion', 'done');
-- Tout le test tient dans une seule transaction (now() ne bouge pas) : les dates sont fixées à la main pour l'ordre.
update public.chat_messages set created_at = now() - interval '1 hour' where id = '00000000-0000-0000-0000-00000000d001';
do $$
begin
  assert (select kind from public.chat_messages where id = '00000000-0000-0000-0000-00000000d001') = 'text', 'message normal par défaut';
  assert (select actions from public.chat_messages where id = '00000000-0000-0000-0000-00000000d001') = '[]'::jsonb, 'aucune action par défaut';
  begin
    insert into public.chat_messages (chat_id, role, status, kind) values ('00000000-0000-0000-0000-00000000c001', 'assistant', 'done', 'report');
    raise exception 'un rapport d''assistant accepté';
  exception when check_violation then null;
  end;
  begin
    insert into public.chat_messages (chat_id, role, kind) values ('00000000-0000-0000-0000-00000000c001', 'user', 'bavardage');
    raise exception 'genre de message inconnu accepté';
  exception when check_violation then null;
  end;
  begin
    update public.chat_messages set actions = '{"a": 1}'::jsonb where id = '00000000-0000-0000-0000-00000000d001';
    raise exception 'actions qui ne sont pas une liste acceptées';
  exception when check_violation then null;
  end;
  begin
    insert into public.chat_messages (chat_id, role, kind, chantier_id) values ('00000000-0000-0000-0000-00000000c001', 'user', 'report', gen_random_uuid());
    raise exception 'rapport d''un chantier inconnu accepté';
  exception when foreign_key_violation then null;
  end;
end;
$$;

-- Réponse du Master demandée par le moteur après un rapport.
do $$
declare v uuid; v2 uuid; v_n int;
begin
  -- Le dernier message est un message de l'utilisateur sans réponse : une réponse est créée, une seule.
  v := public.request_master_reply('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-00000000e001', 'claude-1', 'opus');
  assert v is not null, 'réponse créée';
  update public.chat_messages set created_at = now() + interval '1 minute' where id = v;
  assert (select status from public.chat_messages where id = v) = 'pending' and (select role from public.chat_messages where id = v) = 'assistant', 'réponse en attente';
  assert (select engine_id from public.chat_messages where id = v) = '00000000-0000-0000-0000-00000000e001', 'moteur imposé';
  assert (select profile_id from public.chats where id = '00000000-0000-0000-0000-00000000c001') = 'claude-1', 'choix mémorisé dans la discussion';
  assert public.request_master_reply('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-00000000e001', 'claude-1', 'opus') is null, 'déjà une réponse en attente';
  update public.chat_messages set status = 'running' where id = v;
  assert public.request_master_reply('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-00000000e001', 'claude-1', 'opus') is null, 'réponse en cours';
  -- Réponse terminée : le dernier message est celui de l'assistant, rien à faire.
  update public.chat_messages set status = 'done', content = 'Lancé.' where id = v;
  assert public.request_master_reply('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-00000000e001', 'claude-1', 'opus') is null, 'rien à traiter';
  -- Un rapport arrive : le Master doit répondre.
  insert into public.chat_messages (chat_id, role, content, kind, chantier_id, created_at)
    values ('00000000-0000-0000-0000-00000000c001', 'user', 'Rapport du chantier…', 'report', '00000000-0000-0000-0000-00000000b001', now() + interval '2 minutes');
  v2 := public.request_master_reply('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-00000000e001', 'claude-2', 'opus');
  assert v2 is not null and v2 <> v, 'réponse au rapport';
  update public.chat_messages set created_at = now() + interval '3 minutes' where id = v2;
  -- Une réponse en erreur n'est jamais relancée toute seule (pas de boucle).
  update public.chat_messages set status = 'error', error = 'limite' where id = v2;
  assert public.request_master_reply('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-00000000e001', 'claude-1', 'opus') is null, 'pas de relance après une erreur';
  -- Ce n'est pas une discussion Master.
  begin
    perform public.request_master_reply('00000000-0000-0000-0000-00000000c002', '00000000-0000-0000-0000-00000000e001', 'claude-1', 'opus');
    raise exception 'réponse demandée pour une session de travail';
  exception when sqlstate 'P0002' then null;
  end;
end;
$$;

-- Notifications : réglages, puis déclencheurs (rapport, fusion, à toi de jouer, question).
do $$
begin
  insert into public.notification_prefs (type, enabled) values ('report', true), ('merged', false), ('failed', true);
  begin insert into public.notification_prefs (type, enabled) values ('autre', true); raise exception 'type inconnu accepté'; exception when check_violation then null; end;
end;
$$;
reset role;
update public.push_config set functions_url = 'https://demo.supabase.co/functions/v1/push';
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000f1';
select public.register_push_subscription('https://fcm.googleapis.com/fcm/send/chantiers', 'p256dh-p256dh-p256dh-p256dh', 'auth-secret');
reset role;
delete from net.calls;

-- Les déclencheurs d'envoi sont « security definer » : on lit net.calls en administrateur, avec auth.uid() = Antoine.
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000f1';
do $$
declare v_msg uuid; v_task uuid := '00000000-0000-0000-0000-00000000b001'; v_reply uuid; v_state text;
begin
  select run_state into v_state from public.tasks where id = v_task;
  assert v_state = 'draft', 'départ';
  -- Rapport : une notification. Message normal : aucune pour ce type.
  insert into public.chat_messages (chat_id, role, content, kind, chantier_id)
    values ('00000000-0000-0000-0000-00000000c001', 'user', 'Bonjour', 'text', null);
  insert into public.chat_messages (id, chat_id, role, content, kind, chantier_id)
    values ('00000000-0000-0000-0000-00000000d0aa', '00000000-0000-0000-0000-00000000c001', 'user', 'Rapport', 'report', v_task);
  assert (select count(*) from net.calls) = 1, 'une requête pour le rapport';
  assert (select body from net.calls) = jsonb_build_object('type', 'report', 'id', '00000000-0000-0000-0000-00000000d0aa'), 'événement : rapport';
  delete from net.calls;

  -- Chantier qui attend Antoine (échec) : « À relire » une seule fois, sans citer « status » dans la requête.
  update public.tasks set run_state = 'queued' where id = v_task;
  update public.tasks set run_state = 'running' where id = v_task;
  assert (select count(*) from net.calls) = 0, 'rien tant que personne n''attend Antoine';
  update public.tasks set run_state = 'failed', attention = 'Le travail a planté.' where id = v_task;
  assert (select count(*) from net.calls) = 1, 'une requête pour l''échec';
  assert (select body from net.calls) = jsonb_build_object('type', 'review', 'id', v_task), 'événement : à relire (la fonction y verra l''échec)';
  update public.tasks set attention = 'Toujours en échec.' where id = v_task;
  assert (select count(*) from net.calls) = 1, 'pas de doublon tant que le chantier reste « À relire »';
  delete from net.calls;

  -- Fusion : une requête, une seule fois.
  update public.tasks set run_state = 'queued', attention = '' where id = v_task;
  update public.tasks set run_state = 'running' where id = v_task;
  update public.tasks set run_state = 'reported' where id = v_task;
  update public.tasks set run_state = 'merging' where id = v_task;
  assert (select count(*) from net.calls) = 0, 'rien avant la fusion';
  update public.tasks set run_state = 'merged' where id = v_task;
  update public.tasks set title = 'Connexion (fusionnée)' where id = v_task;
  assert (select count(*) from net.calls) = 1 and (select body from net.calls) = jsonb_build_object('type', 'merged', 'id', v_task), 'une requête pour la fusion';
  delete from net.calls;

  -- Question du Master : seulement quand le bloc « question » vient d'être exécuté.
  insert into public.chat_messages (id, chat_id, role, content, status)
    values ('00000000-0000-0000-0000-00000000d0bb', '00000000-0000-0000-0000-00000000c001', 'assistant', 'Une question.', 'done');
  update public.chat_messages set actions = '[{"kind": "note", "status": "done", "message": "ok"}]' where id = '00000000-0000-0000-0000-00000000d0bb';
  assert (select count(*) from net.calls) = 0, 'une note n''est pas une question';
  update public.chat_messages set actions = '[{"kind": "question", "status": "done", "message": "Un écran ou deux ?"}]' where id = '00000000-0000-0000-0000-00000000d0bb';
  assert (select count(*) from net.calls) = 1 and (select body from net.calls) = jsonb_build_object('type', 'question', 'id', '00000000-0000-0000-0000-00000000d0bb'), 'une requête pour la question';
  update public.chat_messages set actions = '[{"kind": "question", "status": "done", "message": "Un écran ou deux ?"}, {"kind": "note", "status": "done", "message": "ok"}]' where id = '00000000-0000-0000-0000-00000000d0bb';
  assert (select count(*) from net.calls) = 1, 'pas de doublon';
end;
$$;
set local role authenticated;

-- Supprimer un chantier supprime sa session de travail et son ancien pilotage ; la discussion libre reste.
do $$
declare v_free uuid;
begin
  select id into v_free from public.chats where kind = 'free' and task_id = '00000000-0000-0000-0000-00000000b001';
  assert v_free is not null, 'discussion libre présente';
  delete from public.tasks where id = '00000000-0000-0000-0000-00000000b001';
  assert not exists (select 1 from public.chats where kind in ('worker', 'pilot')), 'session de travail et pilotage supprimés';
  assert exists (select 1 from public.chats where id = v_free and task_id is null), 'la discussion libre reste, détachée du chantier';
  assert exists (select 1 from public.chats where kind = 'master'), 'le Master reste';
  assert (select chantier_id from public.chat_messages where id = '00000000-0000-0000-0000-00000000d0aa') is null, 'le rapport reste, détaché';
end;
$$;

-- Sécurité par ligne : Marie (f2) ne voit rien de ce qui est à Antoine, et ne peut rien faire dessus.
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000f2';
do $$
begin
  assert (select count(*) from public.tasks) = 0, 'chantiers invisibles';
  assert (select count(*) from public.chats where kind = 'master') = 0, 'Master invisible';
  assert (select count(*) from public.chat_messages where kind = 'report') = 0, 'rapports invisibles';
  begin
    perform public.request_master_reply('00000000-0000-0000-0000-00000000c001', gen_random_uuid(), 'claude-1', 'opus');
    raise exception 'réponse demandée sur le Master d''un autre';
  exception when sqlstate 'P0002' then null;
  end;
  update public.tasks set run_state = 'cancelled';
  assert not exists (select 1 from public.tasks), 'rien de modifiable chez un autre';
  begin insert into public.chats (project_id, kind) values ('00000000-0000-0000-0000-00000000a001', 'master'); raise exception 'Master créé sur le projet d''un autre'; exception when foreign_key_violation or unique_violation then null; end;
end;
$$;

-- anon : rien du tout.
reset role;
set local role anon;
do $$
begin
  begin perform count(*) from public.tasks; raise exception 'anon lit les chantiers'; exception when insufficient_privilege then null; end;
  begin perform public.request_master_reply(gen_random_uuid(), gen_random_uuid(), 'x', 'y'); raise exception 'anon appelle request_master_reply'; exception when insufficient_privilege then null; end;
  begin perform public.chantier_status('draft', ''); raise exception 'anon appelle chantier_status'; exception when insufficient_privilege then null; end;
end;
$$;
reset role;

-- Supprimer un projet supprime son Master (et ses chantiers avec leurs sessions) sans erreur.
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000f1';
insert into public.tasks (id, project_id, title) values ('00000000-0000-0000-0000-00000000b002', '00000000-0000-0000-0000-00000000a001', 'Autre');
insert into public.chats (project_id, task_id, kind) values ('00000000-0000-0000-0000-00000000a001', '00000000-0000-0000-0000-00000000b002', 'worker');
do $$
begin
  delete from public.projects where id = '00000000-0000-0000-0000-00000000a001';
  assert not exists (select 1 from public.chats where kind in ('master', 'worker', 'pilot')), 'Master, sessions et pilotages supprimés avec le projet';
  assert not exists (select 1 from public.tasks), 'chantiers supprimés avec le projet';
end;
$$;
reset role;
rollback;
