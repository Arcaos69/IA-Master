# IA Master

Hub multi-IA : un seul endroit (web, mobile, desktop) pour suivre ses projets, les découper en tâches,
et savoir quelle IA et quel modèle utiliser pour chaque tâche.

Plan d'architecture validé : voir le document « IA Master : plan d'architecture du hub multi-IA ».

## Principe

- **Canal A, abonnements** : IA Master expose un serveur MCP. Claude.ai, Claude Code ou Gemini CLI s'y
  connectent comme connecteur et travaillent avec le quota de l'abonnement, dans les apps officielles.
- **Canal B, clés API** : appels directs depuis l'app (offre gratuite Gemini, Mistral, Groq, OpenRouter…).
- **Canal C, passerelle manuelle** : copier le contexte, ouvrir l'app officielle, recoller la réponse.

Aucun identifiant ni jeton de session d'abonnement n'est jamais demandé ni stocké.

## Structure

| Dossier | Contenu |
| --- | --- |
| `apps/app` | Application Expo (web, iOS, Android) |
| `packages/*` | Code partagé (modèle de données, moteur de recommandation) |
| `desktop` | Application PC Windows (Electron) |
| `supabase` | Configuration, migrations SQL et fonctions serveur |

## Démarrer

```bash
npm install
cp .env.example apps/app/.env.local   # puis remplir les valeurs
npm run web
```

## Sécurité

Aucune clé dans le dépôt : `.env*` est ignoré, sauf `.env.example` qui ne contient que des noms de variables.

## Mise en ligne (une seule fois)

Supabase est **auto-hébergé** (Docker) sur le serveur Oracle « Always Free » qui fait aussi tourner le moteur
(4 OCPU / 24 Go conseillés). Le script `serveur/supabase/ia-master-supabase.sh` fait tout :

1. **Serveur** (Ubuntu ou Oracle Linux, ports 80 et 443 ouverts dans la console Oracle) :
   ```bash
   curl -fsSL https://raw.githubusercontent.com/Arcaos69/IA-Master/main/serveur/supabase/ia-master-supabase.sh | sudo bash -s installer
   ```
   Il installe Docker et Supabase (version figée, clés `sb_publishable_…` / `sb_secret_…` et paire ES256), une adresse
   HTTPS gratuite `https://<ip>.sslip.io` (Caddy ; `--domaine` pour un vrai nom), le serveur OAuth 2.1 (connecteur MCP,
   consentement sur `/oauth/consent` du site), les migrations et les 5 fonctions. Il se met ensuite à jour seul depuis
   `main` toutes les 10 minutes (migrations et fonctions) et sauvegarde la base chaque nuit (7 jours, sur le serveur).
   `sudo ia-master-supabase infos` réaffiche l'adresse et les clés.
2. **GitHub** (*Settings > Secrets and variables > Actions*) : `IA_MASTER_SUPABASE_URL`,
   `IA_MASTER_SUPABASE_PUBLISHABLE_KEY` et `IA_MASTER_SUPABASE_SECRET_KEY` (applications, moteur et son dépôt dans le
   stockage « moteur »).
3. **Site web** : sur Vercel, `EXPO_PUBLIC_SUPABASE_URL` et `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, puis redéployer.
4. **Compte** : créer son compte sur le site, puis `sudo ia-master-supabase fermer-inscriptions`.
5. **Moteur du serveur** : `sudo ia-master-supabase relier-moteur`, puis coller le script de Réglages > Mon serveur IA
   (seul le code d'appairage est lu ; les comptes Claude et Gemini déjà connectés sont gardés).
6. **Connecteur** : dans Claude.ai, *Paramètres > Connecteurs > Ajouter un connecteur personnalisé*, coller
   `https://<adresse>/functions/v1/mcp`. À refaire sur chaque compte Claude, et dans Claude Code si besoin.

Notes : le routeur des fonctions auto-hébergé ne lit qu'une carte d'imports (`volumes/functions/deno.jsonc`) ; le script
la construit à partir des `deno.json` de chaque fonction et y copie `packages/core/src` (`@ia-master/core`). Les
fonctions vérifient elles-mêmes les jetons (`FUNCTIONS_VERIFY_JWT=false`). Pas de serveur de courriel : les comptes sont
confirmés d'office, d'où la fermeture des inscriptions.

## Serveur MCP

