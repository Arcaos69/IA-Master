-- Connecteurs OAuth (Claude.ai, Claude Code, Gemini CLI) : limiter leur jeton dans la base elle-même.
-- Les fonctions Edge le refusaient déjà (sauf « mcp »), mais il restait accepté par l'API de la base avec tous les droits
-- du compte : discussions, moteur, clés, et surtout create_engine_pairing(), qui permettait d'obtenir une session complète.
-- Restent ouverts : projets, tâches, exécutions et notes, utilisés par la fonction « mcp » (sans suppression ni lancement
-- de chantier). Aucune donnée n'est modifiée.

/** Vrai pour un jeton émis à un client OAuth : il porte une claim client_id, absente d'une session normale. */
create function public.is_oauth_client()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'client_id', '') <> '';
$$;

grant execute on function public.is_oauth_client() to authenticated, service_role;

-- Tables fermées aux connecteurs.
do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'provider_accounts', 'engines', 'chats', 'chat_messages', 'engine_commands', 'engine_pairings', 'ai_choices',
    'reprises_programmees', 'quota_readings', 'push_subscriptions', 'fcm_tokens', 'notification_prefs', 'github_connections'
  ] loop
    execute format(
      'create policy "fermé aux connecteurs" on public.%I as restrictive for all to authenticated
         using (not public.is_oauth_client()) with check (not public.is_oauth_client())', v_table);
  end loop;
  -- Tables de « mcp » : lecture et écriture, jamais de suppression.
  foreach v_table in array array['projects', 'tasks', 'runs', 'notes'] loop
    execute format(
      'create policy "pas de suppression par un connecteur" on public.%I as restrictive for delete to authenticated
         using (not public.is_oauth_client())', v_table);
  end loop;
  if exists (select 1 from pg_tables where schemaname = 'storage' and tablename = 'objects') then
    execute $p$
      create policy "pièces jointes : fermées aux connecteurs" on storage.objects
        as restrictive for all to authenticated
        using (bucket_id <> 'pieces-jointes' or not public.is_oauth_client())
        with check (bucket_id <> 'pieces-jointes' or not public.is_oauth_client())
    $p$;
  end if;
end;
$$;

-- Les fonctions « security definer » passent outre les règles ci-dessus : un déclencheur refuse aussi leurs écritures.
create function public.refuse_oauth_client()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if public.is_oauth_client() then
    raise exception 'Cet accès n’est pas autorisé pour cette application.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function public.refuse_oauth_client() from public, anon, authenticated;

create trigger engine_pairings_refuse_connecteur before insert or update or delete on public.engine_pairings
  for each row execute function public.refuse_oauth_client();
create trigger push_subscriptions_refuse_connecteur before insert or update or delete on public.push_subscriptions
  for each row execute function public.refuse_oauth_client();
create trigger fcm_tokens_refuse_connecteur before insert or update or delete on public.fcm_tokens
  for each row execute function public.refuse_oauth_client();
create trigger provider_accounts_refuse_connecteur before insert or update or delete on public.provider_accounts
  for each row execute function public.refuse_oauth_client();

-- Un connecteur écrit des tâches, mais ne lance ni ne pilote un chantier (ce serait exécuter du code sur le moteur).
create function public.tasks_refuse_chantier_connecteur()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_ref public.tasks;
begin
  if not public.is_oauth_client() then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    v_ref := old;
  else
    v_ref.run_state := 'draft';
    v_ref.prompt := '';
    v_ref.attempt := 0;
    v_ref.branch := '';
    v_ref.pr_url := '';
    v_ref.attention := '';
    v_ref.last_report := '';
  end if;
  if (new.run_state, new.prompt, new.attempt, new.branch, new.pr_number, new.pr_url, new.worker_chat_id,
      new.attention, new.last_report, new.engine_id, new.queued_at, new.depends_on, new.paused_at)
     is distinct from
     (v_ref.run_state, v_ref.prompt, v_ref.attempt, v_ref.branch, v_ref.pr_number, v_ref.pr_url, v_ref.worker_chat_id,
      v_ref.attention, v_ref.last_report, v_ref.engine_id, v_ref.queued_at, v_ref.depends_on, v_ref.paused_at) then
    raise exception 'Cet accès ne peut pas piloter un chantier.' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.tasks_refuse_chantier_connecteur() from public, anon, authenticated;

create trigger tasks_refuse_chantier_connecteur before insert or update on public.tasks
  for each row execute function public.tasks_refuse_chantier_connecteur();

create function public.projects_refuse_fusion_connecteur()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if public.is_oauth_client() and new.auto_merge is distinct from old.auto_merge then
    raise exception 'Cet accès ne peut pas changer la fusion automatique.' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.projects_refuse_fusion_connecteur() from public, anon, authenticated;

create trigger projects_refuse_fusion_connecteur before update of auto_merge on public.projects
  for each row execute function public.projects_refuse_fusion_connecteur();
