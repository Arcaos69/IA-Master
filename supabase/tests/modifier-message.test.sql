-- Modifier un message : contenu remplacé, messages suivants supprimés, sessions vidées, refus des cas interdits.
\set ON_ERROR_STOP on
insert into auth.users values ('aaaaaaaa-0000-0000-0000-0000000000d1'), ('bbbbbbbb-0000-0000-0000-0000000000d2');

set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-0000000000d1';
insert into public.engines (id, name) values ('eeeeeeee-0000-0000-0000-0000000000d1', 'PC modif');
insert into public.projects (id, name, repo_url) values ('11111111-0000-0000-0000-0000000000d1', 'Projet', 'https://github.com/a/b');
insert into public.chats (id, sessions) values ('cccccccc-0000-0000-0000-0000000000d1', '{"claude-1":"sess-ancienne"}');
insert into public.chats (id, kind, project_id) values ('cccccccc-0000-0000-0000-0000000000d2', 'master', '11111111-0000-0000-0000-0000000000d1');
insert into public.tasks (id, project_id, title) values ('22222222-0000-0000-0000-0000000000d1', '11111111-0000-0000-0000-0000000000d1', 'Chantier');
insert into public.chats (id, kind, task_id, project_id) values ('cccccccc-0000-0000-0000-0000000000d3', 'worker', '22222222-0000-0000-0000-0000000000d1', '11111111-0000-0000-0000-0000000000d1');

do $$
declare
  c constant uuid := 'cccccccc-0000-0000-0000-0000000000d1';
  e constant uuid := 'eeeeeeee-0000-0000-0000-0000000000d1';
  v_r1 uuid; v_r2 uuid; v_r3 uuid; v_first uuid; v_second uuid; v_new uuid; v_report uuid;
