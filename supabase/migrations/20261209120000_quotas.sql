-- PR 4 « quotas » : mesure réelle des limites d'abonnement et bascule automatique entre comptes Claude.
--
-- quota_readings : la dernière mesure de chaque limite (fenêtre de 5 h, de 7 jours…) de chaque compte,
-- lue par le moteur dans la sortie des outils officiels (Claude Code : rate_limit_event ; Antigravity :
-- « agy usage »). Jamais de chiffre estimé : used_pct reste null quand l'outil ne le dit pas.
-- Le moteur écrit avec la session d'Antoine (rôle « authenticated »), comme pour les discussions :
-- il remplace la ligne existante du même compte et de la même fenêtre (upsert).
--
-- chat_messages.notice : information affichée sous une réponse, par exemple quand le moteur a changé de
-- compte Claude parce que la limite du premier était atteinte.

alter table public.chat_messages add column notice text;

create table public.quota_readings (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  engine_id uuid not null,
  -- Compte concerné : « claude-1 », « claude-2 », « antigravity ».
  profile_id text not null check (char_length(profile_id) between 1 and 80),
  tool text not null check (tool in ('claude', 'antigravity')),
  -- Clé de la fenêtre : « five_hour », « seven_day », « seven_day_opus », « gemini:<groupe>:5h »…
  "window" text not null check (char_length("window") between 1 and 120),
  -- Libellé lisible pour l'écran : « 5 heures », « 7 jours », « Gemini Pro · semaine ».
  label text not null check (char_length(label) between 1 and 160),
  -- allowed : sous le seuil ; allowed_warning : proche de la limite ; rejected : limite atteinte.
  status text check (status in ('allowed', 'allowed_warning', 'rejected')),
  -- Part de la limite déjà utilisée (0 à 100), ou null si l'outil ne la donne pas.
  used_pct numeric check (used_pct between 0 and 100),
  -- Remise à zéro de la fenêtre, ou null si inconnue.
  resets_at timestamptz,
  -- Origine : « officiel » = lu dans la sortie de l'outil officiel.
  source text not null default 'officiel' check (char_length(source) between 1 and 40),
  measured_at timestamptz not null default now(),
  unique (owner_id, profile_id, "window"),
  -- Les mesures d'un moteur disparaissent avec lui.
  foreign key (engine_id, owner_id) references public.engines (id, owner_id) on delete cascade
);

create index quota_readings_engine_idx on public.quota_readings (engine_id);

-- ---------------------------------------------------------------------------
-- Sécurité : chacun ne voit que ses mesures
-- ---------------------------------------------------------------------------

alter table public.quota_readings enable row level security;

create policy "propriétaire uniquement" on public.quota_readings
  for all to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- Droits explicites (depuis le 30/05/2026, rien n'est accordé automatiquement aux nouvelles tables) :
-- l'app lit ; le moteur (session d'Antoine) insère et met à jour ; jamais de suppression par l'API.
grant select, insert, update on public.quota_readings to authenticated;
grant select, insert, update, delete on public.quota_readings to service_role;

-- ---------------------------------------------------------------------------
-- Temps réel : l'écran des quotas se met à jour dès qu'une mesure arrive.
-- ---------------------------------------------------------------------------

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.quota_readings;
  end if;
end;
$$;
