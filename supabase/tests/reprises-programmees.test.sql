-- Reprises programmées : droits, une seule reprise à faire par discussion, états, isolation entre utilisateurs.
\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-0000000000e1'), ('00000000-0000-0000-0000-0000000000e2');

-- Antoine (compte A) : un moteur, un projet avec un chantier, deux discussions.
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e1';
insert into public.engines (id, name) values ('00000000-0000-0000-0000-0000000000f1', 'Serveur A');
insert into public.projects (id, name, repo_url) values ('00000000-0000-0000-0000-00000000a001', 'Site', 'https://github.com/a/b');
insert into public.tasks (id, project_id, title) values ('00000000-0000-0000-0000-00000000b001', '00000000-0000-0000-0000-00000000a001', 'Connexion');
insert into public.chats (id) values ('00000000-0000-0000-0000-0000000000c1'), ('00000000-0000-0000-0000-0000000000c2');

insert into public.reprises_programmees (id, engine_id, chat_id, task_id, profile_id, prevue_a, raison)
  values ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000c1',
          '00000000-0000-0000-0000-00000000b001', 'claude-1', '2026-12-10 13:32+00', 'Claude 1 presque au bout (92 %)');

do $$
declare v_row public.reprises_programmees; v_n int; v_before timestamptz;
begin
  select * into v_row from public.reprises_programmees where id = '00000000-0000-0000-0000-0000000000a1';
  assert v_row.owner_id = '00000000-0000-0000-0000-0000000000e1', 'propriétaire rempli par la session';
  assert v_row.etat = 'a_faire', 'état par défaut : à faire';
  assert v_row.created_at is not null and v_row.updated_at is not null, 'dates remplies';
  v_before := v_row.updated_at;

  -- Pas de doublon : une seule reprise à faire par discussion.
  begin
    insert into public.reprises_programmees (chat_id, profile_id, prevue_a)
      values ('00000000-0000-0000-0000-0000000000c1', 'claude-2', '2026-12-10 14:00+00');
    raise exception 'le doublon aurait dû être refusé';
  exception when unique_violation then null;
  end;

  -- Une autre discussion a sa propre reprise ; sans chantier (task_id facultatif).
  insert into public.reprises_programmees (chat_id, profile_id, prevue_a)
    values ('00000000-0000-0000-0000-0000000000c2', 'claude-2', '2026-12-10 14:00+00');

  -- Marquer « faite » (atomique : ne réussit que si la reprise était encore à faire).
  update public.reprises_programmees set etat = 'faite' where id = '00000000-0000-0000-0000-0000000000a1' and etat = 'a_faire';
  get diagnostics v_n = row_count; assert v_n = 1, 'reprise marquée faite';
  update public.reprises_programmees set etat = 'faite' where id = '00000000-0000-0000-0000-0000000000a1' and etat = 'a_faire';
  get diagnostics v_n = row_count; assert v_n = 0, 'une reprise déjà faite ne se refait pas';
  assert (select updated_at from public.reprises_programmees where id = '00000000-0000-0000-0000-0000000000a1') >= v_before, 'updated_at suivi';

  -- Une fois faite, la discussion peut avoir une nouvelle reprise (plus de doublon avec une reprise terminée).
  insert into public.reprises_programmees (chat_id, profile_id, prevue_a)
    values ('00000000-0000-0000-0000-0000000000c1', 'claude-2', '2026-12-10 18:00+00');
  -- L'annulation (bouton de l'app) libère aussi la place.
  update public.reprises_programmees set etat = 'annulee' where chat_id = '00000000-0000-0000-0000-0000000000c1' and etat = 'a_faire';
  insert into public.reprises_programmees (chat_id, profile_id, prevue_a)
    values ('00000000-0000-0000-0000-0000000000c1', 'claude-1', '2026-12-10 19:00+00');
  select count(*) into v_n from public.reprises_programmees where chat_id = '00000000-0000-0000-0000-0000000000c1';
  assert v_n = 3, 'historique gardé : faite, annulée et à faire';

  -- Valeurs impossibles refusées.
  begin
    insert into public.reprises_programmees (chat_id, profile_id, prevue_a, etat)
      values ('00000000-0000-0000-0000-0000000000c2', 'claude-1', '2026-12-10 20:00+00', 'bientot');
    raise exception 'un état inconnu aurait dû être refusé';
  exception when check_violation then null;
  end;
  begin
    insert into public.reprises_programmees (chat_id, profile_id, prevue_a, etat)
      values ('00000000-0000-0000-0000-0000000000c2', '', '2026-12-10 20:00+00', 'faite');
    raise exception 'un compte vide aurait dû être refusé';
  exception when check_violation then null;
  end;
  begin
    insert into public.reprises_programmees (chat_id, profile_id)
      values ('00000000-0000-0000-0000-0000000000c2', 'claude-1');
    raise exception 'l’heure est obligatoire';
  exception when not_null_violation then null;
  end;

  -- La discussion, le chantier et le moteur doivent être à Antoine.
  -- (c2 a déjà une reprise à faire : les cas qui la visent sont en « faite » pour que seule la clé étrangère refuse.)
  begin
    insert into public.reprises_programmees (chat_id, profile_id, prevue_a)
      values ('00000000-0000-0000-0000-0000000000c9', 'claude-1', '2026-12-10 20:00+00');
    raise exception 'une discussion inconnue aurait dû être refusée';
  exception when foreign_key_violation then null;
  end;
  begin
    insert into public.reprises_programmees (engine_id, chat_id, profile_id, prevue_a, etat)
      values ('00000000-0000-0000-0000-0000000000f9', '00000000-0000-0000-0000-0000000000c2', 'claude-1', '2026-12-10 20:00+00', 'faite');
    raise exception 'un moteur inconnu aurait dû être refusé';
  exception when foreign_key_violation then null;
  end;
  begin
    insert into public.reprises_programmees (task_id, chat_id, profile_id, prevue_a, etat)
      values ('00000000-0000-0000-0000-00000000b009', '00000000-0000-0000-0000-0000000000c2', 'claude-1', '2026-12-10 20:00+00', 'faite');
    raise exception 'un chantier inconnu aurait dû être refusé';
  exception when foreign_key_violation then null;
  end;

  -- L'API ne supprime jamais de reprise.
  begin
    delete from public.reprises_programmees;
    raise exception 'la suppression aurait dû être refusée';
  exception when insufficient_privilege then null;
  end;
