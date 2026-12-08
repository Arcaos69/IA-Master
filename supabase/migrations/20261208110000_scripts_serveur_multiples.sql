-- Créer un nouveau script n'invalide plus les précédents : un serveur déjà créé avec un ancien
-- script doit pouvoir se relier. Dès qu'un code sert, les autres codes inutilisés sont effacés.
-- Annuler un script partagé par erreur devient une action explicite (revoke_engine_pairings).

create or replace function public.create_engine_pairing()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_code text;
begin
  if v_uid is null then
    raise exception 'Connexion requise.' using errcode = '42501';
  end if;
  delete from public.engine_pairings where owner_id = v_uid and (expires_at <= now() or used_at is not null);
  v_code := encode(extensions.gen_random_bytes(24), 'hex');
  insert into public.engine_pairings (owner_id, code_hash)
    values (v_uid, encode(extensions.digest(v_code, 'sha256'), 'hex'));
  return v_code;
end;
$$;

create or replace function public.consume_engine_pairing(p_code text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
begin
  update public.engine_pairings
    set used_at = now()
    where code_hash = encode(extensions.digest(p_code, 'sha256'), 'hex')
      and used_at is null
      and expires_at > now()
    returning owner_id into v_owner;
  if v_owner is not null then
    delete from public.engine_pairings where owner_id = v_owner and used_at is null;
  end if;
  return v_owner;
end;
$$;

revoke all on function public.consume_engine_pairing(text) from public, anon, authenticated;
grant execute on function public.consume_engine_pairing(text) to service_role;

/** Annule tous les scripts pas encore utilisés (script partagé par erreur). Renvoie leur nombre. */
create function public.revoke_engine_pairings()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  if auth.uid() is null then
    raise exception 'Connexion requise.' using errcode = '42501';
  end if;
  delete from public.engine_pairings where owner_id = auth.uid() and used_at is null;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

revoke all on function public.revoke_engine_pairings() from public, anon;
grant execute on function public.revoke_engine_pairings() to authenticated;
