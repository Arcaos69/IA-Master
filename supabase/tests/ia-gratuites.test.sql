-- IA gratuites : nouvelle commande « add_ai » et nouveaux outils acceptés.
\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-0000000000a7');
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a7';
insert into public.engines (id, name) values ('00000000-0000-0000-0000-0000000000f7', 'Serveur');
insert into public.engine_commands (engine_id, kind, profile_id)
  values ('00000000-0000-0000-0000-0000000000f7', 'add_ai', 'groq'),
         ('00000000-0000-0000-0000-0000000000f7', 'login', 'claude-1');
insert into public.quota_readings (engine_id, profile_id, tool, "window", label)
  values ('00000000-0000-0000-0000-0000000000f7', 'groq', 'groq', 'jour', 'Jour'),
         ('00000000-0000-0000-0000-0000000000f7', 'openrouter', 'openrouter', 'jour', 'Jour');

do $$
begin
  begin
    insert into public.engine_commands (engine_id, kind) values ('00000000-0000-0000-0000-0000000000f7', 'autre');
    raise exception 'une commande inconnue aurait dû être refusée';
  exception when check_violation then null;
  end;
end;
$$;
rollback;
