-- Reconnaissance améliorée : l'app Android dépose la voix dictée dans un espace privé (« transcriptions ») et crée une
-- demande ; le moteur la transcrit (Whisper chez Groq), renvoie le texte et efface l'audio. L'app efface la demande
-- dès le texte lu, le moteur les restes de plus d'une heure. La clé Groq n'apparaît jamais dans la base.

create table public.transcription_requests (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  engine_id uuid not null,
  -- <id du compte>/<fichier>.wav
  audio_path text not null check (
    char_length(audio_path) <= 200 and audio_path not like '%..%' and audio_path like '%.wav'
  ),
  status text not null default 'pending' check (status in ('pending', 'running', 'done', 'error', 'cancelled')),
  text text check (text is null or char_length(text) <= 20000),
  error_code text check (error_code in ('no_key', 'bad_key', 'too_large', 'rate_limit', 'timeout', 'failed')),
  retry_after integer check (retry_after between 0 and 86400),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (starts_with(audio_path, owner_id::text || '/')),
  foreign key (engine_id, owner_id) references public.engines (id, owner_id) on delete cascade
);

create index transcription_requests_engine_idx on public.transcription_requests (engine_id, status, created_at);

create trigger transcription_requests_updated_at before update on public.transcription_requests
  for each row execute function public.set_updated_at();

alter table public.transcription_requests enable row level security;
create policy "propriétaire uniquement" on public.transcription_requests
  for all to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "demande neuve : en attente et sans texte" on public.transcription_requests
  as restrictive for insert to authenticated with check (status = 'pending' and text is null);
create policy "fermé aux connecteurs" on public.transcription_requests
  as restrictive for all to authenticated
  using (not public.is_oauth_client()) with check (not public.is_oauth_client());
grant select, insert, update, delete on public.transcription_requests to authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.transcription_requests;
  end if;
end;
$$;

-- Espace de stockage privé : mêmes règles de propriété que les pièces jointes.
do $$
begin
  if exists (select 1 from pg_tables where schemaname = 'storage' and tablename = 'buckets') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
      values ('transcriptions', 'transcriptions', false, 10485760, array['audio/wav'])
      on conflict (id) do update
        set public = false, file_size_limit = 10485760, allowed_mime_types = array['audio/wav'];
  end if;
  if exists (select 1 from pg_tables where schemaname = 'storage' and tablename = 'objects') then
    execute $p$
      create policy "transcriptions : lecture par le propriétaire" on storage.objects
        for select to authenticated
        using (bucket_id = 'transcriptions' and (storage.foldername(name))[1] = (select auth.uid())::text)
    $p$;
    execute $p$
      create policy "transcriptions : dépôt par le propriétaire" on storage.objects
        for insert to authenticated
        with check (bucket_id = 'transcriptions' and (storage.foldername(name))[1] = (select auth.uid())::text)
    $p$;
    execute $p$
      create policy "transcriptions : suppression par le propriétaire" on storage.objects
        for delete to authenticated
        using (bucket_id = 'transcriptions' and (storage.foldername(name))[1] = (select auth.uid())::text)
    $p$;
    execute $p$
      create policy "transcriptions : fermées aux connecteurs" on storage.objects
        as restrictive for all to authenticated
        using (bucket_id <> 'transcriptions' or not public.is_oauth_client())
        with check (bucket_id <> 'transcriptions' or not public.is_oauth_client())
    $p$;
  end if;
end;
$$;
