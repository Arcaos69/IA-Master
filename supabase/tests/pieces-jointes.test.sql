-- Pièces jointes : envoi avec fichiers, validation des chemins (dossier du propriétaire).
\set ON_ERROR_STOP on
insert into auth.users values ('aaaaaaaa-0000-0000-0000-0000000000a1'), ('bbbbbbbb-0000-0000-0000-0000000000b2');

set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-0000000000a1';
insert into public.engines (id, name) values ('eeeeeeee-0000-0000-0000-0000000000e1', 'Serveur');
insert into public.chats (id) values ('cccccccc-0000-0000-0000-0000000000c1');

do $$
declare v_reply uuid; v_att jsonb; v_ok boolean;
begin
  -- Photo seule, sans texte : accepté.
  v_att := '[{"path":"aaaaaaaa-0000-0000-0000-0000000000a1/cccccccc-0000-0000-0000-0000000000c1/1-photo.jpg","name":"photo.jpg","type":"image/jpeg","size":123456}]';
  v_reply := public.send_chat_message('cccccccc-0000-0000-0000-0000000000c1', '', 'eeeeeeee-0000-0000-0000-0000000000e1', 'claude-1', 'sonnet', v_att);
  assert (select attachments from public.chat_messages where chat_id = 'cccccccc-0000-0000-0000-0000000000c1' and role = 'user') = v_att, 'pièce jointe enregistrée';
  update public.chat_messages set status = 'done', content = 'Vu' where id = v_reply;

  -- Fichier rangé dans le dossier de quelqu'un d'autre : refusé.
  begin
    perform public.send_chat_message('cccccccc-0000-0000-0000-0000000000c1', 'x', null, null, null,
      '[{"path":"bbbbbbbb-0000-0000-0000-0000000000b2/cccccccc-0000-0000-0000-0000000000c1/a.png","name":"a.png","type":"image/png","size":1}]');
    raise exception 'aurait dû être refusé';
  exception when sqlstate '22023' then null;
  end;

  -- Chemin qui remonte d'un dossier : refusé.
  begin
    perform public.send_chat_message('cccccccc-0000-0000-0000-0000000000c1', 'x', null, null, null,
      '[{"path":"aaaaaaaa-0000-0000-0000-0000000000a1/cccccccc-0000-0000-0000-0000000000c1/../a.png","name":"a.png","type":"image/png","size":1}]');
    raise exception 'aurait dû être refusé';
  exception when sqlstate '22023' then null;
  end;

  -- Trop gros (plus de 20 Mo) : refusé.
  begin
    perform public.send_chat_message('cccccccc-0000-0000-0000-0000000000c1', 'x', null, null, null,
      '[{"path":"aaaaaaaa-0000-0000-0000-0000000000a1/cccccccc-0000-0000-0000-0000000000c1/a.pdf","name":"a.pdf","type":"application/pdf","size":30000000}]');
    raise exception 'aurait dû être refusé';
  exception when sqlstate '22023' then null;
  end;

  -- Ni texte ni fichier : refusé.
  begin
    perform public.send_chat_message('cccccccc-0000-0000-0000-0000000000c1', '', null, null, null, '[]');
    raise exception 'aurait dû être refusé';
  exception when sqlstate '22023' then null;
  end;

  -- Écriture directe contournant la fonction : la contrainte bloque aussi.
  begin
    insert into public.chat_messages (chat_id, role, content, attachments)
      values ('cccccccc-0000-0000-0000-0000000000c1', 'user', 'x',
        '[{"path":"bbbbbbbb-0000-0000-0000-0000000000b2/x/a.png","name":"a.png","type":"image/png","size":1}]');
    raise exception 'aurait dû être refusé';
  exception when check_violation then null;
  end;

  -- L'ancien appel (sans pièces jointes) marche toujours.
  v_reply := public.send_chat_message('cccccccc-0000-0000-0000-0000000000c1', 'Merci', null, null, null);
  assert v_reply is not null, 'envoi sans pièce jointe';
end;
$$;

reset role;
