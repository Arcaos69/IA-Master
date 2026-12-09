-- Quotas : mesures des limites d'abonnement (droits, unicité, mise à jour par le moteur) et message d'information.
\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-0000000000e1'), ('00000000-0000-0000-0000-0000000000e2');

-- Antoine (compte A) : un moteur, une discussion avec une réponse en cours.
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e1';
insert into public.engines (id, name) values ('00000000-0000-0000-0000-0000000000f1', 'Serveur A');
insert into public.chats (id) values ('00000000-0000-0000-0000-0000000000c1');
insert into public.chat_messages (id, chat_id, role, status, profile_id)
  values ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000c1', 'assistant', 'running', 'claude-1');

-- Le moteur enregistre ses mesures par « upsert » : une ligne par compte et par fenêtre.
insert into public.quota_readings (engine_id, profile_id, tool, "window", label, status, used_pct, resets_at)
  values ('00000000-0000-0000-0000-0000000000f1', 'claude-1', 'claude', 'five_hour', '5 heures', 'allowed_warning', 82.5, '2026-12-10 11:00+00'),
         ('00000000-0000-0000-0000-0000000000f1', 'claude-1', 'claude', 'seven_day', '7 jours', 'allowed', null, null),
         ('00000000-0000-0000-0000-0000000000f1', 'antigravity', 'antigravity', 'gemini:gemini-pro:week', 'Gemini Pro · semaine', null, 40, null);

do $$
declare v_row public.quota_readings; v_n int; v_first timestamptz;
begin
  select * into v_row from public.quota_readings where profile_id = 'claude-1' and "window" = 'five_hour';
  assert v_row.owner_id = '00000000-0000-0000-0000-0000000000e1', 'propriétaire rempli par la session';
  assert v_row.source = 'officiel', 'source par défaut';
  assert v_row.used_pct = 82.5 and v_row.status = 'allowed_warning', 'mesure enregistrée';
  v_first := v_row.measured_at;

  -- Même compte, même fenêtre : la mesure la plus récente remplace la précédente (pas de doublon).
  insert into public.quota_readings (engine_id, profile_id, tool, "window", label, status, used_pct, resets_at, measured_at)
    values ('00000000-0000-0000-0000-0000000000f1', 'claude-1', 'claude', 'five_hour', '5 heures', 'rejected', 100, '2026-12-10 12:00+00', v_first + interval '1 minute')
    on conflict (owner_id, profile_id, "window") do update
      set status = excluded.status, used_pct = excluded.used_pct, resets_at = excluded.resets_at,
          label = excluded.label, measured_at = excluded.measured_at, engine_id = excluded.engine_id;
  select count(*) into v_n from public.quota_readings where profile_id = 'claude-1' and "window" = 'five_hour';
  assert v_n = 1, 'une seule ligne par compte et par fenêtre';
  select * into v_row from public.quota_readings where profile_id = 'claude-1' and "window" = 'five_hour';
  assert v_row.status = 'rejected' and v_row.used_pct = 100 and v_row.measured_at > v_first, 'mesure remplacée';

  -- Un deuxième compte a ses propres fenêtres.
  insert into public.quota_readings (engine_id, profile_id, tool, "window", label)
    values ('00000000-0000-0000-0000-0000000000f1', 'claude-2', 'claude', 'five_hour', '5 heures');

  -- Doublon pur et simple : refusé par l'unicité.
  begin
    insert into public.quota_readings (engine_id, profile_id, tool, "window", label)
      values ('00000000-0000-0000-0000-0000000000f1', 'claude-1', 'claude', 'five_hour', '5 heures');
    raise exception 'le doublon aurait dû être refusé';
  exception when unique_violation then null;
  end;

  -- Valeurs impossibles refusées.
  begin
    insert into public.quota_readings (engine_id, profile_id, tool, "window", label, used_pct)
      values ('00000000-0000-0000-0000-0000000000f1', 'claude-1', 'claude', 'seven_day_opus', '7 jours · Opus', 120);
    raise exception 'un pourcentage de 120 aurait dû être refusé';
  exception when check_violation then null;
  end;
  begin
    insert into public.quota_readings (engine_id, profile_id, tool, "window", label, status)
      values ('00000000-0000-0000-0000-0000000000f1', 'claude-1', 'claude', 'seven_day_opus', '7 jours · Opus', 'presque');
    raise exception 'un état inconnu aurait dû être refusé';
  exception when check_violation then null;
  end;
  begin
    insert into public.quota_readings (engine_id, profile_id, tool, "window", label)
      values ('00000000-0000-0000-0000-0000000000f1', 'gpt-1', 'openai', 'five_hour', '5 heures');
    raise exception 'un outil inconnu aurait dû être refusé';
  exception when check_violation then null;
  end;

  -- Le moteur doit être l'un des moteurs d'Antoine.
  begin
    insert into public.quota_readings (engine_id, profile_id, tool, "window", label)
      values ('00000000-0000-0000-0000-0000000000f9', 'claude-1', 'claude', 'seven_day_sonnet', '7 jours · Sonnet');
    raise exception 'un moteur inconnu aurait dû être refusé';
  exception when foreign_key_violation then null;
  end;

  -- L'API ne supprime jamais de mesure.
  begin
    delete from public.quota_readings;
    raise exception 'la suppression aurait dû être refusée';
  exception when insufficient_privilege then null;
  end;

  -- Message d'information sous une réponse (bascule de compte Claude).
  update public.chat_messages
    set profile_id = 'claude-2', notice = 'Limite atteinte sur Claude 1 : réponse faite avec Claude 2.'
    where id = '00000000-0000-0000-0000-0000000000d1';
  assert (select notice from public.chat_messages where id = '00000000-0000-0000-0000-0000000000d1') like 'Limite atteinte sur Claude 1%',
    'notice enregistrée';
end;
$$;

-- L'autre utilisateur ne voit rien et ne peut rien écrire chez A.
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e2';
do $$
declare v_n int;
begin
  select count(*) into v_n from public.quota_readings; assert v_n = 0, 'mesures invisibles pour un autre';
  update public.quota_readings set used_pct = 0;
  get diagnostics v_n = row_count; assert v_n = 0, 'mesures de A non modifiables par B';
  begin
    insert into public.quota_readings (owner_id, engine_id, profile_id, tool, "window", label)
      values ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000f1', 'claude-1', 'claude', 'faux', 'Faux');
    raise exception 'écrire au nom de A aurait dû être refusé';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.quota_readings (engine_id, profile_id, tool, "window", label)
      values ('00000000-0000-0000-0000-0000000000f1', 'claude-1', 'claude', 'faux', 'Faux');
    raise exception 'utiliser le moteur de A aurait dû être refusé';
  exception when foreign_key_violation then null;
  end;
  select count(*) into v_n from public.chat_messages where notice is not null; assert v_n = 0, 'notices invisibles pour un autre';
end;
$$;

-- Sans connexion (anon) : aucun accès.
reset role;
set local role anon;
do $$
begin
  begin
    perform count(*) from public.quota_readings;
    raise exception 'anon ne doit rien lire';
  exception when insufficient_privilege then null;
  end;
end;
$$;

-- Hors API : les mesures suivent leur moteur et sont publiées en temps réel pour l'écran.
reset role;
do $$
begin
  assert exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'quota_readings'), 'publiée en temps réel';
  delete from public.engines where id = '00000000-0000-0000-0000-0000000000f1';
  assert (select count(*) from public.quota_readings) = 0, 'mesures supprimées avec leur moteur';
end;
$$;
rollback;