begin
  v_r1 := public.send_chat_message(c, 'Premier', e, 'claude-1', 'sonnet');
  update public.chat_messages set status = 'done', content = 'R1' where id = v_r1;
  v_r2 := public.send_chat_message(c, 'Deuxième', e, 'claude-1', 'sonnet');
  update public.chat_messages set status = 'done', content = 'R2' where id = v_r2;
  select id into v_first from public.chat_messages where chat_id = c and content = 'Premier';
  select id into v_second from public.chat_messages where chat_id = c and content = 'Deuxième';

  -- Réponse en cours : refusé (même code que l'envoi).
  v_r3 := public.send_chat_message(c, 'Troisième', e, 'claude-1', 'sonnet');
  begin
    perform public.edit_chat_message(v_first, 'X', e, 'claude-1', 'sonnet');
    raise exception 'aurait dû être refusé';
  exception when sqlstate '55000' then null;
  end;
  update public.chat_messages set status = 'done', content = 'R3' where id = v_r3;

  -- Réponse de l'IA : refusé.
  begin
    perform public.edit_chat_message(v_r1, 'X', e, 'claude-1', 'sonnet');
    raise exception 'aurait dû être refusé';
  exception when sqlstate '42501' then null;
  end;

  -- Message automatique (rapport) : refusé.
  insert into public.chat_messages (chat_id, role, content, kind) values (c, 'user', 'Rapport', 'report') returning id into v_report;
  begin
    perform public.edit_chat_message(v_report, 'X', e, 'claude-1', 'sonnet');
    raise exception 'aurait dû être refusé';
  exception when sqlstate '42501' then null;
  end;
  delete from public.chat_messages where id = v_report;

  -- Contenu vide sans pièce jointe : refusé.
  begin
    perform public.edit_chat_message(v_second, '   ', e, 'claude-1', 'sonnet');
    raise exception 'aurait dû être refusé';
  exception when sqlstate '22023' then null;
  end;

  -- Modification du deuxième message : remplacé, suite supprimée, session oubliée, nouvelle réponse en attente.
  v_new := public.edit_chat_message(v_second, 'Deuxième corrigé', e, 'claude-2', 'opus');
  assert (select content from public.chat_messages where id = v_second) = 'Deuxième corrigé', 'contenu remplacé';
  assert (select edited_at from public.chat_messages where id = v_second) is not null, 'marqué modifié';
  assert (select edited_at from public.chat_messages where id = v_first) is null, 'autre message non marqué';
  assert (select count(*) from public.chat_messages where chat_id = c) = 4, 'premier, R1, deuxième corrigé, nouvelle réponse';
  assert not exists (select 1 from public.chat_messages where content in ('Troisième', 'R2', 'R3')), 'suite supprimée';
  assert (select status from public.chat_messages where id = v_new) = 'pending', 'nouvelle réponse en attente';
  assert (select sessions from public.chats where id = c) = '{}'::jsonb, 'sessions vidées';
  assert (select profile_id || model from public.chats where id = c) = 'claude-2opus', 'choix de l''IA mis à jour';
  assert (select profile_id || model from public.chat_messages where id = v_new) = 'claude-2opus', 'réponse pour la bonne IA';
  assert (select created_at from public.chat_messages where id = v_new) > (select created_at from public.chat_messages where id = v_second), 'réponse après la question';

  -- Le moteur réserve cette réponse comme une réponse normale.
  assert (select id from public.claim_chat_job(e)) = v_new, 'réponse réservable par le moteur';
  update public.chat_messages set status = 'done', content = 'R2 bis' where id = v_new;

  -- Premier message modifié : tout le reste part.
  perform public.edit_chat_message(v_first, 'Premier corrigé', e, 'claude-1', 'sonnet');
  assert (select count(*) from public.chat_messages where chat_id = c) = 2, 'premier corrigé et nouvelle réponse';
  assert not exists (select 1 from public.chat_messages where id in (v_second, v_r1)), 'tout ce qui suit le premier est retiré';
  update public.chat_messages set status = 'done' where chat_id = c and status = 'pending';
end;
$$;

-- Pièces jointes : gardées, texte vide accepté.
do $$
declare
  c constant uuid := 'cccccccc-0000-0000-0000-0000000000d1';
  v_att jsonb := '[{"path":"aaaaaaaa-0000-0000-0000-0000000000d1/cccccccc-0000-0000-0000-0000000000d1/1-photo.jpg","name":"photo.jpg","type":"image/jpeg","size":10}]';
  v_id uuid;
begin
  perform public.send_chat_message(c, '', null, null, null, v_att);
  select id into v_id from public.chat_messages where chat_id = c and attachments = v_att;
  update public.chat_messages set status = 'done' where chat_id = c and status = 'pending';
  perform public.edit_chat_message(v_id, '', null, null, null);
  assert (select attachments from public.chat_messages where id = v_id) = v_att, 'pièces jointes gardées';
  update public.chat_messages set status = 'done' where chat_id = c and status = 'pending';
  perform public.edit_chat_message(v_id, 'Avec texte', null, null, null);
  assert (select content from public.chat_messages where id = v_id) = 'Avec texte', 'texte ajouté';
  update public.chat_messages set status = 'done' where chat_id = c and status = 'pending';
end;
$$;

-- Master : modifiable, session de chaque modèle oubliée. Session de travail : refusée.
do $$
declare
  m constant uuid := 'cccccccc-0000-0000-0000-0000000000d2';
  w constant uuid := 'cccccccc-0000-0000-0000-0000000000d3';
  v_r uuid; v_id uuid; v_wid uuid;
begin
  update public.chats set sessions = '{"claude-1":"a","claude-1:sonnet":"b"}' where id = m;
  v_r := public.send_chat_message(m, 'Lance le chantier', null, null, null);
  update public.chat_messages set status = 'done', content = 'Fait' where id = v_r;
  select id into v_id from public.chat_messages where chat_id = m and role = 'user';
  perform public.edit_chat_message(v_id, 'Ne lance rien', null, null, null);
  assert (select sessions from public.chats where id = m) = '{}'::jsonb, 'sessions du Master vidées';
  assert not exists (select 1 from public.chat_messages where id = v_r), 'réponse du Master retirée';

  insert into public.chat_messages (chat_id, role, content) values (w, 'user', 'Mission') returning id into v_wid;
  begin
    perform public.edit_chat_message(v_wid, 'X', null, null, null);
    raise exception 'aurait dû être refusé';
  exception when sqlstate '42501' then null;
  end;
end;
$$;

-- Discussion d'un autre utilisateur : message introuvable (sécurité par ligne), rien n'est modifié.
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-0000000000d2';
do $$
declare v_id uuid;
begin
  select id into v_id from public.chat_messages limit 1;
  assert v_id is null, 'un autre utilisateur ne voit rien';
  begin
    perform public.edit_chat_message('99999999-0000-0000-0000-000000000000', 'Piraté', null, null, null);
    raise exception 'aurait dû être refusé';
  exception when sqlstate 'P0002' then null;
  end;
end;
$$;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-0000000000d1';
do $$
begin
  assert not exists (select 1 from public.chat_messages where content = 'Piraté'), 'message d''un autre intact';
end;
$$;

reset role;
