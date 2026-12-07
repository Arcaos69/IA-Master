-- IA Master : schéma initial (projets, tâches, exécutions, notes, comptes fournisseurs).
-- Règle de sécurité : chaque ligne appartient à un utilisateur (owner_id) et la RLS limite tout accès
-- à son propriétaire. Les clés API sont stockées chiffrées dans Supabase Vault, jamais en clair.

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------

create type public.project_status as enum ('active', 'paused', 'archived');

create type public.task_status as enum ('todo', 'in_progress', 'review', 'done');

create type public.task_kind as enum (
  'code',
  'writing',
  'document_analysis',
  'research',
  'brainstorming',
  'translation',
  'image',
  'other'
);

-- Canal A : abonnement via le connecteur MCP. Canal B : clé API. Canal C : copier/coller manuel.
create type public.work_channel as enum ('subscription_mcp', 'api', 'manual');

create type public.ai_provider as enum ('anthropic', 'google', 'mistral', 'groq', 'openrouter', 'other');

create type public.account_kind as enum ('subscription', 'api_key');

-- ---------------------------------------------------------------------------
-- Utilitaire : updated_at
-- ---------------------------------------------------------------------------

create function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Comptes fournisseurs (abonnements et clés API)
-- ---------------------------------------------------------------------------

create table public.provider_accounts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  provider public.ai_provider not null,
  label text not null check (char_length(label) between 1 and 80),
  kind public.account_kind not null,
  -- Référence vers vault.secrets ; seules les fonctions ci-dessous y touchent.
  secret_id uuid,
  -- 4 derniers caractères de la clé, pour l'affichage.
  key_hint text check (key_hint is null or char_length(key_hint) <= 4),
  monthly_budget_usd numeric(10, 2) not null default 0 check (monthly_budget_usd >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_id),
  -- Un abonnement ne porte jamais de secret : on ne stocke ni mot de passe ni jeton de session.
  constraint subscription_has_no_secret check (kind = 'api_key' or (secret_id is null and key_hint is null))
);

create index provider_accounts_owner_idx on public.provider_accounts (owner_id);

-- secret_id et key_hint ne sont écrits que par set_provider_key() : on retire les droits par défaut
-- de Supabase sur ces colonnes en n'accordant l'insertion et la modification que sur les autres.
revoke insert, update on public.provider_accounts from anon, authenticated;
grant insert (provider, label, kind, monthly_budget_usd) on public.provider_accounts to authenticated;
grant update (label, monthly_budget_usd) on public.provider_accounts to authenticated;

-- ---------------------------------------------------------------------------
-- Projets
-- ---------------------------------------------------------------------------

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  goal text not null default '',
  -- Résumé de référence que les IA lisent avant de travailler (via MCP ou copier/coller).
  context_summary text not null default '',
  status public.project_status not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_id)
);

create index projects_owner_idx on public.projects (owner_id);

-- ---------------------------------------------------------------------------
-- Tâches
-- ---------------------------------------------------------------------------

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id uuid not null,
  title text not null check (char_length(title) between 1 and 200),
  description text not null default '',
  kind public.task_kind not null default 'other',
  status public.task_status not null default 'todo',
  position integer not null default 0,
  -- Identifiants du catalogue de modèles (packages/core), pas des clés étrangères :
  -- le catalogue évolue sans migration.
  recommended_model_id text,
  chosen_model_id text,
  channel public.work_channel,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_id),
  -- Clé composite : une tâche ne peut viser qu'un projet du même propriétaire.
  foreign key (project_id, owner_id) references public.projects (id, owner_id) on delete cascade
);

create index tasks_project_idx on public.tasks (project_id, status, position);
create index tasks_owner_idx on public.tasks (owner_id);

-- ---------------------------------------------------------------------------
-- Exécutions (une tentative d'une IA sur une tâche)
-- ---------------------------------------------------------------------------

create table public.runs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  task_id uuid not null,
  account_id uuid,
  model_id text not null,
  provider public.ai_provider not null,
  channel public.work_channel not null,
  prompt text not null default '',
  output text not null default '',
  input_tokens integer check (input_tokens is null or input_tokens >= 0),
  output_tokens integer check (output_tokens is null or output_tokens >= 0),
  cost_usd numeric(10, 4) check (cost_usd is null or cost_usd >= 0),
  -- Avis d'Antoine : -1 (pouce bas), 1 (pouce haut), null (pas noté).
  rating smallint check (rating in (-1, 1)),
  created_at timestamptz not null default now(),
  foreign key (task_id, owner_id) references public.tasks (id, owner_id) on delete cascade,
  foreign key (account_id, owner_id) references public.provider_accounts (id, owner_id) on delete set null (account_id)
);

