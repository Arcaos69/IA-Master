-- Notes : notes.kind ('step' par défaut, ou 'idea'), toute autre valeur refusée, sécurité par ligne inchangée.
\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-0000000000e1');

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e1';

insert into public.projects (id, name, repo_url) values
  ('00000000-0000-0000-0000-00000000a101', 'Recettes', 'https://github.com/antoine/recettes');

do $$
begin
  -- Par défaut : une étape.
  insert into public.notes (id, project_id, body)
    values ('00000000-0000-0000-0000-00000000d001', '00000000-0000-0000-0000-00000000a101', 'Une étape');
  assert (select kind from public.notes where id = '00000000-0000-0000-0000-00000000d001') = 'step', 'kind vaut step par défaut';

  -- Une idée est acceptée.
  insert into public.notes (id, project_id, body, kind)
    values ('00000000-0000-0000-0000-00000000d002', '00000000-0000-0000-0000-00000000a101', 'Une idée', 'idea');
  assert (select kind from public.notes where id = '00000000-0000-0000-0000-00000000d002') = 'idea', 'idea acceptée';

  -- Toute autre valeur est refusée, à l'insertion comme à la mise à jour.
  begin
    insert into public.notes (project_id, body, kind)
      values ('00000000-0000-0000-0000-00000000a101', 'Autre', 'autre');
    raise exception 'kind inconnu accepté';
  exception when check_violation then null; end;
  begin
    update public.notes set kind = 'autre' where id = '00000000-0000-0000-0000-00000000d001';
    raise exception 'mise à jour vers un kind inconnu acceptée';
  exception when check_violation then null; end;
  begin
    update public.notes set kind = null where id = '00000000-0000-0000-0000-00000000d001';
    raise exception 'kind nul accepté';
  exception when not_null_violation then null; end;
end;
$$;

-- Un autre utilisateur ne voit ni ne modifie les notes du premier.
reset role;
insert into auth.users values ('00000000-0000-0000-0000-0000000000e2');
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e2';
do $$
declare n int;
begin
  assert (select count(*) from public.notes) = 0, 'les notes d''un autre utilisateur sont invisibles';
  update public.notes set kind = 'idea' where id = '00000000-0000-0000-0000-00000000d001';
  get diagnostics n = row_count;
  assert n = 0, 'les notes d''un autre utilisateur ne sont pas modifiables';
end;
$$;
reset role;
rollback;
