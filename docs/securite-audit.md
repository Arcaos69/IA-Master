# Audit de sécurité : accès tiers (OAuth), fonctions et droits GitHub

Audit en lecture seule : ni les migrations ni le code des fonctions n'ont été changés. Les numéros de ligne sont ceux du dépôt au moment de l'audit.

## En bref : les 3 points les plus importants

1. **ÉLEVÉ : un jeton OAuth donné à une application tierce (Claude.ai, Gemini CLI…) vaut le jeton d'Antoine pour toutes les fonctions**, y compris `github`, qui peut remettre le jeton GitHub (droits `repo` + `workflow`).
2. **MOYEN : le serveur MCP laisse tout faire à ce jeton** (créer, modifier, lire tous les projets), sans limite de « scope » ni confirmation.
3. **MOYEN : inscription ouverte** (`enable_signup: true`, sans confirmation d'e-mail) + enregistrement dynamique des clients OAuth.

Aucune faille « évidente et sans risque en quelques lignes » n'a été corrigée dans ce chantier : le point 1 demande de vérifier comment Supabase marque les jetons des applications tierces (voir plus bas), ce qui ne se devine pas sans test sur le vrai projet.

---

## 1. Fonctions qui acceptent un jeton OAuth d'une application tierce

### 1.1 Serveur MCP : tout ce que la RLS permet, pour n'importe quel client — risque **MOYEN**
- Où : `supabase/functions/mcp/index.ts:19` (`withSupabase({ auth: 'user' })`), outils dans `supabase/functions/mcp/tools.ts:40-216`.
- Ce que ça laisse faire : lire tous les projets, tâches et notes (`lister_projets`, `contexte_projet`), prendre et modifier des tâches (`prochaine_tache`, `deposer_resultat`), écrire des notes, **créer des tâches et des projets** (`creer_tache`, `creer_projet`). La base applique bien la RLS (seulement les données d'Antoine), mais **rien ne distingue Claude.ai de l'app** : une application tierce compromise ou un texte piégé (injection de consigne dans une note) peut modifier ou polluer toutes les données.
- Point positif : aucun outil ne touche aux clés API, à GitHub ni aux réglages. Le champ `depot_github` est validé par une expression régulière (`tools.ts:193-197`).
- Correction proposée : (a) lire le jeton et refuser tout outil d'écriture si le client n'a pas le droit voulu (scopes OAuth du client, ex. `projects:read` / `projects:write`) ; (b) mettre `depot_github` en lecture seule ou en confirmation dans l'app ; (c) ajouter `readOnlyHint: true` seulement là où c'est vrai (déjà fait) et documenter à Antoine, sur la page de consentement, ce que le client pourra faire.

### 1.2 Les autres fonctions acceptent aussi ces jetons — risque **ÉLEVÉ**
- Où : `supabase/functions/github/index.ts:24` (`auth: 'user'`), `supabase/functions/run-task/index.ts:9` (`auth: 'user'`), `supabase/functions/push/index.ts:19` (`auth: ['user', 'none']`). `supabase/config.jsonc:443-450` active le serveur OAuth avec `allow_dynamic_registration: true`.
- Pourquoi c'est grave : le jeton qu'Antoine accorde à un client MCP est un jeton de session de son compte. Rien dans ces fonctions ne vérifie qu'il vient de l'app officielle. Un client MCP (ou quelqu'un qui lui vole son jeton) peut donc appeler `github` avec `action: 'push_token'` (`supabase/functions/github/github.ts:1132`) et récupérer le **jeton GitHub d'Antoine** (droits `repo` et `workflow`, donc écriture sur tous ses dépôts privés et modification de leurs workflows). Le commentaire du code le reconnaît pour le moteur (`github.ts:608-611`) mais ne parle pas des clients OAuth. Même chose avec `run-task` (dépense de la clé API d'Antoine dans la limite du budget mensuel) et `push` (action `test`).
- Correction proposée : dans ces trois fonctions, refuser les jetons émis à un client OAuth tiers. Les jetons OAuth de Supabase portent une information de client (claim `client_id`) que les sessions normales n'ont pas ; il faut **vérifier sur le vrai projet** le nom exact de la claim (décoder un jeton de test) puis ajouter, après `withSupabase`, un contrôle `if (ctx.userClaims.client_id) → 403`, avec un test. Seul `mcp` doit les accepter. À défaut, séparer les droits : ne pas permettre `push_token`/`archive` sans une preuve supplémentaire (par exemple un secret propre au moteur).
- Pourquoi non corrigé ici : un contrôle sur une claim mal nommée serait inactif (fausse sécurité) ou bloquerait l'app. À décider et tester avec Antoine.

### 1.3 Enregistrement dynamique et consentement — risque **MOYEN**
- Où : `supabase/config.jsonc:443-450` (`allow_dynamic_registration: true`, page `/oauth/consent`).
- Tout programme peut s'inscrire comme client et demander l'accès ; la seule barrière est l'écran de consentement d'Antoine.
- Correction proposée : l'écran de consentement doit afficher clairement le nom, l'adresse de retour et les droits ; limiter les adresses de retour acceptées aux domaines connus (claude.ai, localhost pour les CLI) ; durée de vie courte du jeton (`jwt_expiry` est 3600 s, bien) ; vérifier régulièrement la liste des clients autorisés dans le tableau de bord Supabase et révoquer ceux qu'on ne connaît pas.

---

## 2. Tables et RPC accessibles au rôle `authenticated`

Résultat global : **correct**. Toutes les tables ont la RLS activée avec une politique « propriétaire uniquement » (`owner_id = auth.uid()`, ex. `supabase/migrations/20261207170000_schema_initial.sql:195-203`). Les fonctions sensibles sont réservées à `service_role` (`get_provider_key` :280-281, `consume_engine_pairing`, `record_engine_report`, `get_github_credentials`, `save_github_connection`, `update_github_token`, `delete_github_connection`, `claim_notification_state`), et les fonctions de notification n'ont aucun droit d'exécution pour `authenticated`.

Fonctions ouvertes à `authenticated` et vérification du propriétaire :

| RPC | Où | Vérification | Risque |
|---|---|---|---|
| `set_provider_key` | `20261207170000_schema_initial.sql:226-265` | `security definer`, filtre `owner_id = auth.uid()` | faible |
| `create_engine_pairing` / `revoke_engine_pairings` | `20261208110000_scripts_serveur_multiples.sql:5-71` | `security definer`, `auth.uid()` | faible |
| `register_push_subscription`, `register_fcm_token` | `20261209130000_notifications_push.sql:92-134`, `20261213100000_notifications_android.sql:41-69` | `security definer`, `auth.uid()` | faible |
| `send_chat_message`, `claim_chat_job`, `request_master_reply` | `20261208090000_discussions_moteur_local.sql:111-178`, `20261209150000_master_chantiers.sql:197-235` | `security invoker` : la RLS s'applique ; le moteur doit appartenir à l'utilisateur (clé étrangère `(engine_id, owner_id)`, :52 et :77) | faible |
| `valid_attachments` | `20261209080000_pieces_jointes.sql:10,90-91` | reçoit `p_owner` en paramètre, exécutable par `authenticated` : sert seulement à valider, mais ne devrait pas faire confiance à un propriétaire passé par l'appelant | faible |

Points à surveiller :
- `provider_accounts` : l'insertion et la mise à jour sont limitées colonne par colonne (`schema_initial.sql:72-74`), bien. La clé API n'est jamais lisible par `authenticated`.
- Via le jeton MCP (point 1.1), ces RPC sont aussi atteignables : `create_engine_pairing` crée un code d'appairage, qui donne à son porteur une **vraie session d'Antoine** (`engine-pair`, voir 3.2). **Risque MOYEN** tant que 1.2 n'est pas réglé : un client OAuth peut passer par là pour obtenir une session complète. Correction : même contrôle de client OAuth, ou exiger une confirmation dans l'app avant de créer un code.

---

## 3. Fonctions sans vérification JWT (`verify_jwt: false`)

`supabase/config.jsonc:478-503` : `mcp`, `run-task`, `engine-pair`, `push`, `github`.

### 3.1 `mcp`, `run-task`, `github` — risque **faible** (voir 1.2)
- Protection alternative : `@supabase/server` avec `auth: 'user'` vérifie la signature du jeton (`mcp/index.ts:19`, `run-task/index.ts:9`, `github/index.ts:24`). Le choix de désactiver la vérification de la passerelle est justifié dans le commentaire (clés asymétriques). Limite : voir 1.2 (n'importe quel jeton valide, y compris un jeton de client OAuth).

### 3.2 `engine-pair` — risque **MOYEN**
- Où : `supabase/functions/engine-pair/index.ts:8` (`auth: 'publishable'`), `pair.ts:15-31`.
- Le seul secret est le code d'appairage : 48 caractères hexadécimaux (192 bits) générés au hasard, stockés hachés (SHA-256), à usage unique, avec expiration (`consume_engine_pairing`, `20261208110000_scripts_serveur_multiples.sql:26-49`). Le code seul donne à son porteur une connexion complète au compte (lien magique, `index.ts:27-31`) : c'est voulu, mais donc très sensible.
- Faiblesses : pas de limite de tentatives ni de journal d'échecs ; le code transite dans la ligne de commande d'installation (visible dans l'historique du shell du serveur) ; l'action `report` (`pair.ts:19-23`) accepte 4000 caractères sans jeton, pour un code valide seulement (bien).
- Correction proposée : limiter la fréquence par adresse IP (ou compter les échecs en base) ; raccourcir la durée de vie du code (par exemple 10 minutes) ; supprimer le code de l'historique après installation ; voir aussi la recommandation de la fin du point 2.

### 3.3 `push` — risque **faible**
- Où : `supabase/functions/push/index.ts:19`, `push.ts:71-80,460-466`.
- Sans jeton, l'appel doit présenter `x-push-secret` ; il est comparé en temps constant (`sameSecret`) au secret de la table `push_config` (réservée à `service_role`), généré par la migration. Sans secret : refus. Bon.
- Correction proposée : (a) faire tourner ce secret de temps en temps ; (b) voir 1.2 pour les jetons OAuth ; (c) vérifier que les journaux n'affichent jamais l'en-tête (`console.error('push', e)` n'affiche que l'erreur).

---

## 4. Droits GitHub demandés

- Où : `packages/core/src/github.ts:15` : `GITHUB_SCOPE = 'repo read:user workflow'` ; demandé dans `supabase/functions/github/github.ts:255`. Jeton rangé dans Vault (`20261209140000_github.sql:74-135`), lisible seulement par `service_role` ; la table n'expose pas `secret_id` à l'app (`:43-46`). Le Device Flow n'a pas de « client secret » : bien.
- **Risque MOYEN** : `repo` donne la lecture et l'écriture sur **tous** les dépôts d'Antoine, privés compris, et `workflow` permet de modifier leurs workflows (donc d'exécuter du code dans GitHub Actions avec les secrets du dépôt). C'est la conséquence du fonctionnement des chantiers (pousser des branches, ouvrir et fusionner des PR), mais l'étendue est plus large que nécessaire, et combinée au point 1.2 elle est dangereuse.
- Correction proposée, par ordre d'effort : (a) à court terme, fermer le point 1.2 ; (b) passer à une **GitHub App** installée seulement sur les dépôts voulus, avec droits fins (contenu, pull requests, checks) au lieu de `repo` ; (c) ne demander `workflow` que quand un chantier modifie réellement un workflow ; (d) retirer le jeton remis au moteur après chaque `git push` (il est déjà à usage ponctuel, `github.ts:608-611`) et vérifier régulièrement la page « Applications autorisées » de GitHub.
- Côté dépôt : les workflows ont désormais des droits minimaux (`contents: read`, `contents: write` seulement pour les jobs qui publient une release).

---

## 5. Autres constats

| Constat | Où | Risque | Correction proposée |
|---|---|---|---|
| Inscription ouverte, sans confirmation d'e-mail : n'importe qui peut créer un compte (la RLS isole les données, mais cela consomme des ressources et permet de s'enregistrer comme client OAuth) | `supabase/config.jsonc:207` (`enable_signup`) et `:262,309` (`enable_confirmations: false`) — réglages **locaux** ; vérifier ceux du projet hébergé | moyen | Si l'app est personnelle : désactiver les inscriptions dans le tableau de bord Supabase (Authentication → Sign In / Providers) |
| Le workflow CI télécharge et exécute un script distant (`curl … \| bash`) pour la sonde Antigravity, sans secret dans ce job | `.github/workflows/ci.yml` (étape « Sonde Antigravity CLI ») | faible | Épingler une version ou retirer l'étape ; le job n'a que `contents: read` et aucun secret |
| Les workflows qui déploient (`deploy-supabase.yml`, `moteur-serveur.yml`) ne s'exécutent que sur `main` / lancement manuel ; aucun workflow n'utilise `pull_request_target` ; les secrets ne sont jamais écrits dans les journaux (clés masquées avec `::add-mask::`) | `.github/workflows/*.yml` | faible | Protéger la branche `main` (relecture obligatoire) : c'est ce qui protège les secrets de déploiement |
| Clé de service et jeton Supabase transmis en en-tête `curl` dans `moteur-serveur.yml` : masqués par GitHub, mais à ne jamais passer en `set -x` | `.github/workflows/moteur-serveur.yml` | faible | Garder l'absence de `set -x` ; relecture à chaque modification |

## À décider par Antoine

1. Autoriser ou non les jetons des applications tierces sur `github`, `run-task` et `push` (recommandé : non), et faire vérifier le nom exact de la claim sur le vrai projet.
2. Garder ou non l'enregistrement dynamique des clients OAuth et les inscriptions ouvertes.
3. Passer à une GitHub App plutôt qu'un jeton `repo` + `workflow`.
4. Limiter les tentatives sur `engine-pair`.
