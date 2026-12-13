-- Notifications natives Android (Firebase Cloud Messaging, en direct, sans compte Expo).
--
-- L'application Android donne à la base le jeton FCM de l'appareil (fcm_tokens). La fonction Edge « push »
-- envoie ensuite à ces jetons, en plus du web push. Les interrupteurs (notification_prefs) restent communs.
-- Les déclencheurs ne prévenaient la fonction que s'il existait un abonnement web : ils regardent maintenant
-- aussi les jetons (push_has_target).
--
-- Depuis le 30/05/2026, rien n'est accordé automatiquement aux nouvelles tables : droits explicites.

create table public.fcm_tokens (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- Jeton FCM de l'appareil : unique, un appareil n'appartient qu'à un compte.
  token text not null unique check (char_length(token) between 20 and 4096),
  device text check (device is null or char_length(device) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index fcm_tokens_owner_idx on public.fcm_tokens (owner_id);

create trigger fcm_tokens_updated_at before update on public.fcm_tokens
  for each row execute function public.set_updated_at();

alter table public.fcm_tokens enable row level security;

create policy "propriétaire : lecture" on public.fcm_tokens
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "propriétaire : suppression" on public.fcm_tokens
  for delete to authenticated using (owner_id = (select auth.uid()));

-- L'app lit ses appareils et peut en retirer un ; l'ajout passe par register_fcm_token().
grant select, delete on public.fcm_tokens to authenticated;
-- La fonction push retire les jetons que FCM déclare invalides.
grant select, delete on public.fcm_tokens to service_role;

/**
 * Enregistre l'appareil Android courant. Le même téléphone qui se reconnecte avec un autre compte reprend
 * le jeton : l'appareil ne reçoit jamais les notifications d'un autre compte.
 */
create function public.register_fcm_token(p_token text, p_device text default null)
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
  if p_token is null or char_length(p_token) not between 20 and 4096 then
    raise exception 'Jeton invalide.' using errcode = '22023';
  end if;

  insert into public.fcm_tokens (owner_id, token, device)
    values (v_uid, p_token, left(p_device, 300))
    on conflict (token) do update
      set owner_id = excluded.owner_id,
          device = excluded.device
    returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.register_fcm_token(text, text) from public, anon;
grant execute on function public.register_fcm_token(text, text) to authenticated;

-- Au moins un appareil (web ou Android) à prévenir pour ce compte ?
create function public.push_has_target(p_owner uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.push_subscriptions s where s.owner_id = p_owner)
      or exists (select 1 from public.fcm_tokens t where t.owner_id = p_owner);
$$;

revoke all on function public.push_has_target(uuid) from public, anon, authenticated;

create or replace function public.push_on_reply()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.push_has_target(new.owner_id) then
    perform public.push_notify(jsonb_build_object('type', 'reply', 'id', new.id));
  end if;
  return null;
end;
$$;

create or replace function public.push_on_review()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.push_has_target(new.owner_id) then
    perform public.push_notify(jsonb_build_object('type', 'review', 'id', new.id));
  end if;
  return null;
end;
$$;

create or replace function public.push_on_report()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.push_has_target(new.owner_id) then
    perform public.push_notify(jsonb_build_object('type', 'report', 'id', new.id));
  end if;
  return null;
end;
$$;

create or replace function public.push_on_merged()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.push_has_target(new.owner_id) then
    perform public.push_notify(jsonb_build_object('type', 'merged', 'id', new.id));
  end if;
  return null;
end;
$$;

create or replace function public.push_on_question()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.push_has_target(new.owner_id) then
    perform public.push_notify(jsonb_build_object('type', 'question', 'id', new.id));
  end if;
  return null;
end;
$$;

create or replace function public.push_on_quota()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.status is not distinct from new.status and old.used_pct is not distinct from new.used_pct then
    return null;
  end if;
  if public.push_has_target(new.owner_id) then
    perform public.push_notify(jsonb_build_object('type', 'tick', 'owner_id', new.owner_id));
  end if;
  return null;
end;
$$;

create or replace function public.push_tick()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.push_subscriptions) or exists (select 1 from public.fcm_tokens) then
    perform public.push_notify(jsonb_build_object('type', 'tick'));
  end if;
end;
$$;
