-- Reprises programmées : quand un compte Claude est presque au bout (10 % restants ou moins) et que sa fenêtre de 5 h se
-- remet à zéro bientôt (ou qu'aucun autre compte n'est libre), le moteur n'insiste pas : il note ici « reprendre cette
-- tâche sur tel compte à telle heure » et la relance tout seul à ce moment-là (« Continue la tâche en cours »).
--
-- Une ligne par reprise. Une seule reprise « à faire » par discussion (le Master, une discussion libre ou la session de
-- travail d'un chantier) : la base refuse les doublons. Le moteur qui l'a programmée est celui qui la relance.
-- Rien n'est mémorisé en mémoire seulement : un redémarrage du serveur retrouve les reprises à faire.

create table public.reprises_programmees (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- Moteur qui relancera la tâche (le PC ou le serveur qui l'exécutait).
  engine_id uuid,
  -- Discussion à relancer : le Master, une discussion libre ou la session de travail d'un chantier.
  chat_id uuid not null,
  -- Chantier concerné (facultatif : seulement pour les sessions de travail).
  task_id uuid,
  -- Compte sur lequel reprendre : « claude-1 », « claude-2 »…
  profile_id text not null check (char_length(profile_id) between 1 and 80),
  -- Heure de la reprise.
  prevue_a timestamptz not null,
  -- a_faire : en attente ; faite : relancée par le moteur ; annulee : annulée par Antoine.
  etat text not null default 'a_faire' check (etat in ('a_faire', 'faite', 'annulee')),
  -- Pourquoi : « Claude 1 presque au bout (92 %) : sa limite se remet à zéro dans 20 min ».
  raison text not null default '' check (char_length(raison) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (engine_id, owner_id) references public.engines (id, owner_id) on delete set null (engine_id),
  foreign key (chat_id, owner_id) references public.chats (id, owner_id) on delete cascade,
  foreign key (task_id, owner_id) references public.tasks (id, owner_id) on delete cascade
);

-- Pas de doublon : une seule reprise à faire par discussion. Le propriétaire fait partie de l'index : un autre
-- utilisateur est ainsi refusé par la clé étrangère, sans rien apprendre sur les reprises de la discussion.
create unique index reprises_une_a_faire_par_discussion on public.reprises_programmees (owner_id, chat_id) where etat = 'a_faire';
create index reprises_dues_idx on public.reprises_programmees (engine_id, prevue_a) where etat = 'a_faire';

create trigger reprises_programmees_updated_at before update on public.reprises_programmees
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Sécurité : chacun ne voit et ne touche que ses reprises
-- ---------------------------------------------------------------------------

alter table public.reprises_programmees enable row level security;

create policy "propriétaire uniquement" on public.reprises_programmees
  for all to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- Droits explicites (depuis le 30/05/2026, rien n'est accordé automatiquement aux nouvelles tables) :
-- l'app lit et annule (mise à jour) ; le moteur (session d'Antoine) crée et marque « faite » ; jamais de suppression par l'API.
grant select, insert, update on public.reprises_programmees to authenticated;
grant select, insert, update, delete on public.reprises_programmees to service_role;

-- ---------------------------------------------------------------------------
-- Temps réel : l'écran des quotas liste les reprises à venir
-- ---------------------------------------------------------------------------

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.reprises_programmees;
  end if;
end;
$$;
