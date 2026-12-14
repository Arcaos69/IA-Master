-- Dépendance entre chantiers : tasks.depends_on (nullable), pas sur soi-même, même projet, existe, aucun cycle (quel que soit l'ordre de création), vidée si le
-- chantier dont on dépend est supprimé.
\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-0000000000f1');

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000f1';

insert into public.projects (id, name, repo_url) values
  ('00000000-0000-0000-0000-00000000a001', 'Recettes', 'https://github.com/antoine/recettes'),
  ('00000000-0000-0000-0000-00000000a002', 'Jardin', 'https://github.com/antoine/jardin');
insert into public.tasks (id, project_id, title) values
  ('00000000-0000-0000-0000-00000000b001', '00000000-0000-0000-0000-00000000a001', 'Premier'),
  ('00000000-0000-0000-0000-00000000b003', '00000000-0000-0000-0000-00000000a002', 'Autre projet'),
  ('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-00000000a001', 'A'),
  ('00000000-0000-0000-0000-00000000c002', '00000000-0000-0000-0000-00000000a001', 'B'),
  ('00000000-0000-0000-0000-00000000c003', '00000000-0000-0000-0000-00000000a001', 'C');

do $$
begin
  -- Par défaut : aucune dépendance.
  assert (select depends_on is null from public.tasks where id = '00000000-0000-0000-0000-00000000b001'), 'pas de dépendance par défaut';

  -- Dépendance valide : un chantier du même projet.
  insert into public.tasks (id, project_id, title, depends_on)
    values ('00000000-0000-0000-0000-00000000b002', '00000000-0000-0000-0000-00000000a001', 'Second', '00000000-0000-0000-0000-00000000b001');
  assert (select depends_on from public.tasks where id = '00000000-0000-0000-0000-00000000b002') = '00000000-0000-0000-0000-00000000b001', 'dépendance enregistrée';

  -- Pas de dépendance sur soi-même.
  begin
    insert into public.tasks (id, project_id, title, depends_on)
      values ('00000000-0000-0000-0000-00000000b004', '00000000-0000-0000-0000-00000000a001', 'Soi', '00000000-0000-0000-0000-00000000b004');
    raise exception 'dépendance sur soi-même acceptée';
  exception when foreign_key_violation or check_violation then null; end;
  begin
    update public.tasks set depends_on = id where id = '00000000-0000-0000-0000-00000000b001';
    raise exception 'mise à jour sur soi-même acceptée';
  exception when check_violation then null; end;

  -- Pas de dépendance vers un autre projet.
  begin
    insert into public.tasks (project_id, title, depends_on)
      values ('00000000-0000-0000-0000-00000000a001', 'Croisé', '00000000-0000-0000-0000-00000000b003');
    raise exception 'dépendance d''un autre projet acceptée';
  exception when check_violation then null; end;

  -- Pas de dépendance vers un chantier inexistant.
  begin
    insert into public.tasks (project_id, title, depends_on)
      values ('00000000-0000-0000-0000-00000000a001', 'Fantôme', '00000000-0000-0000-0000-00000000ffff');
    raise exception 'dépendance inexistante acceptée';
  exception when check_violation or foreign_key_violation then null; end;

  -- Pas de cycle : le premier ne peut pas dépendre du second, qui dépend déjà de lui.
  begin
    update public.tasks set depends_on = '00000000-0000-0000-0000-00000000b002' where id = '00000000-0000-0000-0000-00000000b001';
    raise exception 'cycle accepté';
  exception when check_violation then null; end;

  -- Pas de cycle à 3 : A -> B -> C, puis C -> A refusé. Les trois sont créés dans la même transaction (created_at
  -- identiques) : la règle ne s'appuie pas sur les dates.
  update public.tasks set depends_on = '00000000-0000-0000-0000-00000000c002' where id = '00000000-0000-0000-0000-00000000c001';
  update public.tasks set depends_on = '00000000-0000-0000-0000-00000000c003' where id = '00000000-0000-0000-0000-00000000c002';
  begin
    update public.tasks set depends_on = '00000000-0000-0000-0000-00000000c001' where id = '00000000-0000-0000-0000-00000000c003';
    raise exception 'cycle à 3 accepté';
  exception when check_violation then null; end;
  -- Une fois A libéré, C -> A devient permis (plus de boucle).
  update public.tasks set depends_on = null where id = '00000000-0000-0000-0000-00000000c001';
  update public.tasks set depends_on = '00000000-0000-0000-0000-00000000c001' where id = '00000000-0000-0000-0000-00000000c003';

  -- On peut vider la dépendance.
  update public.tasks set depends_on = null where id = '00000000-0000-0000-0000-00000000b002';
  assert (select depends_on is null from public.tasks where id = '00000000-0000-0000-0000-00000000b002'), 'dépendance vidée';

  -- Le chantier dont on dépend disparaît : la dépendance disparaît, le chantier reste.
  update public.tasks set depends_on = '00000000-0000-0000-0000-00000000b001' where id = '00000000-0000-0000-0000-00000000b002';
  delete from public.tasks where id = '00000000-0000-0000-0000-00000000b001';
  assert exists (select 1 from public.tasks where id = '00000000-0000-0000-0000-00000000b002'), 'le chantier dépendant reste';
  assert (select depends_on is null from public.tasks where id = '00000000-0000-0000-0000-00000000b002'), 'dépendance supprimée avec le chantier';
end;
$$;

-- Un autre utilisateur ne peut pas viser les chantiers d'autrui.
reset role;
insert into auth.users values ('00000000-0000-0000-0000-0000000000f2');
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000f2';
do $$
begin
  begin
    insert into public.projects (id, name, repo_url) values ('00000000-0000-0000-0000-00000000a003', 'Autre', 'https://github.com/x/y');
    insert into public.tasks (project_id, title, depends_on)
      values ('00000000-0000-0000-0000-00000000a003', 'Voleur', '00000000-0000-0000-0000-00000000b002');
    raise exception 'dépendance vers le chantier d''un autre utilisateur acceptée';
  exception when check_violation or foreign_key_violation then null; end;
end;
$$;
reset role;
rollback;
