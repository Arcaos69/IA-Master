-- Notifications Android (jetons FCM) : droits, sécurité par ligne, enregistrement, déclencheurs.
-- pg_net et pg_cron sont remplacés par des bouchons (stubs.sql) : net.calls note chaque requête qui partirait.
\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-0000000000e1'), ('00000000-0000-0000-0000-0000000000e2');

-- Anonyme : rien.
set local role anon;
do $$
begin
  begin perform count(*) from public.fcm_tokens; raise exception 'anon lit les jetons'; exception when insufficient_privilege then null; end;
  begin perform public.register_fcm_token('jeton-jeton-jeton-jeton-1'); raise exception 'anon enregistre'; exception when insufficient_privilege then null; end;
end;
$$;
reset role;

-- Connecté : fonctions internes inaccessibles, insertion directe impossible.
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e1';
do $$
begin
  begin perform public.push_has_target(auth.uid()); raise exception 'push_has_target appelable'; exception when insufficient_privilege then null; end;
  begin
    insert into public.fcm_tokens (token) values ('jeton-direct-jeton-direct-1');
    raise exception 'insertion directe possible';
  exception when insufficient_privilege then null;
  end;
end;
$$;

-- Enregistrement : valeurs vérifiées, un seul jeton par appareil.
do $$
declare v_id uuid; v_id2 uuid;
begin
  v_id := public.register_fcm_token('jeton-jeton-jeton-jeton-1', 'Pixel 8');
  assert v_id is not null, 'jeton créé';
  assert (select owner_id from public.fcm_tokens where id = v_id) = auth.uid(), 'propriétaire = session';
  v_id2 := public.register_fcm_token('jeton-jeton-jeton-jeton-1', 'Pixel 8 Pro');
  assert v_id2 = v_id and (select count(*) from public.fcm_tokens) = 1, 'un seul enregistrement par appareil';
  assert (select device from public.fcm_tokens where id = v_id) = 'Pixel 8 Pro', 'nom mis à jour';
  begin perform public.register_fcm_token(null); raise exception 'jeton vide accepté'; exception when sqlstate '22023' then null; end;
  begin perform public.register_fcm_token('court'); raise exception 'jeton trop court accepté'; exception when sqlstate '22023' then null; end;
end;
$$;

-- Le second compte ne voit pas le jeton du premier, et ne peut pas le supprimer.
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e2';
do $$
begin
  assert (select count(*) from public.fcm_tokens) = 0, 'jeton d''un autre compte invisible';
  delete from public.fcm_tokens;
  perform public.register_fcm_token('jeton-jeton-jeton-jeton-2');
  assert (select count(*) from public.fcm_tokens) = 1, 'chacun voit son jeton';
end;
$$;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e1';
do $$
begin
  assert (select count(*) from public.fcm_tokens) = 1, 'le jeton du premier compte est intact';
  assert (select token from public.fcm_tokens) = 'jeton-jeton-jeton-jeton-1', 'et c''est le sien';
end;
$$;

-- Le même téléphone se reconnecte avec l'autre compte : il reprend le jeton.
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e2';
select public.register_fcm_token('jeton-jeton-jeton-jeton-1');
do $$
begin
  assert (select count(*) from public.fcm_tokens) = 2, 'le second compte a maintenant les deux jetons';
end;
$$;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e1';
do $$
begin
  assert (select count(*) from public.fcm_tokens) = 0, 'le premier compte a perdu le jeton repris';
end;
$$;
reset role;

-- La fonction push (service_role) lit et supprime les jetons invalides.
set local role service_role;
do $$
begin
  assert (select count(*) from public.fcm_tokens) = 2, 'service_role lit tout';
  delete from public.fcm_tokens where token = 'jeton-jeton-jeton-jeton-2';
  assert (select count(*) from public.fcm_tokens) = 1, 'service_role supprime un jeton invalide';
end;
$$;
reset role;

-- Déclencheurs : un jeton Android suffit pour prévenir la fonction (sans abonnement web).
update public.push_config set functions_url = 'https://demo.supabase.co/functions/v1/push';
delete from net.calls;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e2';
insert into public.chats (id, title) values ('00000000-0000-0000-0000-0000000000e3', 'Android');
insert into public.chat_messages (id, chat_id, role, status) values ('00000000-0000-0000-0000-0000000000e4', '00000000-0000-0000-0000-0000000000e3', 'assistant', 'running');
update public.chat_messages set status = 'done', content = 'Voici' where id = '00000000-0000-0000-0000-0000000000e4';
reset role;
do $$
begin
  assert (select count(*) from net.calls) = 1, 'une requête : e2 a un jeton Android';
  assert (select body from net.calls) = jsonb_build_object('type', 'reply', 'id', '00000000-0000-0000-0000-0000000000e4'), 'événement : réponse';
end;
$$;
delete from net.calls;

-- Sans appareil (web ou Android) : rien.
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e1';
insert into public.chats (id, title) values ('00000000-0000-0000-0000-0000000000e5', 'Sans appareil');
insert into public.chat_messages (id, chat_id, role, status) values ('00000000-0000-0000-0000-0000000000e6', '00000000-0000-0000-0000-0000000000e5', 'assistant', 'running');
update public.chat_messages set status = 'done' where id = '00000000-0000-0000-0000-0000000000e6';
reset role;
do $$
begin
  assert (select count(*) from net.calls) = 0, 'aucun appareil : pas de requête';
end;
$$;

-- Vérification de chaque minute : un jeton Android suffit aussi.
select public.push_tick();
do $$
begin
  assert (select count(*) from net.calls) = 1, 'push_tick prévient la fonction avec un jeton Android';
end;
$$;

rollback;
