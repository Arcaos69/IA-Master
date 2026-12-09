-- Notifications push : droits, sécurité par ligne, déclencheurs (réponse, relecture, limite), mémoire d'état.
-- pg_net et pg_cron sont remplacés par des bouchons (stubs.sql) : net.calls note chaque requête qui partirait.
\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-0000000000b1'), ('00000000-0000-0000-0000-0000000000b2');

-- Réglages générés automatiquement : un secret aléatoire, ni clé VAPID ni adresse tant que la fonction ne s'est pas présentée.
do $$
declare v public.push_config;
begin
  select * into v from public.push_config;
  assert v.id and v.trigger_secret ~ '^[0-9a-f]{64}$', 'secret partagé généré en SQL (32 octets)';
  assert v.vapid_keys is null and v.functions_url is null, 'rien d''inscrit avant le premier appel de la fonction';
  assert (select count(*) from public.push_config) = 1, 'une seule ligne';
  -- Les tâches planifiées sont bien créées.
  assert (select schedule from cron.job where jobname = 'push-tick') = '* * * * *', 'vérification chaque minute';
  assert (select command from cron.job where jobname = 'push-tick') = 'select public.push_tick()', 'commande de la tâche';
  assert exists (select 1 from cron.job where jobname = 'job-run-details-cleanup'), 'nettoyage du journal pg_cron';
end;
$$;

-- Rien n'est lisible ni appelable depuis l'API pour les réglages et la mémoire.
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000b1';
do $$
begin
  begin perform count(*) from public.push_config; raise exception 'push_config lisible'; exception when insufficient_privilege then null; end;
  begin perform count(*) from public.notification_state; raise exception 'notification_state lisible'; exception when insufficient_privilege then null; end;
  begin perform public.claim_notification_state(auth.uid(), 'k', null, 'x'); raise exception 'claim appelable'; exception when insufficient_privilege then null; end;
  begin perform public.push_notify('{}'::jsonb); raise exception 'push_notify appelable'; exception when insufficient_privilege then null; end;
  begin perform public.push_tick(); raise exception 'push_tick appelable'; exception when insufficient_privilege then null; end;
  begin
    insert into public.push_subscriptions (endpoint, p256dh, auth_secret)
      values ('https://fcm.googleapis.com/fcm/send/direct', 'p256dh-p256dh-p256dh-p256dh', 'auth-secret');
    raise exception 'insertion directe possible';
  exception when insufficient_privilege then null;
  end;
end;
$$;

reset role;
set local role anon;
do $$
begin
  begin perform count(*) from public.push_subscriptions; raise exception 'anon lit les abonnements'; exception when insufficient_privilege then null; end;
  begin perform count(*) from public.notification_prefs; raise exception 'anon lit les réglages'; exception when insufficient_privilege then null; end;
  begin perform public.register_push_subscription('https://push.example/a', 'p256dh-p256dh-p256dh-p256dh', 'auth-secret'); raise exception 'anon abonne'; exception when insufficient_privilege then null; end;
end;
$$;
reset role;

-- Antoine (b1) : discussion avec une réponse en cours, un projet et une partie, un moteur.
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000b1';
insert into public.projects (id, name) values ('00000000-0000-0000-0000-0000000000a1', 'Site vitrine');
insert into public.tasks (id, project_id, title) values ('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000a1', 'Page d''accueil');
insert into public.engines (id, name) values ('00000000-0000-0000-0000-0000000000f1', 'Serveur A');
insert into public.chats (id, title) values ('00000000-0000-0000-0000-0000000000c1', 'Idées de nom');
insert into public.chat_messages (id, chat_id, role, content, status) values
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000c1', 'user', 'Bonjour', 'done'),
  ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000c1', 'assistant', '', 'running'),
  ('00000000-0000-0000-0000-0000000000d3', '00000000-0000-0000-0000-0000000000c1', 'assistant', '', 'pending'),
  ('00000000-0000-0000-0000-0000000000d4', '00000000-0000-0000-0000-0000000000c1', 'assistant', '', 'pending');

