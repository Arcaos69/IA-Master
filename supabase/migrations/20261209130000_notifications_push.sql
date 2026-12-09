-- Notifications web push (PWA), gratuites : pas de Firebase ni de service payant.
--
-- Principe :
--   1. L'app (Réglages) abonne l'appareil d'Antoine : le navigateur donne une adresse de notification
--      (push_subscriptions) ; les interrupteurs sont dans notification_prefs.
--   2. Des déclencheurs Postgres préviennent la fonction Edge « push » via pg_net :
--        - une réponse d'IA passe à « terminée »      → type « reply »
--        - une partie passe à « À relire »            → type « review »
--        - une limite d'abonnement vient d'être pleine → vérification immédiate (« limit »)
--      et pg_cron la réveille chaque minute pour les pannes (« down », « de retour ») et les remises
--      à zéro (« reset »). La fonction décide, chiffre et envoie (Web Push, VAPID).
--   3. Aucun secret à fournir : la fonction génère elle-même la paire de clés VAPID à son premier appel,
--      et le secret partagé entre Postgres et la fonction est généré ici, dans push_config (réservé
--      au service_role). La fonction y inscrit aussi sa propre adresse : tant qu'aucun appareil n'est
--      abonné, rien ne part.
--
-- Depuis le 30/05/2026, rien n'est accordé automatiquement aux nouvelles tables : droits explicites.

create extension if not exists pgcrypto with schema extensions;

