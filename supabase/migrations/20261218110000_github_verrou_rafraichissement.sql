-- GitHub : un seul rafraîchissement du jeton à la fois par utilisateur.
--
-- Le jeton de rafraîchissement ne sert QU'UNE fois. Plusieurs appels simultanés (moteur, préparation du code, app) qui
-- trouvaient le jeton expiré le rafraîchissaient tous avec le même jeton de rafraîchissement : le premier réussissait,
-- les autres recevaient « bad_refresh_token » et déclaraient « reconnecte GitHub ». Désormais celui qui veut rafraîchir
-- réserve d'abord un verrou court (refreshing_until) ; les autres attendent puis relisent le jeton neuf.

alter table public.github_connections add column refreshing_until timestamptz;

/**
 * Réserve le rafraîchissement pour p_hold_s secondes : vrai pour UN seul appel (mise à jour conditionnelle), faux si un
 * autre rafraîchit déjà (verrou encore valide). Le verrou expire seul : un appel interrompu ne bloque jamais plus longtemps.
 */
create function public.claim_github_refresh(p_owner uuid, p_hold_s integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  update public.github_connections
    set refreshing_until = now() + make_interval(secs => greatest(1, least(coalesce(p_hold_s, 15), 60)))
    where owner_id = p_owner
      and (refreshing_until is null or refreshing_until <= now());
  get diagnostics v_n = row_count;
  return v_n > 0;
end;
$$;

revoke all on function public.claim_github_refresh(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_github_refresh(uuid, integer) to service_role;

/** Rend le verrou (rafraîchissement échoué) pour que le suivant n'attende pas l'expiration. */
create function public.release_github_refresh(p_owner uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.github_connections set refreshing_until = null where owner_id = p_owner;
$$;

revoke all on function public.release_github_refresh(uuid) from public, anon, authenticated;
grant execute on function public.release_github_refresh(uuid) to service_role;

-- update_github_token (même signature) rend aussi le verrou, dans la même transaction que le nouveau jeton.
create or replace function public.update_github_token(p_owner uuid, p_token text, p_refresh text, p_expires_at timestamptz)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old public.github_connections%rowtype;
  v_refresh uuid;
begin
  if p_token is null or char_length(p_token) < 10 then
    raise exception 'jeton GitHub invalide' using errcode = '22023';
  end if;
  select * into v_old from public.github_connections where owner_id = p_owner for update;
  if not found then
    return false;
  end if;
  perform vault.update_secret(v_old.secret_id, p_token);
  v_refresh := v_old.refresh_secret_id;
  if p_refresh is not null then
    if v_refresh is null then
      v_refresh := vault.create_secret(p_refresh, 'github_refresh_' || p_owner::text);
    else
      perform vault.update_secret(v_refresh, p_refresh);
    end if;
  end if;
  update public.github_connections
    set refresh_secret_id = v_refresh, expires_at = p_expires_at, refreshing_until = null
    where owner_id = p_owner;
  return true;
end;
$$;
