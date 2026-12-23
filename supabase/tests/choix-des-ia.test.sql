-- Choix des IA : une ligne par utilisateur, propriétaire rempli par la base, isolation entre utilisateurs, valeurs refusées.
\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-0000000000e1'), ('00000000-0000-0000-0000-0000000000e2');

-- Utilisateur A : choisit Claude Sonnet pour son Master et Claude Opus pour ses chantiers.
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e1';
insert into public.ai_choices (master_tool, master_profile_id, master_model, worker_tool, worker_profile_id, worker_model)
  values ('claude', 'claude-2', 'sonnet', 'claude', 'claude-1', 'opus');

do $$
declare v_row public.ai_choices; v_n int;
begin
  select * into v_row from public.ai_choices;
  assert v_row.owner_id = '00000000-0000-0000-0000-0000000000e1', 'propriétaire rempli par la base';
  assert v_row.master_model = 'sonnet' and v_row.worker_model = 'opus', 'choix enregistrés';
  assert v_row.updated_at is not null, 'date remplie';

  -- Une seule ligne par utilisateur.
  begin
    insert into public.ai_choices (master_tool) values ('groq');
    raise exception 'une deuxième ligne aurait dû être refusée';
  exception when unique_violation then null;
  end;

  -- Tout est facultatif : on revient au réglage par défaut en remettant null.
  update public.ai_choices set master_tool = null, master_profile_id = null, master_model = null,
    worker_tool = null, worker_profile_id = null, worker_model = null;
  get diagnostics v_n = row_count; assert v_n = 1, 'ligne mise à jour';
  select * into v_row from public.ai_choices;
  assert v_row.master_tool is null and v_row.worker_model is null, 'retour au réglage par défaut';

  -- Gemini, Groq et OpenRouter sont enregistrables (le conseil ne bloque pas).
  update public.ai_choices set master_tool = 'antigravity', worker_tool = 'groq';
  update public.ai_choices set master_tool = 'openrouter';

  -- Valeurs impossibles refusées.
  begin
    update public.ai_choices set master_tool = 'chatgpt';
    raise exception 'un outil inconnu aurait dû être refusé';
  exception when check_violation then null;
  end;
  begin
    update public.ai_choices set worker_model = '';
    raise exception 'un modèle vide aurait dû être refusé';
  exception when check_violation then null;
  end;

  -- Mode focus : pas de focus par défaut, écriture d'un compte et d'une date de fin sans toucher aux autres colonnes.
  assert v_row.focus_profile_id is null and v_row.focus_until is null, 'pas de focus par défaut';
  update public.ai_choices set focus_profile_id = 'claude-1', focus_until = '2026-12-20 08:00:00+00';
  select * into v_row from public.ai_choices;
  assert v_row.focus_profile_id = 'claude-1', 'focus enregistré';
  assert v_row.focus_until = '2026-12-20 08:00:00+00'::timestamptz, 'fin du focus enregistrée';
  assert v_row.master_tool = 'openrouter' and v_row.worker_tool = 'groq', 'le focus ne touche pas les autres choix';
  -- Un focus sans date de fin est permis ; un compte vide est refusé.
  update public.ai_choices set focus_until = null;
  assert (select focus_until from public.ai_choices) is null, 'focus sans date de fin';
  begin
    update public.ai_choices set focus_profile_id = '';
    raise exception 'un compte de focus vide aurait dû être refusé';
  exception when check_violation then null;
  end;
  -- Arrêter le focus : les deux colonnes reviennent à null.
  update public.ai_choices set focus_profile_id = 'claude-1', focus_until = now() + interval '1 day';
  update public.ai_choices set focus_profile_id = null, focus_until = null;
  select * into v_row from public.ai_choices;
  assert v_row.focus_profile_id is null and v_row.focus_until is null, 'focus arrêté';
  assert v_row.master_tool = 'openrouter', 'arrêter le focus garde les autres choix';
  update public.ai_choices set focus_profile_id = 'claude-2';

  -- Mode Urgence : activer arrête le focus dans la même écriture, et inversement.
  assert not (select urgence_active from public.ai_choices), 'pas d''urgence par défaut';
  assert (select urgence_until from public.ai_choices) is null, 'pas de fin d''urgence par défaut';
  update public.ai_choices set urgence_active = true, urgence_until = '2026-12-24 08:00:00+00';
  select * into v_row from public.ai_choices;
  assert v_row.urgence_active and v_row.urgence_until = '2026-12-24 08:00:00+00'::timestamptz, 'urgence enregistrée';
  assert v_row.focus_profile_id is null and v_row.focus_until is null, 'activer l''urgence arrête le focus';
  assert v_row.master_tool = 'openrouter' and v_row.worker_tool = 'groq', 'l''urgence ne touche pas les autres choix';
  -- Changer un autre choix garde l'urgence.
  update public.ai_choices set worker_tool = 'groq';
  assert (select urgence_active from public.ai_choices), 'urgence gardée';
  -- Sans date de fin.
  update public.ai_choices set urgence_until = null;
  assert (select urgence_active from public.ai_choices), 'urgence sans date de fin';
  -- Un nouveau focus arrête l'urgence.
  update public.ai_choices set focus_profile_id = 'claude-1', focus_until = null;
  select * into v_row from public.ai_choices;
  assert v_row.focus_profile_id = 'claude-1', 'focus repris';
  assert not v_row.urgence_active and v_row.urgence_until is null, 'activer le focus arrête l''urgence';
  -- Arrêter l'urgence.
  update public.ai_choices set urgence_active = true, urgence_until = now() + interval '5 hours';
  update public.ai_choices set urgence_active = false, urgence_until = null;
  select * into v_row from public.ai_choices;
  assert not v_row.urgence_active and v_row.urgence_until is null, 'urgence arrêtée';
  assert v_row.master_tool = 'openrouter', 'arrêter l''urgence garde les autres choix';
  -- L'écriture de l'appli (upsert) applique la même exclusion.
  update public.ai_choices set focus_profile_id = 'claude-1';
  insert into public.ai_choices (urgence_active, urgence_until, focus_profile_id, focus_until)
    values (true, null, null, null)
    on conflict (owner_id) do update set urgence_active = excluded.urgence_active, urgence_until = excluded.urgence_until,
      focus_profile_id = excluded.focus_profile_id, focus_until = excluded.focus_until;
  select * into v_row from public.ai_choices;
  assert v_row.urgence_active and v_row.focus_profile_id is null, 'upsert : urgence active, focus arrêté';
  -- Laisser A avec une urgence active pour vérifier les droits de B.
  update public.ai_choices set urgence_until = '2026-12-24 08:00:00+00';

  -- L'API ne supprime jamais la ligne.
  begin
    delete from public.ai_choices;
    raise exception 'la suppression aurait dû être refusée';
  exception when insufficient_privilege then null;
  end;
