-- Modifier un message déjà envoyé (discussions libres et Master), comme dans l'application Claude.
-- Le message modifié remplace l'ancien, tout ce qui venait après est retiré, et l'IA répond de nouveau à la version
-- corrigée. Pour qu'elle ne se souvienne pas de l'ancienne version, la session de l'outil (claude --resume, qui contient
-- encore l'ancienne discussion) est oubliée : chats.sessions repasse à '{}', et le moteur renvoie alors l'historique écrit.
-- Les actions déjà faites par le Master (chantiers lancés, fusions…) ne sont pas annulées.
-- Ordre de déploiement : cette migration d'abord, puis l'app (elle lit « edited_at » et appelle la fonction).

alter table public.chat_messages add column edited_at timestamptz;

create function public.edit_chat_message(
  p_message_id uuid,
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
  v_msg public.chat_messages;
  v_kind text;
  v_reply_id uuid;
begin
  -- La sécurité par ligne limite la lecture à ses propres messages.
  select * into v_msg from public.chat_messages where id = p_message_id;
  if not found then
    raise exception 'Message introuvable.' using errcode = 'P0002';
  end if;

  -- Verrou de la discussion : un envoi ou une autre modification en même temps attend son tour.
  select kind into v_kind from public.chats where id = v_msg.chat_id for update;
  if not found then
    raise exception 'Discussion introuvable.' using errcode = 'P0002';
  end if;

  -- Seul un message écrit par Antoine (pas un rapport ni un événement automatique), dans une discussion libre ou le Master.
  if v_msg.role <> 'user' or v_msg.kind <> 'text' or v_kind not in ('free', 'master') then
    raise exception 'Ce message ne peut pas être modifié.' using errcode = '42501';
  end if;

  if exists (
    select 1 from public.chat_messages
    where chat_id = v_msg.chat_id and status in ('pending', 'running', 'cancel_requested')
  ) then
    raise exception 'Une réponse est déjà en cours dans cette discussion.' using errcode = '55000';
  end if;

  -- Les pièces jointes restent : le texte peut alors être vide.
  if coalesce(btrim(p_content), '') = '' and jsonb_array_length(v_msg.attachments) = 0 then
    raise exception 'Message vide.' using errcode = '22023';
  end if;

  update public.chat_messages
    set content = coalesce(p_content, ''), edited_at = now()
    where id = v_msg.id;

  -- Tout ce qui est venu après (date de création, puis identifiant à date égale).
  delete from public.chat_messages
    where chat_id = v_msg.chat_id
      and (created_at, id) > (v_msg.created_at, v_msg.id);

  update public.chats
    set engine_id = p_engine_id, profile_id = p_profile_id, model = p_model, sessions = '{}'::jsonb
    where id = v_msg.chat_id;

  insert into public.chat_messages (chat_id, role, status, engine_id, profile_id, model)
    values (v_msg.chat_id, 'assistant', 'pending', p_engine_id, p_profile_id, p_model)
    returning id into v_reply_id;
  return v_reply_id;
end;
$$;

revoke all on function public.edit_chat_message(uuid, text, uuid, text, text) from public, anon;
grant execute on function public.edit_chat_message(uuid, text, uuid, text, text) to authenticated;
