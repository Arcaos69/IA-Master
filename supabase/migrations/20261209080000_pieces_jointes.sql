-- Pièces jointes des discussions : photos, PDF et textes envoyés aux IA.
-- Les fichiers sont rangés dans un espace privé (« pieces-jointes »), dans un dossier par
-- personne : <id du compte>/<id de la discussion>/<fichier>. Seul le propriétaire (l'app et
-- son moteur, connectés à son compte) peut les lire, les déposer ou les supprimer.

alter table public.chat_messages
  add column attachments jsonb not null default '[]'::jsonb;

-- Forme attendue : [{ "path", "name", "type", "size" }, …], 10 fichiers au plus, 20 Mo chacun.
create function public.valid_attachments(p_attachments jsonb, p_owner uuid, p_chat_id uuid)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select jsonb_typeof(p_attachments) = 'array'
    and jsonb_array_length(p_attachments) <= 10
    and not exists (
      select 1 from jsonb_array_elements(p_attachments) a
      where jsonb_typeof(a) <> 'object'
         or jsonb_typeof(a -> 'path') <> 'string'
         or jsonb_typeof(a -> 'name') <> 'string'
         or jsonb_typeof(a -> 'type') <> 'string'
         or jsonb_typeof(a -> 'size') <> 'number'
         or left(a ->> 'path', 74) <> p_owner::text || '/' || p_chat_id::text || '/'
         or (a ->> 'path') like '%..%'
         or length(a ->> 'path') > 400
         or length(a ->> 'name') not between 1 and 200
         or length(a ->> 'type') > 120
         or (a ->> 'size')::numeric not between 0 and 20971520
    );
$$;

alter table public.chat_messages
  add constraint attachments_valides
  check (public.valid_attachments(attachments, owner_id, chat_id));

-- Envoi d'un message avec pièces jointes (le texte peut alors être vide).
drop function public.send_chat_message(uuid, text, uuid, text, text);

create function public.send_chat_message(
  p_chat_id uuid,
  p_content text,
  p_engine_id uuid,
  p_profile_id text,
  p_model text,
  p_attachments jsonb default '[]'::jsonb
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_reply_id uuid;
  v_attachments jsonb := coalesce(p_attachments, '[]'::jsonb);
begin
  if coalesce(btrim(p_content), '') = ''
     and (jsonb_typeof(v_attachments) <> 'array' or jsonb_array_length(v_attachments) = 0) then
    raise exception 'Message vide.' using errcode = '22023';
  end if;
  if not public.valid_attachments(v_attachments, (select auth.uid()), p_chat_id) then
    raise exception 'Pièces jointes invalides (10 fichiers de 20 Mo au plus).' using errcode = '22023';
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

  insert into public.chat_messages (chat_id, role, content, status, attachments)
    values (p_chat_id, 'user', coalesce(p_content, ''), 'done', v_attachments);
  insert into public.chat_messages (chat_id, role, status, engine_id, profile_id, model)
    values (p_chat_id, 'assistant', 'pending', p_engine_id, p_profile_id, p_model)
    returning id into v_reply_id;
  return v_reply_id;
end;
$$;

revoke all on function public.send_chat_message(uuid, text, uuid, text, text, jsonb) from public, anon;
grant execute on function public.send_chat_message(uuid, text, uuid, text, text, jsonb) to authenticated;
revoke all on function public.valid_attachments(jsonb, uuid, uuid) from public, anon;
grant execute on function public.valid_attachments(jsonb, uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Espace de stockage privé et ses règles (absent de la base de test locale).
-- ---------------------------------------------------------------------------

do $$
begin
  if exists (select 1 from pg_tables where schemaname = 'storage' and tablename = 'buckets') then
    insert into storage.buckets (id, name, public, file_size_limit)
      values ('pieces-jointes', 'pieces-jointes', false, 20971520)
      on conflict (id) do update set public = false, file_size_limit = 20971520;
  end if;
  if exists (select 1 from pg_tables where schemaname = 'storage' and tablename = 'objects') then
    execute $p$
      create policy "pièces jointes : lecture par le propriétaire" on storage.objects
        for select to authenticated
        using (bucket_id = 'pieces-jointes' and (storage.foldername(name))[1] = (select auth.uid())::text)
    $p$;
    execute $p$
      create policy "pièces jointes : dépôt par le propriétaire" on storage.objects
        for insert to authenticated
        with check (bucket_id = 'pieces-jointes' and (storage.foldername(name))[1] = (select auth.uid())::text)
    $p$;
    execute $p$
      create policy "pièces jointes : suppression par le propriétaire" on storage.objects
        for delete to authenticated
        using (bucket_id = 'pieces-jointes' and (storage.foldername(name))[1] = (select auth.uid())::text)
    $p$;
  end if;
end;
$$;
