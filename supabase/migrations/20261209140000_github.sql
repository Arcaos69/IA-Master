-- Connexion à GitHub, gratuite et sans aucun secret à fournir (Device Flow d'une OAuth App publique).
--
-- Principe :
--   1. Antoine appuie sur « Connecter GitHub » : la fonction Edge « github » demande un code à GitHub
--      (github_device_flows garde le device_code côté serveur, l'app ne voit que le code à taper).
--   2. Antoine tape ce code sur github.com/login/device ; la fonction interroge GitHub jusqu'à l'accord.
--   3. Le jeton d'accès part dans Vault (chiffré), lié à son propriétaire. Il ne revient JAMAIS à l'app ni au moteur :
--      seule la fonction « github » (service_role) le lit, pour appeler l'API GitHub à la place d'Antoine.
--
-- Depuis le 30/05/2026, rien n'est accordé automatiquement aux nouvelles tables : droits explicites.

-- ---------------------------------------------------------------------------
-- Connexion GitHub : une ligne par utilisateur
-- ---------------------------------------------------------------------------

create table public.github_connections (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  -- Références vers vault.secrets : le jeton d'accès, et le jeton de rafraîchissement quand GitHub en donne un
  -- (seulement si l'OAuth App a les jetons expirants). Jamais lisibles par l'app.
  secret_id uuid not null,
  refresh_secret_id uuid,
  login text not null check (login ~ '^[A-Za-z0-9-]{1,39}$'),
  avatar_url text not null default '' check (avatar_url = '' or avatar_url ~ '^https://[A-Za-z0-9.-]+\.githubusercontent\.com/'),
  -- Droits accordés par Antoine (« repo », « read:user »).
  scopes text[] not null default '{}',
  -- Date d'expiration du jeton, ou null (les jetons d'une OAuth App n'expirent pas par défaut).
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger github_connections_updated_at before update on public.github_connections
  for each row execute function public.set_updated_at();

alter table public.github_connections enable row level security;

create policy "propriétaire : lecture" on public.github_connections
  for select to authenticated using (owner_id = (select auth.uid()));

-- L'app lit login, avatar et droits, colonne par colonne : jamais secret_id ni refresh_secret_id.
-- (Elle doit donc nommer ses colonnes : « select * » serait refusé.) Aucune écriture depuis l'API :
-- la connexion ne se crée que par save_github_connection(), qui range le jeton dans Vault.
revoke all on public.github_connections from anon, authenticated, service_role;
grant select (owner_id, login, avatar_url, scopes, expires_at, created_at, updated_at)
  on public.github_connections to authenticated;
grant select on public.github_connections to service_role;

-- ---------------------------------------------------------------------------
-- Demande de connexion en cours (device_code gardé côté serveur)
-- ---------------------------------------------------------------------------

-- Le device_code ne sert qu'avec le code qu'Antoine tape lui-même sur github.com, pendant 15 minutes :
-- il reste dans cette table, inaccessible à l'API (ni anon ni authenticated), et n'est jamais renvoyé à l'app.
create table public.github_device_flows (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  device_code text not null check (char_length(device_code) between 8 and 200),
  -- Délai minimal entre deux questions à GitHub (augmenté quand GitHub dit « slow_down »).
  interval_s integer not null default 5 check (interval_s between 1 and 3600),
  next_poll_at timestamptz not null default now(),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

alter table public.github_device_flows enable row level security;
-- Aucune politique : table réservée à la fonction « github ».
revoke all on public.github_device_flows from anon, authenticated, service_role;
grant select, insert, update, delete on public.github_device_flows to service_role;

-- ---------------------------------------------------------------------------
-- Jeton dans Vault : fonctions réservées au service_role
-- ---------------------------------------------------------------------------

/** Enregistre (ou remplace, à la reconnexion) la connexion GitHub d'un utilisateur ; le jeton part dans Vault. */
create function public.save_github_connection(
  p_owner uuid,
  p_token text,
  p_refresh text,
  p_login text,
  p_avatar text,
  p_scopes text[],
  p_expires_at timestamptz
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old public.github_connections%rowtype;
  v_secret uuid;
  v_refresh uuid;
begin
  if p_owner is null or p_token is null or char_length(p_token) < 10 then
    raise exception 'jeton GitHub invalide' using errcode = '22023';
  end if;

  select * into v_old from public.github_connections where owner_id = p_owner for update;

  if found then
    perform vault.update_secret(v_old.secret_id, p_token);
    v_secret := v_old.secret_id;
    if p_refresh is null then
      if v_old.refresh_secret_id is not null then
        delete from vault.secrets where id = v_old.refresh_secret_id;
      end if;
      v_refresh := null;
    elsif v_old.refresh_secret_id is null then
      v_refresh := vault.create_secret(p_refresh, 'github_refresh_' || p_owner::text);
    else
      perform vault.update_secret(v_old.refresh_secret_id, p_refresh);
      v_refresh := v_old.refresh_secret_id;
    end if;
    update public.github_connections
      set secret_id = v_secret,
          refresh_secret_id = v_refresh,
          login = p_login,
          avatar_url = coalesce(p_avatar, ''),
          scopes = coalesce(p_scopes, '{}'),
          expires_at = p_expires_at
      where owner_id = p_owner;
  else
    v_secret := vault.create_secret(p_token, 'github_token_' || p_owner::text);
    if p_refresh is not null then
      v_refresh := vault.create_secret(p_refresh, 'github_refresh_' || p_owner::text);
    end if;
    insert into public.github_connections (owner_id, secret_id, refresh_secret_id, login, avatar_url, scopes, expires_at)
      values (p_owner, v_secret, v_refresh, p_login, coalesce(p_avatar, ''), coalesce(p_scopes, '{}'), p_expires_at);
  end if;
end;
$$;

revoke all on function public.save_github_connection(uuid, text, text, text, text, text[], timestamptz)
  from public, anon, authenticated;
grant execute on function public.save_github_connection(uuid, text, text, text, text, text[], timestamptz)
  to service_role;

/** Déchiffre le jeton d'un utilisateur. Réservé à la fonction « github » : ni l'app ni le moteur n'y ont accès. */
create function public.get_github_credentials(p_owner uuid)
returns table (token text, refresh_token text, expires_at timestamptz)
language sql
security definer
set search_path = ''
as $$
  select t.decrypted_secret, r.decrypted_secret, c.expires_at
  from public.github_connections c
  join vault.decrypted_secrets t on t.id = c.secret_id
  left join vault.decrypted_secrets r on r.id = c.refresh_secret_id
  where c.owner_id = p_owner;
$$;

revoke all on function public.get_github_credentials(uuid) from public, anon, authenticated;
grant execute on function public.get_github_credentials(uuid) to service_role;

/** Remplace le jeton après un rafraîchissement ; faux si l'utilisateur n'est plus connecté. */
create function public.update_github_token(p_owner uuid, p_token text, p_refresh text, p_expires_at timestamptz)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old public.github_connections%rowtype;
  v_refresh uuid;
begin
  if p_token is null or char_length(p_token) < 10 then
    raise exception 'jeton GitHub invalide' using errcode = '22023';
  end if;
  select * into v_old from public.github_connections where owner_id = p_owner for update;
  if not found then
    return false;
  end if;
  perform vault.update_secret(v_old.secret_id, p_token);
  v_refresh := v_old.refresh_secret_id;
  if p_refresh is not null then
    if v_refresh is null then
      v_refresh := vault.create_secret(p_refresh, 'github_refresh_' || p_owner::text);
    else
      perform vault.update_secret(v_refresh, p_refresh);
    end if;
  end if;
  update public.github_connections set refresh_secret_id = v_refresh, expires_at = p_expires_at where owner_id = p_owner;
  return true;
end;
$$;

revoke all on function public.update_github_token(uuid, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.update_github_token(uuid, text, text, timestamptz) to service_role;

/** Déconnecte GitHub : la ligne, les secrets Vault (par déclencheur) et toute demande en cours. */
create function public.delete_github_connection(p_owner uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  delete from public.github_device_flows where owner_id = p_owner;
  delete from public.github_connections where owner_id = p_owner;
  get diagnostics v_n = row_count;
  return v_n = 1;
end;
$$;

revoke all on function public.delete_github_connection(uuid) from public, anon, authenticated;
grant execute on function public.delete_github_connection(uuid) to service_role;

-- Supprime les secrets Vault quand la connexion disparaît (déconnexion, ou suppression du compte).
create function public.delete_github_secrets()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from vault.secrets where id in (old.secret_id, old.refresh_secret_id);
  return old;
end;
$$;

revoke all on function public.delete_github_secrets() from public, anon, authenticated;

create trigger github_connections_delete_secrets after delete on public.github_connections
  for each row execute function public.delete_github_secrets();
