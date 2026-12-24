-- Places de chantier publiées par le moteur : de 1 à 8.
\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-0000000000f8');

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000f8';

insert into public.engines (id, name) values ('00000000-0000-0000-0000-00000000e008', 'Serveur');

do $$
declare
  refused int;
  accepted boolean;
begin
  update public.engines set max_chantiers = 1 where id = '00000000-0000-0000-0000-00000000e008';
  update public.engines set max_chantiers = 8 where id = '00000000-0000-0000-0000-00000000e008';
  assert (select max_chantiers from public.engines where id = '00000000-0000-0000-0000-00000000e008') = 8;
  foreach refused in array array[0, 9] loop
    accepted := true;
    begin
      update public.engines set max_chantiers = refused where id = '00000000-0000-0000-0000-00000000e008';
    exception when check_violation then
      accepted := false;
    end;
    assert not accepted, format('valeur acceptée : %s', refused);
  end loop;
end;
$$;

rollback;
