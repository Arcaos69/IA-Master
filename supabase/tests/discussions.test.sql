-- Discussions et moteur local : droits, envoi, réservation.
\set ON_ERROR_STOP on
insert into auth.users values ('aaaaaaaa-0000-0000-0000-000000000001'), ('bbbbbbbb-0000-0000-0000-000000000002');

set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';

insert into public.projects (id, name) values ('11111111-0000-0000-0000-000000000001', 'Projet A');
insert into public.engines (id, name) values ('eeeeeeee-0000-0000-0000-000000000001', 'PC A');
insert into public.chats (id, project_id) values ('cccccccc-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000001');

do $$
declare v_reply uuid; v_job public.chat_messages; v_n int;
begin
  v_reply := public.send_chat_message('cccccccc-0000-0000-0000-000000000001', 'Bonjour', 'eeeeeeee-0000-0000-0000-000000000001', 'claude-1', 'sonnet');
  select count(*) into v_n from public.chat_messages where chat_id = 'cccccccc-0000-0000-0000-000000000001';
  assert v_n = 2, 'deux messages attendus';
  assert (select profile_id from public.chats where id = 'cccccccc-0000-0000-0000-000000000001') = 'claude-1', 'choix mémorisé';

  -- Un second envoi pendant la réponse est refusé.
  begin
    perform public.send_chat_message('cccccccc-0000-0000-0000-000000000001', 'Encore', null, null, null);
    raise exception 'aurait dû être refusé';
  exception when sqlstate '55000' then null;
  end;

  -- Message vide refusé.
  begin
    perform public.send_chat_message('cccccccc-0000-0000-0000-000000000001', '   ', null, null, null);
    raise exception 'aurait dû être refusé';
  exception when sqlstate '22023' then null;
  end;

  select * into v_job from public.claim_chat_job('eeeeeeee-0000-0000-0000-000000000001');
  assert v_job.id = v_reply and v_job.status = 'running', 'réservation';
  select * into v_job from public.claim_chat_job('eeeeeeee-0000-0000-0000-000000000001');
  assert v_job.id is null, 'pas de double réservation';

  update public.chat_messages set content = 'Salut', status = 'done' where id = v_reply;
  v_reply := public.send_chat_message('cccccccc-0000-0000-0000-000000000001', 'Et ensuite ?', 'eeeeeeee-0000-0000-0000-000000000001', 'claude-1', 'sonnet');
  assert v_reply is not null, 'nouvel envoi possible après la réponse';
end;
$$;

-- Un message « utilisateur » ne peut pas rester en attente.
do $$
begin
  insert into public.chat_messages (chat_id, role, status) values ('cccccccc-0000-0000-0000-000000000001', 'user', 'pending');
  raise exception 'aurait dû être refusé';
exception when check_violation then null;
end;
$$;

-- L'autre utilisateur ne voit rien et ne peut rien réserver ni écrire chez A.
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
do $$
declare v_n int; v_job public.chat_messages;
begin
  select count(*) into v_n from public.chat_messages; assert v_n = 0, 'messages invisibles';
  select count(*) into v_n from public.chats; assert v_n = 0, 'discussions invisibles';
  select count(*) into v_n from public.engines; assert v_n = 0, 'moteurs invisibles';
  select * into v_job from public.claim_chat_job('eeeeeeee-0000-0000-0000-000000000001');
  assert v_job.id is null, 'réservation impossible chez un autre';
  begin
    perform public.send_chat_message('cccccccc-0000-0000-0000-000000000001', 'Intrus', null, null, null);
    raise exception 'aurait dû être refusé';
  exception when sqlstate 'P0002' then null;
  end;
  -- Discussion rattachée au projet d'un autre : refusée par la clé composite.
  begin
    insert into public.chats (project_id) values ('11111111-0000-0000-0000-000000000001');
    raise exception 'aurait dû être refusé';
  exception when foreign_key_violation then null;
  end;
end;
$$;

-- Supprimer le projet garde la discussion, détachée.
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
delete from public.projects where id = '11111111-0000-0000-0000-000000000001';
do $$
begin
  assert (select project_id from public.chats where id = 'cccccccc-0000-0000-0000-000000000001') is null, 'discussion détachée';
  assert (select owner_id from public.chats where id = 'cccccccc-0000-0000-0000-000000000001') is not null, 'propriétaire conservé';
