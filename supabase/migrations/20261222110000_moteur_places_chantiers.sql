-- Chantiers en parallèle : chaque moteur publie combien de chantiers il fait en même temps (selon sa machine).
-- Vide : ancien moteur ; l'appli et le Master retiennent alors la valeur par défaut.
alter table public.engines add column if not exists max_chantiers smallint check (max_chantiers between 1 and 3);
