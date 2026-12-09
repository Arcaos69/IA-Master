-- Refonte 2/5 : chaque projet a sa couleur (une des 8 teintes de l'app) et, facultativement,
-- l'adresse de son dépôt GitHub (lue plus tard par la conversation de pilotage).
-- Colonnes ajoutées à une table existante : les droits accordés sur la table les couvrent déjà.

alter table public.projects
  add column color text not null default 'ocre'
    check (color in ('vermillon', 'ocre', 'sauge', 'ardoise', 'prune', 'sable', 'lagon', 'brique')),
  add column repo_url text not null default ''
    check (repo_url = '' or repo_url ~ '^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/?$');

-- Couleurs de départ variées pour les projets existants, dans l'ordre de création.
with ordered as (
  select id, row_number() over (partition by owner_id order by created_at) - 1 as n
  from public.projects
)
update public.projects p
set color = (array['vermillon', 'ocre', 'sauge', 'ardoise', 'prune', 'sable', 'lagon', 'brique'])[(o.n % 8) + 1]
from ordered o
where o.id = p.id;