-- pg_net (requêtes HTTP depuis Postgres) et pg_cron (tâches planifiées) existent sur Supabase, y compris
-- en offre gratuite. Hors Supabase (PostgreSQL de test), leur absence n'empêche pas la migration.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net with schema extensions;
  end if;
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Réglages automatiques du push (une seule ligne, jamais lisible par l'app)
-- ---------------------------------------------------------------------------

create table public.push_config (
  id boolean primary key default true check (id),
  -- Adresse de la fonction « push », inscrite par la fonction elle-même à son premier appel.
  functions_url text,
  -- Paire de clés VAPID (JWK), générée par la fonction au premier appel. Jamais dans le dépôt.
  vapid_keys jsonb,
  -- Secret partagé : Postgres l'envoie dans l'en-tête x-push-secret, la fonction le compare.
  trigger_secret text not null default encode(extensions.gen_random_bytes(32), 'hex'),
  updated_at timestamptz not null default now()
);

alter table public.push_config enable row level security;
-- Aucune politique : ni anon ni authenticated n'ont accès. Seul le service_role (fonctions serveur) lit et écrit.
grant select, insert, update on public.push_config to service_role;

insert into public.push_config (id) values (true);

-- ---------------------------------------------------------------------------
-- Appareils abonnés
-- ---------------------------------------------------------------------------

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- Adresse de notification du navigateur : unique, un appareil n'appartient qu'à un compte.
  endpoint text not null unique check (endpoint like 'https://%' and char_length(endpoint) <= 2000),
  p256dh text not null check (char_length(p256dh) between 20 and 200),
  auth_secret text not null check (char_length(auth_secret) between 8 and 100),
  user_agent text check (user_agent is null or char_length(user_agent) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index push_subscriptions_owner_idx on public.push_subscriptions (owner_id);

create trigger push_subscriptions_updated_at before update on public.push_subscriptions
  for each row execute function public.set_updated_at();

alter table public.push_subscriptions enable row level security;

create policy "propriétaire : lecture" on public.push_subscriptions
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "propriétaire : suppression" on public.push_subscriptions
  for delete to authenticated using (owner_id = (select auth.uid()));

-- L'app lit ses appareils et peut en retirer un ; l'ajout passe par register_push_subscription().
grant select, delete on public.push_subscriptions to authenticated;
-- La fonction push retire les abonnements expirés (404 ou 410 du service de notification).
grant select, delete on public.push_subscriptions to service_role;

/**
 * Abonne l'appareil courant. Le même navigateur qui se reconnecte avec un autre compte reprend
 * l'abonnement : l'appareil ne reçoit jamais les notifications d'un autre compte.
 */
create function public.register_push_subscription(
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_user_agent text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'Connexion requise.' using errcode = '42501';
  end if;
  if p_endpoint is null or p_endpoint not like 'https://%' or char_length(p_endpoint) > 2000
     or coalesce(char_length(p_p256dh), 0) not between 20 and 200
     or coalesce(char_length(p_auth), 0) not between 8 and 100 then
    raise exception 'Abonnement invalide.' using errcode = '22023';
  end if;
  -- La fonction push envoie vers cette adresse : seuls les services de notification des navigateurs sont acceptés
  -- (Chrome et Android : Google ; Firefox : Mozilla ; Safari : Apple ; Edge : Microsoft), jamais une adresse quelconque.
  if lower(p_endpoint) !~ '^https://([a-z0-9-]+\.)*(googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)(:443)?/' then
    raise exception 'Ce navigateur utilise un service de notification non pris en charge.' using errcode = '22023';
  end if;

  insert into public.push_subscriptions (owner_id, endpoint, p256dh, auth_secret, user_agent)
    values (v_uid, p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
    on conflict (endpoint) do update
      set owner_id = excluded.owner_id,
          p256dh = excluded.p256dh,
          auth_secret = excluded.auth_secret,
          user_agent = excluded.user_agent
    returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.register_push_subscription(text, text, text, text) from public, anon;
grant execute on function public.register_push_subscription(text, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Interrupteurs (une ligne par type ; pas de ligne = activé)
-- ---------------------------------------------------------------------------

create table public.notification_prefs (
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- reply : réponse d'IA ; review : partie à relire ; down : panne et retour ;
  -- limit : limite atteinte ; reset : limite remise à zéro.
  type text not null check (type in ('reply', 'review', 'down', 'limit', 'reset')),
  enabled boolean not null default true,
  updated_at timestamptz not null default now(),
  primary key (owner_id, type)
);

create trigger notification_prefs_updated_at before update on public.notification_prefs
  for each row execute function public.set_updated_at();

alter table public.notification_prefs enable row level security;

create policy "propriétaire uniquement" on public.notification_prefs
  for all to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

grant select, insert, update on public.notification_prefs to authenticated;
grant select on public.notification_prefs to service_role;

-- ---------------------------------------------------------------------------
-- Mémoire des alertes déjà envoyées : une seule notification par panne ou par limite
-- ---------------------------------------------------------------------------

create table public.notification_state (
  owner_id uuid not null references auth.users (id) on delete cascade,
  -- « engine:<id> », « profile:<id moteur>:<id compte> », « limit:<id compte>:<fenêtre> ».
  key text not null check (char_length(key) between 1 and 300),
  state text not null check (char_length(state) between 1 and 40),
  updated_at timestamptz not null default now(),
  primary key (owner_id, key)
);

alter table public.notification_state enable row level security;
-- Aucune politique : table réservée aux fonctions serveur.
grant select, insert, update, delete on public.notification_state to service_role;

/**
 * Prend la main sur un changement d'état, une seule fois même si deux vérifications se chevauchent :
 * renvoie vrai pour la seule appelante qui a vu l'état « p_from » (null : rien de mémorisé) et l'a
 * remplacé par « p_to » (null : on oublie). Celle-là, et elle seule, envoie la notification.
 */
create function public.claim_notification_state(p_owner uuid, p_key text, p_from text, p_to text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  if p_from is null then
    if p_to is null then
      return false;
    end if;
    insert into public.notification_state (owner_id, key, state) values (p_owner, p_key, p_to)
      on conflict (owner_id, key) do nothing;
  elsif p_to is null then
    delete from public.notification_state where owner_id = p_owner and key = p_key and state = p_from;
  else
    update public.notification_state set state = p_to, updated_at = now()
      where owner_id = p_owner and key = p_key and state = p_from;
  end if;
  get diagnostics v_n = row_count;
  return v_n = 1;
end;
$$;

revoke all on function public.claim_notification_state(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.claim_notification_state(uuid, text, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- Appel de la fonction Edge « push »
-- ---------------------------------------------------------------------------

-- Envoie un événement à la fonction (requête HTTP asynchrone, partie au moment du commit).
-- Un souci de notification ne doit jamais empêcher d'enregistrer une réponse ou une tâche : on avertit seulement.
create function public.push_notify(p_event jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_config public.push_config;
begin
  select * into v_config from public.push_config where id;
  if v_config.functions_url is null then
    return; -- la fonction ne s'est encore jamais présentée : personne n'est abonné
  end if;
  perform net.http_post(
    url := v_config.functions_url,
    body := p_event,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', v_config.trigger_secret),
    timeout_milliseconds := 10000
  );
exception when others then
  raise warning 'push_notify : %', sqlerrm;
end;
$$;

revoke all on function public.push_notify(jsonb) from public, anon, authenticated;

-- Réponse d'IA terminée.
create function public.push_on_reply()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.push_subscriptions s where s.owner_id = new.owner_id) then
    perform public.push_notify(jsonb_build_object('type', 'reply', 'id', new.id));
  end if;
  return null;
end;
$$;

revoke all on function public.push_on_reply() from public, anon, authenticated;

create trigger chat_messages_push_reply after update of status on public.chat_messages
  for each row
  when (new.role = 'assistant' and new.status = 'done' and old.status is distinct from 'done')
  execute function public.push_on_reply();

-- Partie passée à « À relire ».
create function public.push_on_review()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.push_subscriptions s where s.owner_id = new.owner_id) then
    perform public.push_notify(jsonb_build_object('type', 'review', 'id', new.id));
  end if;
  return null;
end;
$$;

revoke all on function public.push_on_review() from public, anon, authenticated;

create trigger tasks_push_review after update of status on public.tasks
  for each row
  when (new.status = 'review' and old.status is distinct from 'review')
  execute function public.push_on_review();

-- Limite pleine : vérification tout de suite plutôt que dans la minute. La fonction ne notifie qu'une fois
-- (mémoire d'état), même si le moteur réécrit la mesure plusieurs fois de suite.
create function public.push_on_quota()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.status is not distinct from new.status and old.used_pct is not distinct from new.used_pct then
    return null;
  end if;
  if exists (select 1 from public.push_subscriptions s where s.owner_id = new.owner_id) then
    perform public.push_notify(jsonb_build_object('type', 'tick', 'owner_id', new.owner_id));
  end if;
  return null;
end;
$$;

revoke all on function public.push_on_quota() from public, anon, authenticated;

create trigger quota_readings_push_full after insert or update on public.quota_readings
  for each row
  when (new.status = 'rejected' or new.used_pct >= 100)
  execute function public.push_on_quota();

-- Vérification de chaque minute (pannes, retours, remises à zéro) : seulement si un appareil est abonné.
create function public.push_tick()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.push_subscriptions) then
    perform public.push_notify(jsonb_build_object('type', 'tick'));
  end if;
end;
$$;

revoke all on function public.push_tick() from public, anon, authenticated;

do $$
begin
  if to_regprocedure('cron.schedule(text,text,text)') is not null then
    perform cron.schedule('push-tick', '* * * * *', 'select public.push_tick()');
    -- Le journal de pg_cron grossit à chaque passage et ne se vide pas tout seul : on garde 7 jours.
    perform cron.schedule(
      'job-run-details-cleanup',
      '17 3 * * *',
      $job$ delete from cron.job_run_details where end_time < now() - interval '7 days' $job$
    );
  end if;
end;
$$;
