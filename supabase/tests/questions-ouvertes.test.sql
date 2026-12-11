-- Questions du Master qui attendent (vue open_questions) : quand elles apparaissent, quand elles disparaissent, droits
-- et sécurité par ligne entre deux utilisateurs.
\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-00000000aaf1'), ('00000000-0000-0000-0000-00000000aaf2');

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000aaf1';

insert into public.projects (id, name, color) values
  ('00000000-0000-0000-0000-0000000aa001', 'Recettes', 'sauge'),
  ('00000000-0000-0000-0000-0000000aa002', 'Jardin', 'ocre');
insert into public.chats (id, project_id, kind) values
  ('00000000-0000-0000-0000-0000000ac001', '00000000-0000-0000-0000-0000000aa001', 'master'),
  ('00000000-0000-0000-0000-0000000ac002', '00000000-0000-0000-0000-0000000aa002', 'master');
-- Discussion libre rattachée à un projet : ses « questions » ne comptent pas.
insert into public.chats (id, project_id) values
  ('00000000-0000-0000-0000-0000000ac003', '00000000-0000-0000-0000-0000000aa001');

-- L'ordre des messages est celui des insertions (déclencheur chat_messages_ordre).
create function pg_temp.reponse(p_id text, p_chat text, p_actions jsonb, p_status text default 'done')
returns void language sql as $$
  insert into public.chat_messages (id, chat_id, role, status, content, actions)
  values (('00000000-0000-0000-0000-0000000ad' || p_id)::uuid, ('00000000-0000-0000-0000-0000000ac' || p_chat)::uuid,
    'assistant', p_status, 'Réponse', p_actions);
$$;
create function pg_temp.question(p_text text, p_status text default 'done')
returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('kind', 'question', 'status', p_status, 'message', p_text));
$$;

do $$
declare q public.open_questions;
begin
  assert not exists (select 1 from public.open_questions), 'rien au départ';

  perform pg_temp.reponse('001', '001', '[{"kind": "note", "status": "done", "message": "ok"}]');
  perform pg_temp.reponse('002', '001', pg_temp.question('Refusée ?', 'invalid'));
  perform pg_temp.reponse('003', '001', pg_temp.question('Pas finie ?'), 'error');
  perform pg_temp.reponse('004', '003', pg_temp.question('Discussion libre ?'));
  assert not exists (select 1 from public.open_questions), 'note, bloc invalide, réponse en erreur, discussion libre : rien';

  perform pg_temp.reponse('005', '001', pg_temp.question(E'Un écran ou deux ?\n- Un\n- Deux'));
  select * into strict q from public.open_questions;
  assert q.message_id = '00000000-0000-0000-0000-0000000ad005' and q.chat_id = '00000000-0000-0000-0000-0000000ac001'
    and q.owner_id = '00000000-0000-0000-0000-00000000aaf1' and q.project_id = '00000000-0000-0000-0000-0000000aa001'
    and q.project_name = 'Recettes' and q.project_color = 'sauge' and q.question = E'Un écran ou deux ?\n- Un\n- Deux'
    and q.asked_at is not null, 'toutes les colonnes';

  -- Rapport, événement et réponse automatique sans question : elle attend toujours.
  insert into public.chat_messages (chat_id, role, status, kind, content) values
    ('00000000-0000-0000-0000-0000000ac001', 'user', 'done', 'report', 'Rapport'),
    ('00000000-0000-0000-0000-0000000ac001', 'user', 'done', 'event', 'Information');
  perform pg_temp.reponse('006', '001', '[]');
  assert (select message_id from public.open_questions) = '00000000-0000-0000-0000-0000000ad005', 'les messages automatiques ne répondent pas';

  -- Une question plus récente remplace l'ancienne ; deux dans la même réponse : la dernière.
  perform pg_temp.reponse('007', '001', pg_temp.question('Première ?') || pg_temp.question('Dernière ?'));
  assert (select count(*) from public.open_questions) = 1, 'une seule par projet';
  assert (select question from public.open_questions) = 'Dernière ?', 'la plus récente';

  -- Un second projet attend aussi.
  perform pg_temp.reponse('008', '002', pg_temp.question('Tomates ?'));
  assert (select count(*) from public.open_questions) = 2, 'une par projet qui attend';

  -- Antoine écrit : la question de ce projet n'attend plus, l'autre reste.
  insert into public.chat_messages (chat_id, role, status, content)
    values ('00000000-0000-0000-0000-0000000ac001', 'user', 'done', 'Un seul');
  assert (select array_agg(project_name) from public.open_questions) = array['Jardin'], 'répondue';

  -- Reposée après le message d'Antoine : elle attend de nouveau.
  perform pg_temp.reponse('009', '001', pg_temp.question('Alors, un ou deux ?'));
  assert (select count(*) from public.open_questions) = 2, 'reposée';

  -- Projet archivé : il ne réclame plus rien.
  update public.projects set status = 'archived' where id = '00000000-0000-0000-0000-0000000aa002';
  assert (select array_agg(project_name) from public.open_questions) = array['Recettes'], 'projet archivé ignoré';
end;
$$;

-- Isolation : l'autre utilisateur ne voit que les siennes.
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000aaf2';
do $$
begin
  assert not exists (select 1 from public.open_questions), 'les questions d''Antoine sont invisibles';
  insert into public.projects (id, name) values ('00000000-0000-0000-0000-0000000aa009', 'Chez Marie');
  insert into public.chats (id, project_id, kind)
    values ('00000000-0000-0000-0000-0000000ac009', '00000000-0000-0000-0000-0000000aa009', 'master');
  perform pg_temp.reponse('099', '009', pg_temp.question('À Marie ?'));
  assert (select array_agg(project_name) from public.open_questions) = array['Chez Marie'], 'la sienne seulement';
end;
$$;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000aaf1';
do $$
begin
  assert (select array_agg(project_name) from public.open_questions) = array['Recettes'], 'Antoine ne voit pas celle de Marie';
end;
$$;

-- Droits : lecture pour authenticated et service_role, rien pour anon, aucune écriture.
reset role;
do $$
begin
  assert has_table_privilege('authenticated', 'public.open_questions', 'select'), 'app : lecture';
  assert has_table_privilege('service_role', 'public.open_questions', 'select'), 'fonctions : lecture';
  assert not has_table_privilege('authenticated', 'public.open_questions', 'insert, update, delete'), 'app : pas d''écriture';
  assert not has_table_privilege('service_role', 'public.open_questions', 'insert, update, delete'), 'fonctions : pas d''écriture';
  assert not has_table_privilege('anon', 'public.open_questions', 'select'), 'anon : rien';
  assert (select 'security_invoker=true' = any (reloptions) from pg_class where oid = 'public.open_questions'::regclass),
    'la vue applique les règles de celui qui la lit';
end;
$$;
set local role service_role;
do $$
begin
  assert (select count(*) from public.open_questions
    where owner_id in ('00000000-0000-0000-0000-00000000aaf1', '00000000-0000-0000-0000-00000000aaf2')) = 2,
    'service_role voit toutes les questions (rappels)';
end;
$$;
reset role;
set local role anon;
do $$
begin
  begin perform count(*) from public.open_questions; raise exception 'anon lit les questions'; exception when insufficient_privilege then null; end;
end;
$$;
reset role;
rollback;
