-- Jusqu'à 8 chantiers en même temps : la limite publiée par le moteur passe de 1-3 à 1-8. Aucune donnée ne change.
alter table public.engines drop constraint if exists engines_max_chantiers_check;
alter table public.engines add constraint engines_max_chantiers_check check (max_chantiers between 1 and 8);
