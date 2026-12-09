-- Le Master et les chantiers : la page d'un projet s'ouvre sur la conversation « Master » (Claude Opus, effort élevé)
-- qui découpe le travail en chantiers, les lance lui-même sur le moteur (sessions Claude Code de travail, 2 en même
-- temps au maximum), relit leurs rapports, corrige, fusionne les PR et ferme.
--
-- Principe : on réutilise la table « tasks » comme table des chantiers (les anciennes parties deviennent des chantiers
-- en attente ou terminés, leur historique et leurs conversations de pilotage restent liés).
--   - tasks.run_state : l'état d'exécution du chantier (draft, queued, running, reported, merging, merged, failed,
--     cancelled, closed) ; tasks.status (À faire, En cours, À relire, Fini) le suit, pour l'accueil et les notifications ;
--   - chats.kind « master » (une par projet) et « worker » (une par chantier : la session Claude Code, lue en lecture) ;
--   - chat_messages.kind « report » / « event » : rapports et informations automatiques postés par le moteur ;
--   - chat_messages.actions : le résultat de chaque bloc d'action du Master (lancé, refusé et pourquoi…) ;
--   - projects.auto_merge : le Master peut fusionner (activé par défaut).
--
-- Depuis le 30/05/2026, rien n'est accordé automatiquement aux nouvelles tables : ici, aucune nouvelle table ; les
-- colonnes ajoutées à tasks, projects, chats et chat_messages sont couvertes par les droits (et la RLS « propriétaire
-- uniquement ») déjà accordés sur ces tables (20261208080000_droits_api.sql). Les nouvelles fonctions ont leurs droits
-- explicites plus bas.

-- ---------------------------------------------------------------------------
-- Projets : fusion automatique
-- ---------------------------------------------------------------------------

alter table public.projects add column auto_merge boolean not null default true;

-- ---------------------------------------------------------------------------
-- Tâches = chantiers
-- ---------------------------------------------------------------------------

alter table public.tasks
  -- Prompt complet donné à Claude Code au lancement (les corrections sont dans la conversation du chantier).
  add column prompt text not null default '' check (char_length(prompt) <= 100000),
  add column run_state text not null default 'draft'
    check (run_state in ('draft', 'queued', 'running', 'reported', 'merging', 'merged', 'failed', 'cancelled', 'closed')),
  -- Passages de Claude Code : 1 au lancement, +1 à chaque correction.
  add column attempt integer not null default 0 check (attempt between 0 and 50),
  add column branch text not null default ''
    check (branch = '' or (char_length(branch) <= 80 and branch ~ '^ia-master/[0-9a-f]{8}-[a-z0-9]+(-[a-z0-9]+)*$')),
  add column pr_number integer check (pr_number is null or pr_number > 0),
  add column pr_url text not null default ''
    check (pr_url = '' or pr_url ~ '^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/[0-9]+$'),
  -- Discussion de la session Claude Code (chats.kind = 'worker'). Pas de clé étrangère : la discussion et le chantier
  -- se suppriment ensemble (voir les déclencheurs plus bas) et une clé croisée compliquerait ces suppressions.
  add column worker_chat_id uuid,
  add column last_report text not null default '' check (char_length(last_report) <= 100000),
  -- Pourquoi le chantier attend Antoine (fusion refusée, échec…) ; vide = rien à faire de sa part.
  add column attention text not null default '' check (char_length(attention) <= 1000),
  -- Moteur (PC ou serveur) qui exécute le chantier : il garde le dossier de travail.
  add column engine_id uuid,
  -- Entrée dans la file d'attente : le plus ancien démarre en premier.
  add column queued_at timestamptz,
  add foreign key (engine_id, owner_id) references public.engines (id, owner_id) on delete set null (engine_id);

create unique index tasks_branch_unique on public.tasks (project_id, branch) where branch <> '';
create index tasks_run_state_idx on public.tasks (engine_id, run_state) where run_state in ('queued', 'running', 'merging');

-- Colonne tasks.status qui correspond à un état (même tableau que packages/core/src/chantiers.ts, statusFor).
create function public.chantier_status(p_run_state text, p_attention text)
returns public.task_status
language sql
immutable
set search_path = ''
as $$
  select case
    when p_run_state in ('merged', 'cancelled', 'closed') then 'done'::public.task_status
    when btrim(coalesce(p_attention, '')) <> '' then 'review'::public.task_status
    when p_run_state = 'draft' then 'todo'::public.task_status
    else 'in_progress'::public.task_status
  end;
$$;

