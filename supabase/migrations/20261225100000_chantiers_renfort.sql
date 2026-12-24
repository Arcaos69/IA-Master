-- Renfort Opus : le Master peut demander Claude Opus pour le prochain passage d'un chantier (Sonnet a échoué deux fois,
-- ou sujet très délicat). La demande reste sur le chantier (file d'attente, redémarrage, changement de compte, pause de
-- quota) et le moteur la retire quand le passage aboutit. Aucune donnée touchée : false partout. Les droits sont ceux de
-- la table (RLS « propriétaire uniquement »).
alter table public.tasks add column renfort boolean not null default false;