`supabase/functions/mcp` : outils `lister_projets`, `contexte_projet`, `prochaine_tache`, `deposer_resultat`,
`ajouter_note`, `creer_tache`, `creer_projet`, `modifier_projet`. Chaque appel utilise le jeton OAuth de l'utilisateur
(RLS), sauf les créations et la modification de projet : la base refuse à un connecteur d'écrire directement le dépôt et
les textes repris dans les consignes, donc la fonction les écrit avec le rôle serveur, limitées à l'utilisateur identifié.

```bash
cd supabase/functions/mcp && deno test --allow-env --allow-read .
```

## Le Master et les chantiers

La page d'un projet s'ouvre sur la conversation « Master » : Claude Opus (réflexion moyenne) qui s'occupe de tout le
projet. Il discute avec Antoine, découpe le travail en **chantiers** (la table `tasks`), écrit le prompt de chacun et
les lance lui-même sur le serveur : les chantiers indépendants travaillent en même temps (jusqu'à 8 sessions Claude
Code selon les ressources libres), les autres attendent en file. Chaque chantier a sa branche `ia-master/<id>-<titre>`, sa PR et sa conversation de
travail (lue en lecture).

- **Nombre de places**, communes à tous les projets. Le **maximum** est fixé au démarrage du moteur : 1 sous 3 Go de
  mémoire, 8 à partir de 4 processeurs et environ 16 Go, sinon 2 (2 aussi si la mesure échoue). La variable
  `IA_MASTER_CHANTIERS` (1 à 8) impose ce maximum ; `IA_MASTER_PARALLELE=1` (petites machines) garde une seule place.
  - 3 places de base (moins si le maximum est plus petit). De la 4e à la 8e, un chantier ne démarre que si la mémoire
    disponible couvre 4 Go de réserve (Supabase et système) plus 1,5 Go pour la session, et si la charge sur une minute
    ne dépasse pas 0,75 par processeur. Un seul démarrage supplémentaire par minute, car la mémoire d'une session monte
    après son lancement. Ces seuils (`EXTRA_SLOT_LIMITS`, `packages/core/src/chantiers.ts`) sont des choix prudents,
    pas des mesures.
  - Mesure impossible (Windows par exemple) : 3 places. Un chantier en cours n'est jamais coupé si la mesure baisse.
  - Le moteur publie dans `engines.max_chantiers` le nombre de places utilisables en ce moment (jamais moins que les
    chantiers en cours), seulement quand il change ; l'écran Agents, l'estimation de fin et le Master le lisent. Tant
    que la migration `20261224100000_huit_places_chantiers.sql` n'est pas appliquée, il en publie 3 au plus.

- Le Master agit par des blocs balisés (`chantier`, `corriger`, `fusionner`, `fermer`, `note`, `question`) que le
  **moteur** analyse une fois sa réponse terminée (`packages/core/src/master-blocks.ts`, `engine/src/master-actions.ts`).
  L'app les montre comme de petites cartes avec leur état.
- Le moteur clone le dépôt, lance Claude Code avec le kit, committe, pousse la branche et ouvre la PR
  (`engine/src/worker.ts`, `engine/src/git.ts`), puis poste le rapport dans la conversation du Master, qui répond tout seul.
- **Jeton GitHub** : il ne passe que par `git -c http.extraheader=…` le temps d'une commande. Jamais sur le disque
  (`.git/config`), jamais dans l'environnement de Claude Code, jamais dans les journaux (`engine/src/redact.ts`).
- **Fusion** : action `merge` de la fonction `github`, qui relit tout sur GitHub (PR ouverte, sans conflit, tous les tests
  réussis, « Fusion automatique » activée pour le projet) et fusionne en squash. Si les tests tournent encore, le
  moteur réessaie.
- Bascule de compte Claude 1 ↔ 2 quand une limite est atteinte ; jamais Gemini automatiquement.
- Migration : `supabase/migrations/20261209150000_master_chantiers.sql` (les anciennes parties deviennent des chantiers).

## Lancement par API (canal B)

`supabase/functions/run-task` : l'app envoie `{ task_id, model_id }`, la fonction vérifie que le compte
appartient à l'utilisateur (RLS), contrôle le budget mensuel pour les API payantes, déchiffre la clé côté
serveur, appelle le modèle (SDK Anthropic pour Claude, Vercel AI SDK pour Gemini) et enregistre le résultat.

## Notifications (web push, gratuites)

