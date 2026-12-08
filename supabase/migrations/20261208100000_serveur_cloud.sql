-- Moteur dans le cloud : appairage d'un serveur sans mot de passe, commandes à distance
-- (connexion des comptes Claude et Google depuis l'app), fichiers du moteur téléchargeables.

-- ---------------------------------------------------------------------------
-- Appairage : l'app crée un code à usage unique, le serveur l'échange contre une session
-- (fonction engine-pair). Seule l'empreinte du code est gardée.
-- ---------------------------------------------------------------------------

create table public.engine_pairings (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  code_hash text not null unique,
  expires_at timestamptz not null default now() + interval '7 days',
  used_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.engine_pairings enable row level security;
create policy "propriétaire uniquement" on public.engine_pairings
  for select to authenticated using (owner_id = (select auth.uid()));
grant select on public.engine_pairings to authenticated;
grant select, update on public.engine_pairings to service_role;

create extension if not exists pgcrypto with schema extensions;

/** Crée un code d'appairage (affiché une seule fois dans l'app) ; les anciens codes inutilisés sont effacés. */
create function public.create_engine_pairing()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_code text;
begin
  if v_uid is null then
    raise exception 'Connexion requise.' using errcode = '42501';
  end if;
  delete from public.engine_pairings where owner_id = v_uid and used_at is null;
  v_code := encode(extensions.gen_random_bytes(24), 'hex');
  insert into public.engine_pairings (owner_id, code_hash)
    values (v_uid, encode(extensions.digest(v_code, 'sha256'), 'hex'));
  return v_code;
end;
$$;

revoke all on function public.create_engine_pairing() from public, anon;
grant execute on function public.create_engine_pairing() to authenticated;

/** Réservé à la fonction engine-pair : consomme un code valide et renvoie son propriétaire. */
create function public.consume_engine_pairing(p_code text)
returns uuid
language sql
security definer
set search_path = ''
as $$
  update public.engine_pairings
    set used_at = now()
    where code_hash = encode(extensions.digest(p_code, 'sha256'), 'hex')
      and used_at is null
      and expires_at > now()
    returning owner_id;
$$;

revoke all on function public.consume_engine_pairing(text) from public, anon, authenticated;
grant execute on function public.consume_engine_pairing(text) to service_role;

-- ---------------------------------------------------------------------------
-- Commandes à distance pour un moteur (connexion d'un compte, mise à jour…).
-- ---------------------------------------------------------------------------

create table public.engine_commands (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  engine_id uuid not null,
  kind text not null check (kind in ('login', 'logout', 'update', 'refresh')),
  profile_id text,
  -- pending → running → (waiting_code → code_sent →) done | error
  status text not null default 'pending'
    check (status in ('pending', 'running', 'waiting_code', 'code_sent', 'done', 'error', 'cancelled')),
  -- Lien de connexion officiel (Anthropic ou Google) à ouvrir par Antoine.
  url text,
  -- Code affiché par la page officielle, recopié par Antoine ; effacé dès sa transmission à l'outil.
  code text check (code is null or char_length(code) <= 4000),
  message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (engine_id, owner_id) references public.engines (id, owner_id) on delete cascade
);

create index engine_commands_engine_idx on public.engine_commands (engine_id, created_at);

create trigger engine_commands_updated_at before update on public.engine_commands
  for each row execute function public.set_updated_at();

alter table public.engine_commands enable row level security;
create policy "propriétaire uniquement" on public.engine_commands
  for all to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
grant select, insert, update, delete on public.engine_commands to authenticated;
grant select, insert, update, delete on public.engine_commands to service_role;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.engine_commands;
  end if;
end;
$$;

-- Type de moteur : sur un PC ou sur un serveur dans le cloud.
alter table public.engines add column kind text not null default 'pc' check (kind in ('pc', 'server'));

-- ---------------------------------------------------------------------------
-- Fichiers du moteur (programme compilé) : téléchargeables par le serveur à son installation.
-- Ils ne contiennent que l'adresse publique du projet et sa clé publique.
-- ---------------------------------------------------------------------------

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage')
     and exists (select 1 from pg_tables where schemaname = 'storage' and tablename = 'buckets') then
    insert into storage.buckets (id, name, public) values ('moteur', 'moteur', true)
      on conflict (id) do update set public = true;
  end if;
end;
$$;
