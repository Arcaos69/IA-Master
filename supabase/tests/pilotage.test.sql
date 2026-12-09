\set ON_ERROR_STOP on
-- Conversation de pilotage : une seule par partie, toujours liée à une partie, effort contrôlé.
begin;
insert into auth.users values ('00000000-0000-0000-0000-0000000000d1');
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000d1';

insert into public.projects (id, name) values ('00000000-0000-0000-0000-0000000000a1', 'Projet');
insert into public.tasks (id, project_id, title) values ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a1', 'Connexion');
insert into public.chats (project_id, task_id, kind, effort, model)
  values ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'pilot', 'high', 'opus');
-- Une discussion libre sur la même partie reste possible.
insert into public.chats (project_id, task_id) values ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1');

do $$ begin
  begin
    insert into public.chats (task_id, kind) values ('00000000-0000-0000-0000-0000000000b1', 'pilot');
    raise exception 'un second pilotage aurait dû être refusé';
  exception when unique_violation then null;
  end;
  begin
    insert into public.chats (kind) values ('pilot');
    raise exception 'un pilotage sans partie aurait dû être refusé';
  exception when check_violation then null;
  end;
  begin
    insert into public.chats (kind, effort) values ('free', 'extreme');
    raise exception 'un effort inconnu aurait dû être refusé';
  exception when check_violation then null;
  end;
end $$;
rollback;