-- Abonnement d'un appareil : fonction réservée aux connectés, valeurs vérifiées.
do $$
declare v_id uuid; v_id2 uuid;
begin
  v_id := public.register_push_subscription('https://fcm.googleapis.com/fcm/send/aaa', 'p256dh-p256dh-p256dh-p256dh', 'auth-secret', 'Mozilla/5.0 Test');
  assert v_id is not null, 'abonnement créé';
  assert (select owner_id from public.push_subscriptions where id = v_id) = auth.uid(), 'propriétaire = session';
  -- Même appareil, nouvel appel : mise à jour, pas de doublon.
  v_id2 := public.register_push_subscription('https://fcm.googleapis.com/fcm/send/aaa', 'nouvelle-cle-nouvelle-cle-12', 'nouveau-secret');
  assert v_id2 = v_id and (select count(*) from public.push_subscriptions) = 1, 'un seul abonnement par appareil';
  assert (select p256dh from public.push_subscriptions where id = v_id) = 'nouvelle-cle-nouvelle-cle-12', 'clés remplacées';
  begin perform public.register_push_subscription('http://fcm.googleapis.com/fcm/send/aaa', 'p256dh-p256dh-p256dh-p256dh', 'auth-secret'); raise exception 'http accepté'; exception when sqlstate '22023' then null; end;
  begin perform public.register_push_subscription(null, 'p256dh-p256dh-p256dh-p256dh', 'auth-secret'); raise exception 'adresse vide acceptée'; exception when sqlstate '22023' then null; end;
  begin perform public.register_push_subscription('https://fcm.googleapis.com/fcm/send/bbb', 'court', 'auth-secret'); raise exception 'clé trop courte acceptée'; exception when sqlstate '22023' then null; end;
  -- Seuls les services de notification des navigateurs sont acceptés (pas d'envoi vers une adresse quelconque).
  perform public.register_push_subscription('https://updates.push.services.mozilla.com/wpush/v2/abc', 'p256dh-p256dh-p256dh-p256dh', 'auth-secret');
  perform public.register_push_subscription('https://web.push.apple.com/QAbc', 'p256dh-p256dh-p256dh-p256dh', 'auth-secret');
  perform public.register_push_subscription('https://db5p.notify.windows.com/?token=abc', 'p256dh-p256dh-p256dh-p256dh', 'auth-secret');
  delete from public.push_subscriptions where endpoint <> 'https://fcm.googleapis.com/fcm/send/aaa';
  begin perform public.register_push_subscription('https://serveur-interne.example/hook', 'p256dh-p256dh-p256dh-p256dh', 'auth-secret'); raise exception 'adresse quelconque acceptée'; exception when sqlstate '22023' then null; end;
  begin perform public.register_push_subscription('https://fcm.googleapis.com.pirate.net/x', 'p256dh-p256dh-p256dh-p256dh', 'auth-secret'); raise exception 'faux domaine accepté'; exception when sqlstate '22023' then null; end;
  begin perform public.register_push_subscription('https://fcm.googleapis.com@pirate.net/x', 'p256dh-p256dh-p256dh-p256dh', 'auth-secret'); raise exception 'adresse avec identifiant accepté'; exception when sqlstate '22023' then null; end;
  begin perform public.register_push_subscription('https://localhost/x', 'p256dh-p256dh-p256dh-p256dh', 'auth-secret'); raise exception 'localhost accepté'; exception when sqlstate '22023' then null; end;
  assert (select count(*) from public.push_subscriptions) = 1, 'seules les adresses de navigateurs sont enregistrées';
end;
$$;

-- Réglages : une ligne par type, modifiable ; type inconnu refusé.
insert into public.notification_prefs (type, enabled) values ('reply', false);
insert into public.notification_prefs (type, enabled) values ('review', true)
  on conflict (owner_id, type) do update set enabled = excluded.enabled;
insert into public.notification_prefs (type, enabled) values ('reply', true)
  on conflict (owner_id, type) do update set enabled = excluded.enabled;
do $$
begin
  assert (select count(*) from public.notification_prefs) = 2, 'une ligne par type';
  assert (select enabled from public.notification_prefs where type = 'reply'), 'réglage remplacé';
  begin insert into public.notification_prefs (type, enabled) values ('spam', true); raise exception 'type inconnu accepté'; exception when check_violation then null; end;
  begin delete from public.notification_prefs; raise exception 'suppression possible'; exception when insufficient_privilege then null; end;
end;
$$;

-- Antoine (b1) a un appareil ; l'autre utilisateur (b2) ne voit rien, ne modifie rien et ne peut rien écrire chez b1.
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000b2';
do $$
declare v_n int;
begin
  assert (select count(*) from public.push_subscriptions) = 0, 'abonnements invisibles pour un autre';
  assert (select count(*) from public.notification_prefs) = 0, 'réglages invisibles pour un autre';
  delete from public.push_subscriptions; get diagnostics v_n = row_count; assert v_n = 0, 'abonnements de b1 non supprimables par b2';
  update public.notification_prefs set enabled = false; get diagnostics v_n = row_count; assert v_n = 0, 'réglages de b1 non modifiables par b2';
  begin
    insert into public.notification_prefs (owner_id, type, enabled) values ('00000000-0000-0000-0000-0000000000b1', 'down', false);
    raise exception 'écrire au nom de b1 aurait dû être refusé';
  exception when insufficient_privilege then null;
  end;
  -- Même navigateur, autre compte : l'appareil change de propriétaire (jamais partagé).
  perform public.register_push_subscription('https://fcm.googleapis.com/fcm/send/aaa', 'p256dh-p256dh-p256dh-p256dh', 'auth-secret');
  assert (select count(*) from public.push_subscriptions) = 1, 'b2 reprend l''appareil';
end;
$$;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000b1';
do $$
begin
  assert (select count(*) from public.push_subscriptions) = 0, 'b1 ne le voit plus';
  perform public.register_push_subscription('https://fcm.googleapis.com/fcm/send/aaa', 'p256dh-p256dh-p256dh-p256dh', 'auth-secret');
  assert (select count(*) from public.push_subscriptions) = 1, 'b1 reprend l''appareil';
end;
$$;
reset role;

-- Tant que la fonction ne s'est pas présentée (pas d'adresse), rien ne part, même avec un abonnement.
set local role authenticated;
update public.chat_messages set status = 'done', content = 'Voici' where id = '00000000-0000-0000-0000-0000000000d2';
reset role;
do $$
begin
  assert (select count(*) from net.calls) = 0, 'aucune requête sans adresse de fonction';
