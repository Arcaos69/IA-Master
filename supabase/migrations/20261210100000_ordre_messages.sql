-- Ordre des messages : la question d'Antoine toujours avant la réponse.
--
-- send_chat_message crée la question et la réponse en attente dans la même transaction. Leur created_at valait now(),
-- l'heure de DÉBUT de la transaction : les deux avaient exactement la même date, et l'app (triée par date) affichait
-- parfois la réponse au-dessus de la question.
--
-- Désormais, chaque nouveau message d'une discussion reçoit l'heure réelle d'insertion (clock_timestamp), et au moins une
-- microseconde de plus que le dernier message de la discussion : l'ordre d'insertion est l'ordre d'affichage.

create function public.chat_messages_ordre()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_last timestamptz;
begin
  select max(created_at) into v_last from public.chat_messages where chat_id = new.chat_id;
  -- greatest ignore les valeurs nulles (premier message de la discussion).
  new.created_at := greatest(new.created_at, clock_timestamp(), v_last + interval '1 microsecond');
  return new;
end;
$$;

create trigger chat_messages_ordre before insert on public.chat_messages
  for each row execute function public.chat_messages_ordre();

-- Anciens messages : une réponse née à la même date que la question passe une microseconde après elle.
-- (updated_at n'est pas touché : la date de dernière modification reste la vraie.)
alter table public.chat_messages disable trigger chat_messages_updated_at;
update public.chat_messages a
  set created_at = a.created_at + interval '1 microsecond'
  where a.role = 'assistant'
    and exists (
      select 1 from public.chat_messages u
      where u.chat_id = a.chat_id and u.role = 'user' and u.created_at = a.created_at
    );
alter table public.chat_messages enable trigger chat_messages_updated_at;
