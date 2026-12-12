-- Choix des IA : chaque utilisateur choisit quelle IA connectée fait son Master et laquelle fait ses chantiers.
-- Une ligne par utilisateur. Une colonne vide (null) = réglage par défaut d'IA Master (Master sur Claude Opus, chantiers
-- sur Claude Sonnet, comme avant). L'application conseille mais ne bloque pas : la base ne fait que ranger le choix.
-- Le moteur lit cette ligne avec la session de l'utilisateur (rôle authenticated) : aucun droit de plus à lui donner.

create table public.ai_choices (
  owner_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  -- Master : outil (claude, antigravity = Gemini, groq, openrouter), compte (« claude-1 »…) et modèle.
  master_tool text check (master_tool in ('claude', 'antigravity', 'groq', 'openrouter')),
  master_profile_id text check (char_length(master_profile_id) between 1 and 80),
  master_model text check (char_length(master_model) between 1 and 200),
  -- Chantiers : mêmes champs.
  worker_tool text check (worker_tool in ('claude', 'antigravity', 'groq', 'openrouter')),
  worker_profile_id text check (char_length(worker_profile_id) between 1 and 80),
  worker_model text check (char_length(worker_model) between 1 and 200),
  updated_at timestamptz not null default now()
);

create trigger ai_choices_updated_at before update on public.ai_choices
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Sécurité : chacun ne lit et n'écrit que sa ligne
-- ---------------------------------------------------------------------------

alter table public.ai_choices enable row level security;

create policy "propriétaire uniquement" on public.ai_choices
  for all to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- Droits explicites (rien n'est accordé automatiquement aux nouvelles tables). Pas de suppression par l'API :
-- « revenir au réglage par défaut » remet les colonnes à null.
grant select, insert, update on public.ai_choices to authenticated;
grant select, insert, update, delete on public.ai_choices to service_role;
