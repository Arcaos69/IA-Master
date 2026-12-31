-- Transcriptions vocales : chacun chez soi, ni autre compte ni connecteur, audio dans son propre dossier.
\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-0000000000a1'), ('00000000-0000-0000-0000-0000000000b1');

do $$ begin
  assert (select not public and file_size_limit = 10485760 and allowed_mime_types = array['audio/wav']
          from storage.buckets where id = 'transcriptions'), 'espace privé, limité';
end $$;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a1';
insert into public.engines (id, name) values ('00000000-0000-0000-0000-00000000a1e1', 'Serveur A');
insert into storage.objects (bucket_id, name)
  values ('transcriptions', '00000000-0000-0000-0000-0000000000a1/voix.wav');
insert into public.transcription_requests (id, engine_id, audio_path) values (
  '00000000-0000-0000-0000-00000000a1f1', '00000000-0000-0000-0000-00000000a1e1',
  '00000000-0000-0000-0000-0000000000a1/voix.wav');

do $$
declare
  v_engine uuid := '00000000-0000-0000-0000-00000000a1e1';
  v_a text := '00000000-0000-0000-0000-0000000000a1';
  v_path text;
begin
  -- Chemin hors de son dossier, avec « .. » ou d'un autre type : refusé.
  foreach v_path in array array[
    '00000000-0000-0000-0000-0000000000b1/voix.wav', v_a || '/../x.wav', v_a || '/voix.mp3'
  ] loop
    begin
      insert into public.transcription_requests (engine_id, audio_path) values (v_engine, v_path);
      raise exception 'chemin % : aurait dû être refusé', v_path;
    exception when check_violation then null;
    end;
  end loop;
  begin
    insert into public.transcription_requests (engine_id, audio_path, status, text)
      values (v_engine, v_a || '/y.wav', 'done', 'texte');
    raise exception 'demande déjà remplie : aurait dû être refusée';
  exception when insufficient_privilege then null;
  end;
end $$;

-- Un autre compte.
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000b1';
do $$
declare
  v_n int;
  v_a text := '00000000-0000-0000-0000-0000000000a1';
begin
  select count(*) into v_n from public.transcription_requests; assert v_n = 0, 'demandes invisibles';
  select count(*) into v_n from storage.objects; assert v_n = 0, 'audio invisible';
  update public.transcription_requests set status = 'cancelled';
  get diagnostics v_n = row_count; assert v_n = 0, 'pas de modification';
  delete from public.transcription_requests;
  get diagnostics v_n = row_count; assert v_n = 0, 'pas de suppression';
  delete from storage.objects;
  get diagnostics v_n = row_count; assert v_n = 0, 'audio non supprimable';
  begin
    insert into storage.objects (bucket_id, name) values ('transcriptions', v_a || '/intrus.wav');
    raise exception 'dépôt chez autrui : aurait dû être refusé';
  exception when insufficient_privilege then null;
  end;
  -- Le moteur d'un autre compte.
  begin
    insert into public.transcription_requests (engine_id, audio_path)
      values ('00000000-0000-0000-0000-00000000a1e1', '00000000-0000-0000-0000-0000000000b1/voix.wav');
    raise exception 'moteur d’un autre : aurait dû être refusé';
  exception when foreign_key_violation then null;
  end;
  begin
    insert into public.transcription_requests (owner_id, engine_id, audio_path)
      values (v_a::uuid, '00000000-0000-0000-0000-00000000a1e1', v_a || '/z.wav');
    raise exception 'au nom d’un autre : aurait dû être refusé';
  exception when insufficient_privilege then null;
  end;
end $$;

-- Le même compte, avec le jeton d'un connecteur.
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a1';
set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-0000000000a1","client_id":"connecteur"}';
do $$
declare
  v_n int;
  v_a text := '00000000-0000-0000-0000-0000000000a1';
begin
  select count(*) into v_n from public.transcription_requests; assert v_n = 0, 'connecteur : demandes invisibles';
  select count(*) into v_n from storage.objects; assert v_n = 0, 'connecteur : audio invisible';
  delete from storage.objects;
  get diagnostics v_n = row_count; assert v_n = 0, 'connecteur : audio non supprimable';
  begin
    insert into storage.objects (bucket_id, name) values ('transcriptions', v_a || '/c.wav');
    raise exception 'connecteur, dépôt : aurait dû être refusé';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.transcription_requests (engine_id, audio_path)
      values ('00000000-0000-0000-0000-00000000a1e1', v_a || '/c.wav');
    raise exception 'connecteur, demande : aurait dû être refusée';
  exception when insufficient_privilege then null;
  end;
end $$;

reset role;
do $$ begin
  assert (select count(*) = 1 and bool_and(status = 'pending') from public.transcription_requests), 'demande intacte';
  assert (select count(*) = 1 from storage.objects where bucket_id = 'transcriptions'), 'audio intact';
end $$;
rollback;