`supabase/functions/push` + `apps/app/public/sw.js` : Réglages > Notifications abonne l'appareil et règle chaque
type (réponse d'IA, à toi de jouer, rapport de chantier, PR fusionnée, panne, limite atteinte, remise à zéro). Rien à configurer : la fonction
génère elle-même ses clés VAPID au premier appel, la migration génère le secret partagé avec Postgres (table
`push_config`, réservée au `service_role`), et la fonction y inscrit son adresse. Les déclencheurs Postgres
préviennent la fonction via `pg_net`, et `pg_cron` la réveille chaque minute (pannes, remises à zéro).
Sur iPhone, l'app doit d'abord être ajoutée à l'écran d'accueil (iOS 16.4 ou plus).

**Application Android (Firebase Cloud Messaging, en direct, sans le service d'Expo).** Réglages > Notifications >
« Activer sur ce téléphone » demande la permission Android, lit le jeton Firebase de l'appareil
(`getDevicePushTokenAsync`) et l'enregistre (table `fcm_tokens`, fonction `register_fcm_token`). La fonction `push`
envoie alors chaque notification aux navigateurs (web push) et aux téléphones (FCM HTTP v1, jeton d'accès obtenu
par un JWT signé avec le compte de service), avec les mêmes réglages par type. Les jetons que Firebase déclare périmés
(`UNREGISTERED`, `NOT_FOUND`) sont supprimés. Toucher une notification ouvre l'écran concerné (seulement un chemin
interne de l'app, comme dans `sw.js`). À configurer une seule fois (rien dans le dépôt) :

1. Créer un projet Firebase, y ajouter une application Android de package `com.arcaos69.iamaster`.
2. Secret GitHub **`GOOGLE_SERVICES_JSON`** : tout le contenu du fichier `google-services.json` de cette application.
   Le workflow « Application Android » l'écrit hors du dépôt avant `expo prebuild`, sans l'afficher.
3. Secret Supabase (Edge Functions > Secrets) **`FCM_SERVICE_ACCOUNT`** : le fichier JSON d'un compte de service
   Firebase (Paramètres du projet > Comptes de service > Générer une clé privée), en entier.
4. Refabriquer l'application (workflow « Application Android ») et la réinstaller.

Sans `GOOGLE_SERVICES_JSON`, l'APK se construit quand même, sans notifications ; Réglages le dit clairement. Sans
`FCM_SERVICE_ACCOUNT`, la fonction `push` ignore les téléphones sans erreur (le web push continue).

**Application PC (Windows), sans serveur ni secret.** Le web push ne marche pas dans Electron : tant que l'app est
ouverte (fenêtre réduite dans la barre des tâches comprise), `apps/app/src/lib/desktop-notifications.ts` écoute la
connexion temps réel de Supabase (`tasks`, `chat_messages`) et affiche une notification Windows (API `Notification`).
Détection pure et testée dans `packages/core/src/desktop-notifications.ts`. Au clic, la fenêtre revient au premier
plan (petit pont `focusWindow` du preload, vérifié côté processus principal) puis l'app ouvre la page (chemin interne
seulement, comme `sw.js`).
- Couverts : réponse d'IA, à toi de jouer (chantier à relire, question du Master), rapport de chantier, PR fusionnée,
  chantier en échec. Mêmes interrupteurs par type que le web (`notification_prefs`), plus l'interrupteur
  « Notifications sur ce PC » propre à l'ordinateur (stockage local) et un bouton « Notification de test » local.
- Non couverts : panne, limite atteinte, remise à zéro (calculées par le serveur à l'heure, sans ligne qui change à
  écouter).
- Rien au premier chargement (état de départ mémorisé), un événement ne s'affiche qu'une fois, et rien quand la
  fenêtre a le focus. Application fermée : aucune notification ; pour cela, utiliser le site dans un navigateur.

```bash
cd supabase/functions/push && deno test --allow-env --allow-read .
```

## Application PC (Windows)

`desktop/` (Electron, hors des workspaces, avec son propre `package-lock.json`) embarque l'export web et l'affiche
dans sa fenêtre. Pour la construire : `npm ci && npm run build:web` à la racine, puis, sur un PC Windows,
`cd desktop && npm ci && npm run build` (installateur : `desktop/dist/IA-Master-Installation.exe`).
Le workflow « Application Windows » l'essaie sur chaque PR et, sur `main`, le publie dans la release au tag fixe
`bureau` (`latest.yml` en dernier). Cette release est une pré-version, jamais marquée « latest » : ce lien-là reste
celui du moteur. Les applications installées ne lisent que le tag `bureau` et s'y mettent à jour toutes seules.
L'installateur n'est pas signé : Windows affiche un avertissement.

## Installer l'app

- **Ordinateur et mobile (web)** : ouvrir le site, puis « Installer l'application » dans Chrome/Edge, ou
  « Partager > Sur l'écran d'accueil » dans Safari (manifeste PWA dans `apps/app/public`).
- **Application Android (fichier .apk)** : fabriquée par GitHub, sans compte Expo. Sur ton téléphone :
  1. Ouvre le site IA Master, va dans Réglages > Applications, touche « Application Android » (ou ouvre
     `https://github.com/Arcaos69/IA-Master/releases/download/android/IA-Master.apk`).
  2. Si Android le demande, autorise ton navigateur à installer des applications (« Autoriser depuis cette source »).
  3. Ouvre le fichier téléchargé et touche « Installer ».

  Ensuite, l'app regarde au démarrage s'il existe une version plus récente et affiche un bandeau « Mettre à jour ».
  Les notifications Android demandent un projet Firebase : secrets `GOOGLE_SERVICES_JSON` (GitHub) et
  `FCM_SERVICE_ACCOUNT` (Supabase), voir la section « Notifications ». Sans eux, l'app marche mais sans notifications.
- **App iPhone** : pas encore (compte Apple Developer nécessaire).
- Icônes : `python3 apps/app/scripts/generate-icons.py`.

### Fabrication de l'APK (workflow « Application Android »)

`.github/workflows/application-android.yml` lance `expo prebuild --platform android` (le dossier `android/` n'est
jamais dans le dépôt), puis Gradle `assembleRelease`. Le numéro de version Android (`versionCode`) vaut le numéro de
construction GitHub (`ANDROID_VERSION_CODE`, lu par `apps/app/app.config.js`) : il augmente à chaque fois.
En pull request, l'APK est construit avec des valeurs factices, sans signature officielle ni publication. Sur `main`,
il est signé avec la clé secrète puis publié dans la release au tag fixe `android` (pré-version, jamais « latest » :
le lien du moteur et la release `bureau` ne bougent pas), avec `version.json` (numéro et date) que l'app lit pour
proposer les mises à jour. Sur `main`, la construction échoue avec un message clair si un secret de signature manque.

### Créer la clé de signature Android (une seule fois, sous Windows)

Android n'accepte une mise à jour que si l'APK est signé par **la même clé** que la version déjà installée. Cette
clé est secrète : le dépôt est public, elle ne doit **jamais** y être ajoutée, ni envoyée dans un chat. Elle vit
seulement dans les secrets GitHub (et dans une sauvegarde à toi). Si tu la perds, il faudra désinstaller l'app puis
la réinstaller.

1. Ouvre PowerShell (menu Démarrer > « PowerShell ») et installe Java : `winget install Microsoft.OpenJDK.17`.
   Ferme puis rouvre PowerShell.
2. Va dans un dossier à toi, hors du dépôt : `cd $HOME\Documents`.
3. Choisis un mot de passe long (lettres et chiffres seulement) et note-le dans ton gestionnaire de mots de passe.
   Crée la clé en remplaçant `MOTDEPASSE` par ce mot de passe (une seule commande, sur une seule ligne) :
   `keytool -genkeypair -keystore ia-master.jks -alias ia-master -keyalg RSA -keysize 2048 -validity 10000 -storetype PKCS12 -dname "CN=IA Master" -storepass MOTDEPASSE -keypass MOTDEPASSE`
4. Le fichier `ia-master.jks` est créé. **Fais-en tout de suite une copie de sauvegarde** (clé USB ou coffre de mots de
   passe) : c'est ta seule copie.
5. Copie son contenu en texte : `[Convert]::ToBase64String([IO.File]::ReadAllBytes("$PWD\ia-master.jks")) | Set-Clipboard`
   (le `$PWD\` est nécessaire : `[IO.File]` ne suit pas le dossier courant de PowerShell). Le workflow tolère les espaces et
   retours à la ligne ajoutés au collage, et affiche un message clair si la clé, le mot de passe ou l'alias est faux.
6. Sur GitHub, ouvre le dépôt, puis Settings > Secrets and variables > Actions > « New repository secret ».
   Crée ces 4 secrets (nom exact, puis valeur) :
   - `ANDROID_KEYSTORE_BASE64` : colle ce que tu as copié à l'étape 5 (Ctrl+V) ;
   - `ANDROID_KEYSTORE_PASSWORD` : ton mot de passe ;
   - `ANDROID_KEY_ALIAS` : `ia-master` ;
   - `ANDROID_KEY_PASSWORD` : le même mot de passe.
7. Vide le presse-papiers (copie un mot au hasard) et ne mets jamais `ia-master.jks` dans le dépôt.
8. Relance le workflow « Application Android » (Actions > Application Android > Run workflow, branche `main`) : au
   bout de quelques minutes, l'APK est dans la release « android ».