end;
$$;

-- Utilisateur B : ne voit rien, ne peut rien changer chez A, a sa propre ligne.
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e2';
do $$
declare v_n int;
begin
  select count(*) into v_n from public.ai_choices; assert v_n = 0, 'choix de A invisibles pour B';
  update public.ai_choices set master_tool = 'groq';
  get diagnostics v_n = row_count; assert v_n = 0, 'choix de A non modifiables par B';
  update public.ai_choices set urgence_active = false, urgence_until = null;
  get diagnostics v_n = row_count; assert v_n = 0, 'urgence de A non arrêtable par B';
  begin
    insert into public.ai_choices (owner_id, urgence_active) values ('00000000-0000-0000-0000-0000000000e1', true);
    raise exception 'activer l''urgence au nom de A aurait dû être refusé';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.ai_choices (owner_id, master_tool) values ('00000000-0000-0000-0000-0000000000e1', 'groq');
    raise exception 'écrire au nom de A aurait dû être refusé';
  exception when insufficient_privilege then null;
  end;
  insert into public.ai_choices (master_tool) values ('antigravity');
  select count(*) into v_n from public.ai_choices; assert v_n = 1, 'B voit seulement sa ligne';
  assert (select owner_id from public.ai_choices) = '00000000-0000-0000-0000-0000000000e2', 'ligne de B à B';
  assert (select focus_profile_id from public.ai_choices) is null, 'le focus de A est invisible pour B';
end;
$$;

-- A retrouve toujours sa ligne intacte.
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e1';
do $$
begin
  assert (select count(*) from public.ai_choices) = 1, 'A ne voit que sa ligne';
  assert (select master_tool from public.ai_choices) = 'openrouter', 'ligne de A inchangée par B';
  assert (select urgence_active from public.ai_choices), 'urgence de A inchangée par B';
  assert (select urgence_until from public.ai_choices) = '2026-12-24 08:00:00+00'::timestamptz, 'fin d''urgence de A inchangée';
  assert (select focus_profile_id from public.ai_choices) is null, 'focus de A toujours arrêté';
end;
$$;

-- Sans connexion (anon) : aucun accès.
reset role;
set local role anon;
do $$
begin
  begin
    perform count(*) from public.ai_choices;
    raise exception 'anon ne doit rien lire';
  exception when insufficient_privilege then null;
  end;
end;
$$;

-- Supprimer l'utilisateur supprime son choix.
reset role;
do $$
begin
  delete from auth.users where id = '00000000-0000-0000-0000-0000000000e1';
  assert (select count(*) from public.ai_choices) = 1, 'le choix de A part avec son compte, celui de B reste';
end;
$$;
rollback;
