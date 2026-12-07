# CLAUDE.md

## Advisor (Opus)

Appelle l'advisor (Opus) :
- avant de concevoir une architecture, un modèle de données ou un changement qui touche plusieurs fichiers ;
- quand la même erreur revient après 2 tentatives ;
- avant de déclarer finie une tâche de plus de 5 étapes.

Ne l'appelle jamais pour un renommage, une faute de frappe ou une question de style.

## Niveau d'effort

- Effort moyen par défaut.
- Délègue à l'agent `deep-worker` les tâches de sa description : architecture, refactor multi-fichiers, bug qui résiste à 2 tentatives, logique métier critique.

## Workflow

- Un plan validé par Antoine avant d'écrire du code.
- Une tâche = un commit.
- Un rapport court à la fin de chaque tâche.
- Aucune clé ni aucun secret dans le chat ou dans le dépôt.
