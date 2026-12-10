-- Ordre des messages : la question avant sa réponse, même créées dans la même transaction.
\set ON_ERROR_STOP on
insert into auth.users values ('aaaaaaaa-0000-0000-0000-0000000000f1') on conflict do nothing;

set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-0000000000f1';

insert into public.engines (id, name) values ('eeeeeeee-0000-0000-0000-0000000000f1', 'PC ordre');
insert into public.chats (id) values ('cccccccc-0000-0000-0000-0000000000f1');

do $$
declare v_reply uuid; v_q timestamptz; v_r timestamptz; v_explicit timestamptz;
begin
  v_reply := public.send_chat_message('cccccccc-0000-0000-0000-0000000000f1', 'Question', 'eeeeeeee-0000-0000-0000-0000000000f1', 'claude-1', 'sonnet');
  select created_at into v_q from public.chat_messages where chat_id = 'cccccccc-0000-0000-0000-0000000000f1' and role = 'user';
  select created_at into v_r from public.chat_messages where id = v_reply;
  assert v_r > v_q, 'la réponse doit être datée après la question';

  -- Un message daté dans le passé passe quand même après le dernier.
  insert into public.chat_messages (chat_id, role, content, created_at)
    values ('cccccccc-0000-0000-0000-0000000000f1', 'user', 'Rapport', now() - interval '1 hour')
    returning created_at into v_explicit;
  assert v_explicit > v_r, 'un nouveau message vient toujours après le dernier';
end;
$$;

reset role;
