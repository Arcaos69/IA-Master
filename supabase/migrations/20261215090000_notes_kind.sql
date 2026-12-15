-- Notes d'un projet : deux sortes. 'step' = prochaine étape, tenue à jour par le Master seul ; 'idea' = idée d'Antoine.
-- Les notes existantes sont des étapes (valeur par défaut). Les droits et la sécurité par ligne de « notes » couvrent
-- déjà la nouvelle colonne (20261208080000_droits_api.sql, politique « propriétaire uniquement »).
-- Ordre de déploiement : cette migration d'abord, puis le moteur et l'app (ils lisent et écrivent « kind »).

alter table public.notes add column kind text not null default 'step' constraint notes_kind_check check (kind in ('step', 'idea'));