end;
$$;

-- La fonction s'est présentée.
update public.push_config set functions_url = 'https://demo.supabase.co/functions/v1/push';

-- Réponses d'IA : un appel quand l'état passe à « terminée », jamais pour les autres changements.
set local role authenticated;
update public.chat_messages set status = 'running' where id = '00000000-0000-0000-0000-0000000000d3';
update public.chat_messages set content = 'Salut', status = 'done' where id = '00000000-0000-0000-0000-0000000000d3';
reset role;
do $$
declare v_call net.calls; v_cfg public.push_config;
begin
  select * into v_cfg from public.push_config;
  assert (select count(*) from net.calls) = 1, 'une requête pour la réponse terminée';
  select * into v_call from net.calls;
  assert v_call.url = v_cfg.functions_url, 'adresse de la fonction';
  assert v_call.body = jsonb_build_object('type', 'reply', 'id', '00000000-0000-0000-0000-0000000000d3'), 'événement : réponse';
  assert v_call.headers ->> 'x-push-secret' = v_cfg.trigger_secret, 'secret partagé dans l''en-tête';
  assert v_call.headers ->> 'Content-Type' = 'application/json', 'JSON';
end;
$$;
delete from net.calls;

set local role authenticated;
-- Déjà terminée : encore « done », contenu corrigé, simple relecture : rien.
update public.chat_messages set status = 'done' where id = '00000000-0000-0000-0000-0000000000d3';
update public.chat_messages set content = 'Salut !' where id = '00000000-0000-0000-0000-0000000000d3';
-- Arrêtée ou en erreur : pas de notification de réponse.
update public.chat_messages set status = 'cancelled' where id = '00000000-0000-0000-0000-0000000000d4';
-- Message d'Antoine : jamais.
update public.chat_messages set status = 'done', content = 'Bonjour !' where id = '00000000-0000-0000-0000-0000000000d1';
reset role;
do $$
begin
  assert (select count(*) from net.calls) = 0, 'aucune requête pour ces changements';
end;
$$;

