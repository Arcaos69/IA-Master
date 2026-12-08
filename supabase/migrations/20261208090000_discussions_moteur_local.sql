-- Discussions avec les IA via le moteur local (programme qui tourne sur le PC d'Antoine et fait
-- fonctionner les outils officiels : Claude Code, Antigravity CLI, connectés à ses abonnements).
--
-- Principe : l'app écrit le message d'Antoine et une réponse « en attente » ; le moteur la
-- réserve (claim_chat_job), lance l'outil officiel, et remplit la réponse au fil de l'eau.
-- L'app suit les changements en temps réel (Supabase Realtime).

alter type public.work_channel add value if not exists 'local_engine';

-- ---------------------------------------------------------------------------
-- Moteurs (un par ordinateur)
-- ---------------------------------------------------------------------------

create table public.engines (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  platform text not null default '',
  version text not null default '',
  -- Profils disponibles sur cette machine : [{ id, tool, label, ready, detail, models: [{ id, label }] }]
  profiles jsonb not null default '[]'::jsonb check (jsonb_typeof(profiles) = 'array'),
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (id, owner_id)
);

create index engines_owner_idx on public.engines (owner_id);

-- ---------------------------------------------------------------------------
-- Discussions
-- ---------------------------------------------------------------------------

create table public.chats (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id uuid,
  task_id uuid,
  title text not null default 'Nouvelle discussion' check (char_length(title) between 1 and 200),
  -- Dernier choix d'IA, pour préremplir le prochain message.
  engine_id uuid,
  profile_id text,
  model text,
  -- Contexte transmis à l'IA au début de chaque conversation (projet, tâche…).
  system_context text not null default '',
  -- Identifiant de conversation de chaque outil, par profil : { "<profile_id>": "<session>" }.
  sessions jsonb not null default '{}'::jsonb check (jsonb_typeof(sessions) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_id),
  foreign key (project_id, owner_id) references public.projects (id, owner_id) on delete set null (project_id),
  foreign key (task_id, owner_id) references public.tasks (id, owner_id) on delete set null (task_id),
  foreign key (engine_id, owner_id) references public.engines (id, owner_id) on delete set null (engine_id)
);

create index chats_owner_idx on public.chats (owner_id, updated_at desc);
create index chats_project_idx on public.chats (project_id);
create index chats_task_idx on public.chats (task_id);

create table public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  chat_id uuid not null,
  role text not null check (role in ('user', 'assistant')),
  content text not null default '',
  -- pending : attend le moteur ; running : en cours ; cancel_requested : arrêt demandé.
  status text not null default 'done'
    check (status in ('pending', 'running', 'done', 'error', 'cancel_requested', 'cancelled')),
  engine_id uuid,
  profile_id text,
  model text,
  error text,
  usage jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_id),
  foreign key (chat_id, owner_id) references public.chats (id, owner_id) on delete cascade,
  foreign key (engine_id, owner_id) references public.engines (id, owner_id) on delete set null (engine_id),
  constraint user_messages_are_done check (role = 'assistant' or status = 'done')
);

create index chat_messages_chat_idx on public.chat_messages (chat_id, created_at);
create index chat_messages_jobs_idx on public.chat_messages (engine_id, created_at) where status = 'pending';

create trigger chats_updated_at before update on public.chats
  for each row execute function public.set_updated_at();
create trigger chat_messages_updated_at before update on public.chat_messages
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Sécurité : chacun ne voit que ses données
-- ---------------------------------------------------------------------------

alter table public.engines enable row level security;
alter table public.chats enable row level security;
alter table public.chat_messages enable row level security;

create policy "propriétaire uniquement" on public.engines
  for all to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "propriétaire uniquement" on public.chats
  for all to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "propriétaire uniquement" on public.chat_messages
  for all to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

grant select, insert, update, delete on public.engines, public.chats, public.chat_messages to authenticated;
grant select, insert, update, delete on public.engines, public.chats, public.chat_messages to service_role;

-- ---------------------------------------------------------------------------
-- Envoi d'un message : le message d'Antoine et la réponse en attente, d'un seul coup.
-- ---------------------------------------------------------------------------

create function public.send_chat_message(
  p_chat_id uuid,
  p_content text,
  p_engine_id uuid,
  p_profile_id text,
  p_model text
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_reply_id uuid;
begin
  if coalesce(btrim(p_content), '') = '' then
    raise exception 'Message vide.' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.chat_messages
    where chat_id = p_chat_id and status in ('pending', 'running', 'cancel_requested')
  ) then
    raise exception 'Une réponse est déjà en cours dans cette discussion.' using errcode = '55000';
  end if;

  update public.chats
    set engine_id = p_engine_id, profile_id = p_profile_id, model = p_model
    where id = p_chat_id;
  if not found then
    raise exception 'Discussion introuvable.' using errcode = 'P0002';
  end if;

  insert into public.chat_messages (chat_id, role, content, status)
    values (p_chat_id, 'user', p_content, 'done');
  insert into public.chat_messages (chat_id, role, status, engine_id, profile_id, model)
    values (p_chat_id, 'assistant', 'pending', p_engine_id, p_profile_id, p_model)
    returning id into v_reply_id;
  return v_reply_id;
end;
$$;

revoke all on function public.send_chat_message(uuid, text, uuid, text, text) from public, anon;
grant execute on function public.send_chat_message(uuid, text, uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Réservation d'une réponse à produire par un moteur (sans doublon, même à plusieurs).
-- ---------------------------------------------------------------------------

create function public.claim_chat_job(p_engine_id uuid)
returns setof public.chat_messages
language sql
security invoker
set search_path = ''
as $$
  update public.chat_messages m
    set status = 'running'
    where m.id = (
      select id from public.chat_messages
      where engine_id = p_engine_id and status = 'pending'
      order by created_at
      limit 1
      for update skip locked
    )
    returning m.*;
$$;

revoke all on function public.claim_chat_job(uuid) from public, anon;
grant execute on function public.claim_chat_job(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Temps réel : l'app reçoit les réponses au fil de l'eau et l'état du moteur.
-- ---------------------------------------------------------------------------

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.chat_messages, public.chats, public.engines;
  end if;
end;
$$;