end;
$$;

-- anon n'a accès à rien.
reset role;
set role anon;
do $$
begin
  perform 1 from public.chat_messages;
  raise exception 'aurait dû être refusé';
exception when insufficient_privilege then null;
end;
$$;
reset role;

-- Appairage d'un serveur : code à usage unique, propriétaire retrouvé, empreinte seule stockée.
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
create temp table code_test as select public.create_engine_pairing() as code;
grant select on code_test to service_role, authenticated;
do $$
declare v_code text; v_n int;
begin
  select code into v_code from code_test;
  assert length(v_code) = 48, 'code de 48 caractères';
  select count(*) into v_n from public.engine_pairings where code_hash = v_code; assert v_n = 0, 'code jamais stocké en clair';
  -- Un utilisateur ne peut pas consommer un code lui-même.
  begin
    perform public.consume_engine_pairing(v_code);
    raise exception 'aurait dû être refusé';
  exception when insufficient_privilege then null;
  end;
end;
$$;
reset role;
set role service_role;
do $$
declare v_code text; v_owner uuid;
begin
  select code into v_code from code_test;
  v_owner := public.consume_engine_pairing(v_code);
  assert v_owner = 'aaaaaaaa-0000-0000-0000-000000000001', 'propriétaire retrouvé';
  v_owner := public.consume_engine_pairing(v_code);
  assert v_owner is null, 'code à usage unique';
  assert public.consume_engine_pairing('faux') is null, 'faux code refusé';
end;
$$;
reset role;

-- Plusieurs scripts restent valables tant qu'aucun serveur n'est relié ; le premier utilisé annule les autres.
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
create temp table code_ancien as select public.create_engine_pairing() as code;
create temp table code_nouveau as select public.create_engine_pairing() as code;
create temp table code_annule as select public.create_engine_pairing() as code;
grant select on code_ancien, code_nouveau, code_annule to service_role, authenticated;
reset role;
set role service_role;
do $$
begin
  assert public.consume_engine_pairing((select code from code_ancien)) is not null, 'ancien script toujours valable';
  assert public.consume_engine_pairing((select code from code_nouveau)) is null, 'les autres scripts sont annulés après appairage';
end;
$$;
reset role;
-- Annulation explicite (script partagé par erreur).
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
drop table code_annule;
create temp table code_annule as select public.create_engine_pairing() as code;
grant select on code_annule to service_role;
do $$ begin assert public.revoke_engine_pairings() = 1, 'un script annulé'; end; $$;
reset role;
set role service_role;
do $$ begin assert public.consume_engine_pairing((select code from code_annule)) is null, 'script annulé refusé'; end; $$;
reset role;

-- Commandes à distance : visibles par le seul propriétaire.
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
insert into public.engine_commands (engine_id, kind, profile_id) values ('eeeeeeee-0000-0000-0000-000000000001', 'login', 'claude-1');
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
do $$
begin
  assert (select count(*) from public.engine_commands) = 0, 'commandes invisibles pour un autre';
  begin
    insert into public.engine_commands (engine_id, kind) values ('eeeeeeee-0000-0000-0000-000000000001', 'update');
    raise exception 'aurait dû être refusé';
  exception when foreign_key_violation then null;
  end;
end;
$$;
reset role;

-- Suivi d'installation : enregistré par la fonction (service_role) pour un code connu, visible par son propriétaire.
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
create temp table code_suivi as select public.create_engine_pairing() as code;
grant select on code_suivi to service_role;
reset role;
set role service_role;
do $$
begin
  assert public.record_engine_report((select code from code_suivi), 'Préparation : paquets installés'), 'message enregistré';
  assert not public.record_engine_report('0000', 'x'), 'code inconnu ignoré';
end;
$$;
reset role;
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
do $$
begin
  assert (select count(*) from public.engine_pairings where last_report = 'Préparation : paquets installés') = 1, 'visible par le propriétaire';
  begin
    perform public.record_engine_report('x', 'y');
    raise exception 'aurait dû être refusé';
  exception when insufficient_privilege then null;
  end;
end;
$$;
reset role;