-- Une réponse pour un utilisateur sans appareil abonné : rien (b2 n'a plus d'appareil).
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000b2';
insert into public.chats (id, title) values ('00000000-0000-0000-0000-0000000000c2', 'Autre');
insert into public.chat_messages (id, chat_id, role, status) values ('00000000-0000-0000-0000-0000000000d5', '00000000-0000-0000-0000-0000000000c2', 'assistant', 'running');
update public.chat_messages set status = 'done' where id = '00000000-0000-0000-0000-0000000000d5';
reset role;
do $$
begin
  assert (select count(*) from net.calls) = 0, 'pas d''appareil abonné : pas de requête';
end;
$$;

-- Parties : seulement le passage à « À relire ».
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000b1';
update public.tasks set status = 'in_progress' where id = '00000000-0000-0000-0000-0000000000a2';
update public.tasks set title = 'Accueil' where id = '00000000-0000-0000-0000-0000000000a2';
reset role;
do $$ begin assert (select count(*) from net.calls) = 0, 'pas de requête avant « À relire »'; end; $$;
set local role authenticated;
update public.tasks set status = 'review' where id = '00000000-0000-0000-0000-0000000000a2';
update public.tasks set status = 'review' where id = '00000000-0000-0000-0000-0000000000a2';
reset role;
do $$
begin
  assert (select count(*) from net.calls) = 1, 'une requête pour la partie à relire (pas de doublon)';
  assert (select body from net.calls) = jsonb_build_object('type', 'review', 'id', '00000000-0000-0000-0000-0000000000a2'), 'événement : relecture';
end;
$$;
delete from net.calls;
set local role authenticated;
update public.tasks set status = 'done' where id = '00000000-0000-0000-0000-0000000000a2';
reset role;
do $$ begin assert (select count(*) from net.calls) = 0, 'pas de requête quand la partie est finie'; end; $$;
set local role authenticated;
update public.tasks set status = 'review' where id = '00000000-0000-0000-0000-0000000000a2';
reset role;
do $$ begin assert (select count(*) from net.calls) = 1, 'nouvelle relecture : nouvelle requête'; end; $$;
delete from net.calls;

-- Limites : une mesure « pleine » demande une vérification tout de suite ; les mesures sous la limite, rien.
set local role authenticated;
insert into public.quota_readings (engine_id, profile_id, tool, "window", label, status, used_pct)
  values ('00000000-0000-0000-0000-0000000000f1', 'claude-1', 'claude', 'five_hour', '5 heures', 'allowed', 20);
update public.quota_readings set status = 'allowed_warning', used_pct = 85 where profile_id = 'claude-1';
reset role;
do $$ begin assert (select count(*) from net.calls) = 0, 'pas de requête sous la limite'; end; $$;
set local role authenticated;
update public.quota_readings set status = 'rejected', used_pct = 100 where profile_id = 'claude-1';
reset role;
do $$
begin
  assert (select count(*) from net.calls) = 1, 'une requête quand la limite est atteinte';
  assert (select body from net.calls) = jsonb_build_object('type', 'tick', 'owner_id', '00000000-0000-0000-0000-0000000000b1'), 'événement : vérification pour le propriétaire';
end;
$$;
delete from net.calls;
set local role authenticated;
-- Le moteur réécrit la même mesure : aucune requête de plus.
update public.quota_readings set status = 'rejected', used_pct = 100, measured_at = now() + interval '1 minute' where profile_id = 'claude-1';
reset role;
do $$ begin assert (select count(*) from net.calls) = 0, 'mesure identique : pas de requête'; end; $$;
-- Limite pleine dès la première mesure d'un compte.
set local role authenticated;
insert into public.quota_readings (engine_id, profile_id, tool, "window", label, status)
  values ('00000000-0000-0000-0000-0000000000f1', 'claude-2', 'claude', 'five_hour', '5 heures', 'rejected');
reset role;
do $$ begin assert (select count(*) from net.calls) = 1, 'première mesure pleine : une requête'; end; $$;
delete from net.calls;

-- Vérification de chaque minute : seulement s'il y a un appareil abonné.
select public.push_tick();
do $$
begin
  assert (select count(*) from net.calls) = 1 and (select body from net.calls) = '{"type": "tick"}'::jsonb, 'vérification chaque minute';
