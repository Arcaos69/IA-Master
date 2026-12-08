-- Suivi de l'installation d'un serveur avant qu'il soit relié : le serveur envoie ses étapes et
-- ses erreurs avec son code d'appairage (fonction engine-pair), l'app les affiche dans Réglages.
alter table public.engine_pairings
  add column last_report text check (last_report is null or char_length(last_report) <= 4000),
  add column reported_at timestamptz;

/** Réservé à la fonction engine-pair : enregistre le dernier message d'installation d'un script. */
create function public.record_engine_report(p_code text, p_report text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  update public.engine_pairings
    set last_report = left(p_report, 4000), reported_at = now()
    where code_hash = encode(extensions.digest(p_code, 'sha256'), 'hex')
      and expires_at > now();
  get diagnostics v_n = row_count;
  return v_n > 0;
end;
$$;

revoke all on function public.record_engine_report(text, text) from public, anon, authenticated;
grant execute on function public.record_engine_report(text, text) to service_role;