create index runs_task_idx on public.runs (task_id, created_at desc);
create index runs_owner_idx on public.runs (owner_id);
create index runs_account_idx on public.runs (account_id);

-- ---------------------------------------------------------------------------
-- Notes et livrables
-- ---------------------------------------------------------------------------

create table public.notes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id uuid not null,
  task_id uuid,
  title text not null default '',
  body text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (project_id, owner_id) references public.projects (id, owner_id) on delete cascade,
  foreign key (task_id, owner_id) references public.tasks (id, owner_id) on delete set null (task_id)
);

create index notes_project_idx on public.notes (project_id, created_at desc);
create index notes_task_idx on public.notes (task_id);
create index notes_owner_idx on public.notes (owner_id);

-- ---------------------------------------------------------------------------
-- Triggers updated_at
-- ---------------------------------------------------------------------------

create trigger provider_accounts_updated_at before update on public.provider_accounts
  for each row execute function public.set_updated_at();
create trigger projects_updated_at before update on public.projects
  for each row execute function public.set_updated_at();
create trigger tasks_updated_at before update on public.tasks
  for each row execute function public.set_updated_at();
create trigger notes_updated_at before update on public.notes
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- RLS : chaque utilisateur ne voit et ne modifie que ses propres lignes.
-- ---------------------------------------------------------------------------

alter table public.provider_accounts enable row level security;
alter table public.projects enable row level security;
alter table public.tasks enable row level security;
alter table public.runs enable row level security;
alter table public.notes enable row level security;

create policy "propriétaire uniquement" on public.provider_accounts
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy "propriétaire uniquement" on public.projects
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy "propriétaire uniquement" on public.tasks
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy "propriétaire uniquement" on public.runs
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy "propriétaire uniquement" on public.notes
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Clés API chiffrées (Supabase Vault)
-- ---------------------------------------------------------------------------

-- Enregistre ou remplace la clé d'un compte de type api_key appartenant à l'appelant.
-- La clé part dans Vault (chiffrée) ; la table ne garde que la référence et les 4 derniers caractères.
create function public.set_provider_key(p_account_id uuid, p_api_key text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_account public.provider_accounts%rowtype;
  v_key text := btrim(p_api_key);
begin
  if v_key is null or char_length(v_key) < 8 then
    raise exception 'clé API invalide' using errcode = '22023';
  end if;

  select * into v_account
  from public.provider_accounts
  where id = p_account_id and owner_id = auth.uid()
  for update;

  if not found then
    raise exception 'compte introuvable' using errcode = 'P0002';
  end if;
  if v_account.kind <> 'api_key' then
    raise exception 'ce compte est un abonnement : aucune clé à stocker' using errcode = '22023';
  end if;

  if v_account.secret_id is null then
    update public.provider_accounts
    set secret_id = vault.create_secret(v_key, 'provider_key_' || p_account_id::text),
        key_hint = right(v_key, 4)
    where id = p_account_id;
  else
    perform vault.update_secret(v_account.secret_id, v_key);
    update public.provider_accounts set key_hint = right(v_key, 4) where id = p_account_id;
  end if;
end;
$$;

revoke all on function public.set_provider_key(uuid, text) from public, anon;
grant execute on function public.set_provider_key(uuid, text) to authenticated;

-- Déchiffre une clé. Réservé aux fonctions serveur (service_role) : l'app ne voit jamais la clé.
create function public.get_provider_key(p_account_id uuid)
returns text
language sql
security definer
set search_path = ''
as $$
  select s.decrypted_secret
  from public.provider_accounts a
  join vault.decrypted_secrets s on s.id = a.secret_id
  where a.id = p_account_id;
$$;

revoke all on function public.get_provider_key(uuid) from public, anon, authenticated;
grant execute on function public.get_provider_key(uuid) to service_role;

-- Supprime le secret Vault quand le compte est supprimé.
create function public.delete_provider_secret()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.secret_id is not null then
    delete from vault.secrets where id = old.secret_id;
  end if;
  return old;
end;
$$;

revoke all on function public.delete_provider_secret() from public, anon, authenticated;

create trigger provider_accounts_delete_secret after delete on public.provider_accounts
  for each row execute function public.delete_provider_secret();