-- Passages permis (même tableau que packages/core/src/chantiers.ts, TRANSITIONS).
create function public.chantier_transition_allowed(p_from text, p_to text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_from = p_to or (p_from, p_to) in (
    ('draft', 'queued'), ('draft', 'cancelled'), ('draft', 'closed'),
    ('queued', 'running'), ('queued', 'cancelled'),
    ('running', 'reported'), ('running', 'failed'), ('running', 'cancelled'), ('running', 'queued'),
    ('reported', 'queued'), ('reported', 'merging'), ('reported', 'merged'), ('reported', 'cancelled'),
    ('merging', 'merged'), ('merging', 'reported'), ('merging', 'cancelled'),
    ('failed', 'queued'), ('failed', 'cancelled'),
    ('cancelled', 'queued')
  );
$$;

revoke all on function public.chantier_status(text, text) from public, anon;
grant execute on function public.chantier_status(text, text) to authenticated, service_role;
revoke all on function public.chantier_transition_allowed(text, text) from public, anon;
grant execute on function public.chantier_transition_allowed(text, text) to authenticated, service_role;

-- Un état ne change que par un passage permis (le moteur et l'app se marchent parfois dessus : la base tranche),
-- la colonne « status » suit l'état, et l'entrée en file est datée.
create function public.chantier_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.run_state is distinct from old.run_state then
    if not public.chantier_transition_allowed(old.run_state, new.run_state) then
      raise exception 'Un chantier ne peut pas passer de « % » à « % ».', old.run_state, new.run_state
        using errcode = '23514';
    end if;
    if new.run_state = 'queued' then
      new.queued_at := now();
    end if;
  end if;
  if new.run_state is distinct from old.run_state or new.attention is distinct from old.attention then
    new.status := public.chantier_status(new.run_state, new.attention);
  end if;
  return new;
end;
$$;

revoke all on function public.chantier_guard() from public, anon, authenticated;

create trigger tasks_chantier_guard before update of run_state, attention on public.tasks
  for each row execute function public.chantier_guard();

-- Anciennes parties : finies → chantiers terminés ; les autres → en attente, sans lancement automatique.
-- (« À faire » pour tout ce qui n'est pas fini, comme l'état « en attente » : l'accueil reste cohérent.)
update public.tasks set run_state = 'closed' where status = 'done';
update public.tasks set status = 'todo' where status <> 'done';

-- ---------------------------------------------------------------------------
-- Discussions : le Master (une par projet) et les sessions de travail (une par chantier)
-- ---------------------------------------------------------------------------

alter table public.chats drop constraint chats_kind_check;
alter table public.chats
  add constraint chats_kind_check check (kind in ('free', 'pilot', 'master', 'worker')),
  add constraint chats_master_has_project check (kind <> 'master' or project_id is not null),
  add constraint chats_worker_has_task check (kind <> 'worker' or task_id is not null);

create unique index chats_one_master_per_project on public.chats (project_id) where kind = 'master';
create unique index chats_one_worker_per_task on public.chats (task_id) where kind = 'worker';

-- Supprimer un chantier supprime sa session de travail et son ancien pilotage ; supprimer un projet supprime son
-- Master. Sans ça, la clé étrangère « on delete set null » vide task_id / project_id et casse les contraintes
-- ci-dessus (ou laisse des discussions orphelines).
create function public.delete_task_chats()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  delete from public.chats where task_id = old.id and kind in ('pilot', 'worker');
  return old;
end;
$$;

create function public.delete_project_master()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  delete from public.chats where project_id = old.id and kind = 'master';
  return old;
end;
$$;

revoke all on function public.delete_task_chats() from public, anon, authenticated;
revoke all on function public.delete_project_master() from public, anon, authenticated;

create trigger tasks_delete_chats before delete on public.tasks
  for each row execute function public.delete_task_chats();
create trigger projects_delete_master before delete on public.projects
  for each row execute function public.delete_project_master();

-- ---------------------------------------------------------------------------
-- Messages : rapports, événements et résultat des actions du Master
-- ---------------------------------------------------------------------------

alter table public.chat_messages
  -- text : message normal. report : rapport d'un chantier. event : information automatique (échec, fusion refusée…).
  add column kind text not null default 'text' check (kind in ('text', 'report', 'event')),
  add column chantier_id uuid,
  -- [{ kind, status, message, chantier_id? }, …] : un élément par bloc d'action de la réponse, écrit par le moteur.
  add column actions jsonb not null default '[]'::jsonb
    check (jsonb_typeof(actions) = 'array' and jsonb_array_length(actions) <= 20),
  add constraint automatic_messages_are_user_messages check (kind = 'text' or role = 'user'),
  add foreign key (chantier_id, owner_id) references public.tasks (id, owner_id) on delete set null (chantier_id);

create index chat_messages_chantier_idx on public.chat_messages (chantier_id) where chantier_id is not null;

-- ---------------------------------------------------------------------------
-- Le moteur fait répondre le Master à un rapport ou un événement qu'il vient de poster
-- ---------------------------------------------------------------------------

-- Atomique : un seul appel crée la réponse en attente, même si plusieurs rapports arrivent en même temps. Rien n'est
-- créé si le Master répond déjà (le moteur rappelle cette fonction à la fin de chaque réponse), ni si tout message
-- reçu a déjà une réponse après lui (une réponse en erreur compte : elle n'est jamais relancée toute seule, pas de boucle).
create function public.request_master_reply(p_chat_id uuid, p_engine_id uuid, p_profile_id text, p_model text)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user timestamptz;
  v_assistant timestamptz;
  v_id uuid;
begin
  perform 1 from public.chats where id = p_chat_id and kind = 'master' for update;
  if not found then
    raise exception 'Conversation du Master introuvable.' using errcode = 'P0002';
  end if;
  if exists (
    select 1 from public.chat_messages
    where chat_id = p_chat_id and status in ('pending', 'running', 'cancel_requested')
  ) then
    return null;
  end if;
  -- Un message d'Antoine (ou un rapport) attend une réponse tant qu'aucune réponse n'a été créée À LA MÊME DATE OU APRÈS
  -- lui (« à la même date » : le message d'Antoine et sa réponse en attente naissent dans la même transaction).
  select max(created_at) filter (where role = 'user'), max(created_at) filter (where role = 'assistant')
    into v_user, v_assistant
    from public.chat_messages where chat_id = p_chat_id;
  if v_user is null or (v_assistant is not null and v_assistant >= v_user) then
    return null;
  end if;
  update public.chats set engine_id = p_engine_id, profile_id = p_profile_id, model = p_model where id = p_chat_id;
  insert into public.chat_messages (chat_id, role, status, engine_id, profile_id, model)
    values (p_chat_id, 'assistant', 'pending', p_engine_id, p_profile_id, p_model)
    returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.request_master_reply(uuid, uuid, text, text) from public, anon;
grant execute on function public.request_master_reply(uuid, uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Temps réel : la page du projet suit ses chantiers
-- ---------------------------------------------------------------------------

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.tasks;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Notifications : rapport de chantier, PR fusionnée, chantier en échec, question du Master
-- ---------------------------------------------------------------------------

alter table public.notification_prefs drop constraint notification_prefs_type_check;
alter table public.notification_prefs
  add constraint notification_prefs_type_check
  check (type in ('reply', 'review', 'report', 'merged', 'failed', 'down', 'limit', 'reset'));

-- « À relire » = un chantier attend Antoine. L'état et le motif changent sans toucher « status » dans la requête (c'est
-- le déclencheur de garde qui le calcule) : on surveille donc la valeur finale, pas la colonne citée dans le UPDATE.
drop trigger tasks_push_review on public.tasks;
create trigger tasks_push_review after update on public.tasks
  for each row
  when (new.status = 'review' and old.status is distinct from 'review')
  execute function public.push_on_review();

-- Rapport de chantier reçu (posté par le moteur dans la conversation du Master).
create function public.push_on_report()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.push_subscriptions s where s.owner_id = new.owner_id) then
    perform public.push_notify(jsonb_build_object('type', 'report', 'id', new.id));
  end if;
  return null;
end;
$$;

revoke all on function public.push_on_report() from public, anon, authenticated;

create trigger chat_messages_push_report after insert on public.chat_messages
  for each row
  when (new.kind = 'report')
  execute function public.push_on_report();

-- PR fusionnée.
create function public.push_on_merged()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.push_subscriptions s where s.owner_id = new.owner_id) then
    perform public.push_notify(jsonb_build_object('type', 'merged', 'id', new.id));
  end if;
  return null;
end;
$$;

revoke all on function public.push_on_merged() from public, anon, authenticated;

create trigger tasks_push_merged after update on public.tasks
  for each row
  when (new.run_state = 'merged' and old.run_state is distinct from 'merged')
  execute function public.push_on_merged();

-- Le Master pose une question à Antoine (bloc « question », enregistré par le moteur dans chat_messages.actions).
create function public.push_on_question()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.push_subscriptions s where s.owner_id = new.owner_id) then
    perform public.push_notify(jsonb_build_object('type', 'question', 'id', new.id));
  end if;
  return null;
end;
$$;

revoke all on function public.push_on_question() from public, anon, authenticated;

create trigger chat_messages_push_question after update of actions on public.chat_messages
  for each row
  when (
    new.actions @> '[{"kind": "question", "status": "done"}]'::jsonb
    and not (old.actions @> '[{"kind": "question", "status": "done"}]'::jsonb)
  )
  execute function public.push_on_question();
