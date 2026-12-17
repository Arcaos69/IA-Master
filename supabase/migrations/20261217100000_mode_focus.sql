-- Mode focus : forcer, de façon ponctuelle, l'utilisation d'UN SEUL compte Claude jusqu'à 100 % de sa semaine.
-- Deux colonnes de plus sur la ligne de choix de chaque utilisateur (voir 20261212100000_choix_des_ia.sql) :
--  - focus_profile_id : le compte Claude à finir (« claude-1 »…) ; null = pas de focus ;
--  - focus_until : date de fin du focus (en général la remise à zéro de la semaine de ce compte) ; null = sans date de fin.
-- Le moteur et l'application lisent et écrivent ces colonnes avec la session de l'utilisateur : la règle de sécurité
-- existante (chacun sa ligne) et les droits existants (select, insert, update) suffisent.

alter table public.ai_choices
  add column focus_profile_id text check (char_length(focus_profile_id) between 1 and 80),
  add column focus_until timestamptz;
