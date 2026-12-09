\set ON_ERROR_STOP on
-- Couleur et dépôt des projets : valeurs permises et refusées.
begin;
insert into auth.users values ('00000000-0000-0000-0000-0000000000c1');
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000c1';

insert into public.projects (name) values ('Sans couleur');
do $$ begin
  if (select color from public.projects where name = 'Sans couleur') <> 'ocre' then
    raise exception 'couleur par défaut attendue : ocre';
  end if;
end $$;

update public.projects set color = 'lagon', repo_url = 'https://github.com/Arcaos69/IA-Master' where name = 'Sans couleur';

do $$ begin
  begin
    update public.projects set color = 'violet' where name = 'Sans couleur';
    raise exception 'une couleur hors palette aurait dû être refusée';
  exception when check_violation then null;
  end;
  begin
    update public.projects set repo_url = 'http://exemple.com/x' where name = 'Sans couleur';
    raise exception 'une adresse hors GitHub aurait dû être refusée';
  exception when check_violation then null;
  end;
end $$;
rollback;