end;
$$;
delete from net.calls;
set local role authenticated;
delete from public.push_subscriptions;
reset role;
select public.push_tick();
do $$ begin assert (select count(*) from net.calls) = 0, 'plus d''appareil : plus de vérification'; end; $$;
-- Réponse terminée sans appareil : rien non plus.
set local role authenticated;
insert into public.chat_messages (id, chat_id, role, status) values ('00000000-0000-0000-0000-0000000000d6', '00000000-0000-0000-0000-0000000000c1', 'assistant', 'running');
update public.chat_messages set status = 'done' where id = '00000000-0000-0000-0000-0000000000d6';
reset role;
do $$ begin assert (select count(*) from net.calls) = 0, 'plus d''appareil : plus de notification'; end; $$;

-- Mémoire d'état : un seul gagnant par changement (fonction réservée aux fonctions serveur).
set local role service_role;
do $$
declare
  o constant uuid := '00000000-0000-0000-0000-0000000000b1';
begin
  assert public.claim_notification_state(o, 'limit:claude-1:five_hour', null, 'full'), 'première prise';
  assert not public.claim_notification_state(o, 'limit:claude-1:five_hour', null, 'full'), 'pas de seconde prise';
  assert not public.claim_notification_state(o, 'limit:claude-1:five_hour', 'up', 'down'), 'état attendu différent : refusé';
  assert public.claim_notification_state(o, 'limit:claude-1:five_hour', 'full', 'suspect'), 'changement d''état';
  assert not public.claim_notification_state(o, 'limit:claude-1:five_hour', 'full', null), 'ancien état : refusé';
  assert public.claim_notification_state(o, 'limit:claude-1:five_hour', 'suspect', null), 'oubli';
  assert (select count(*) from public.notification_state) = 0, 'état effacé';
  assert not public.claim_notification_state(o, 'limit:claude-1:five_hour', null, null), 'rien à faire';
  -- La fonction push lit les abonnements, les réglages, et retire un abonnement expiré.
  assert (select count(*) from public.notification_prefs) = 2, 'service_role lit les réglages';
  assert (select count(*) from public.push_subscriptions) = 0, 'service_role lit les abonnements';
  update public.push_config set vapid_keys = '{"publicKey": {}, "privateKey": {}}', functions_url = functions_url;
  assert (select vapid_keys is not null from public.push_config), 'service_role écrit les clés VAPID';
end;
$$;
reset role;

-- Un souci du service de requêtes (pg_net) n'empêche jamais d'enregistrer une réponse ou une tâche.
insert into public.push_subscriptions (owner_id, endpoint, p256dh, auth_secret)
  values ('00000000-0000-0000-0000-0000000000b1', 'https://fcm.googleapis.com/fcm/send/ccc', 'p256dh-p256dh-p256dh-p256dh', 'auth-secret');
create or replace function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb,
  headers jsonb default '{}'::jsonb, timeout_milliseconds int default 2000)
  returns bigint language plpgsql as $$ begin raise exception 'pg_net en panne'; end $$;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000b1';
insert into public.chat_messages (id, chat_id, role, status) values ('00000000-0000-0000-0000-0000000000d7', '00000000-0000-0000-0000-0000000000c1', 'assistant', 'running');
update public.chat_messages set status = 'done', content = 'Réponse enregistrée malgré la panne' where id = '00000000-0000-0000-0000-0000000000d7';
update public.tasks set status = 'todo' where id = '00000000-0000-0000-0000-0000000000a2';
update public.tasks set status = 'review' where id = '00000000-0000-0000-0000-0000000000a2';
reset role;
do $$
begin
  assert (select content from public.chat_messages where id = '00000000-0000-0000-0000-0000000000d7') = 'Réponse enregistrée malgré la panne', 'réponse enregistrée';
  assert (select status from public.tasks where id = '00000000-0000-0000-0000-0000000000a2') = 'review', 'tâche enregistrée';
end;
$$;

-- Tout part avec le compte.
delete from auth.users where id = '00000000-0000-0000-0000-0000000000b1';
do $$
begin
  assert (select count(*) from public.push_subscriptions) = 0 and (select count(*) from public.notification_prefs) = 0, 'abonnements et réglages supprimés avec le compte';
end;
$$;
rollback;