end;
$$;

-- L'autre utilisateur ne voit rien et ne peut rien écrire chez A.
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e2';
do $$
declare v_n int;
begin
  select count(*) into v_n from public.reprises_programmees; assert v_n = 0, 'reprises invisibles pour un autre';
  update public.reprises_programmees set etat = 'annulee';
  get diagnostics v_n = row_count; assert v_n = 0, 'reprises de A non annulables par B';
  begin
    insert into public.reprises_programmees (owner_id, chat_id, profile_id, prevue_a)
      values ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000c2', 'claude-1', '2026-12-11 08:00+00');
    raise exception 'écrire au nom de A aurait dû être refusé';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.reprises_programmees (chat_id, profile_id, prevue_a)
      values ('00000000-0000-0000-0000-0000000000c2', 'claude-1', '2026-12-11 08:00+00');
    raise exception 'utiliser la discussion de A aurait dû être refusé';
  exception when foreign_key_violation then null;
  end;
end;
$$;

-- Sans connexion (anon) : aucun accès.
reset role;
set local role anon;
do $$
begin
  begin
    perform count(*) from public.reprises_programmees;
    raise exception 'anon ne doit rien lire';
  exception when insufficient_privilege then null;
  end;
end;
$$;

-- Hors API : publiée en temps réel ; supprimer une discussion ou un chantier supprime ses reprises.
reset role;
do $$
begin
  assert exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'reprises_programmees'), 'publiée en temps réel';
  -- Le chantier d'abord : seule sa reprise (a1) part, les deux autres de c1 restent.
  delete from public.tasks where id = '00000000-0000-0000-0000-00000000b001';
  assert not exists (select 1 from public.reprises_programmees where id = '00000000-0000-0000-0000-0000000000a1'), 'reprise supprimée avec son chantier';
  assert (select count(*) from public.reprises_programmees where chat_id = '00000000-0000-0000-0000-0000000000c1') = 2, 'les autres reprises de la discussion restent';
  delete from public.chats where id = '00000000-0000-0000-0000-0000000000c2';
  assert (select count(*) from public.reprises_programmees where chat_id = '00000000-0000-0000-0000-0000000000c2') = 0, 'reprises supprimées avec la discussion';
  delete from public.chats where id = '00000000-0000-0000-0000-0000000000c1';
  assert (select count(*) from public.reprises_programmees) = 0, 'plus aucune reprise une fois les discussions supprimées';
end;
$$;
rollback;
