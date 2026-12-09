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

1. **Supabase** : créer un projet gratuit sur supabase.com, puis dans le tableau de bord :
   - *Authentication > OAuth Server* : activer le serveur OAuth 2.1, chemin d'autorisation `/oauth/consent`,
     inscription dynamique des clients activée ;
   - *Project Settings > JWT Keys* : passer aux clés de signature asymétriques (ES256 ou RS256) ;
   - *Authentication > URL Configuration* : Site URL = l'adresse du site web (étape 3).
2. **GitHub** (*Settings > Secrets and variables > Actions*) : créer `SUPABASE_ACCESS_TOKEN`,
   `SUPABASE_PROJECT_REF` et `SUPABASE_DB_PASSWORD`. Le workflow « Déployer Supabase » applique alors
   les migrations et déploie le serveur MCP à chaque mise à jour de `main`.
3. **Site web** : importer le dépôt sur Vercel (offre gratuite, `vercel.json` déjà prêt) et y définir
   `EXPO_PUBLIC_SUPABASE_URL` et `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
4. **Connecteur** : dans Claude.ai, *Paramètres > Connecteurs > Ajouter un connecteur personnalisé*, coller
   l'adresse affichée dans IA Master > Réglages (`https://<projet>.supabase.co/functions/v1/mcp`).
   À refaire sur chaque compte Claude, et dans Claude Code ou Gemini CLI si besoin.

## Serveur MCP

`supabase/functions/mcp` : outils `lister_projets`, `contexte_projet`, `prochaine_tache`, `deposer_resultat`,
`ajouter_note`, `creer_tache`. Chaque appel utilise le jeton OAuth de l'utilisateur, donc la RLS s'applique.

```bash
cd supabase/functions/mcp && deno test --allow-env --allow-read .
```

## Lancement par API (canal B)

`supabase/functions/run-task` : l'app envoie `{ task_id, model_id }`, la fonction vérifie que le compte
appartient à l'utilisateur (RLS), contrôle le budget mensuel pour les API payantes, déchiffre la clé côté
serveur, appelle le modèle (SDK Anthropic pour Claude, Vercel AI SDK pour Gemini) et enregistre le résultat.

## Notifications (web push, gratuites)

`supabase/functions/push` + `apps/app/public/sw.js` : Réglages > Notifications abonne l'appareil et règle chaque
type (réponse d'IA, partie à relire, panne, limite atteinte, remise à zéro). Rien à configurer : la fonction
génère elle-même ses clés VAPID au premier appel, la migration génère le secret partagé avec Postgres (table
`push_config`, réservée au `service_role`), et la fonction y inscrit son adresse. Les déclencheurs Postgres
préviennent la fonction via `pg_net`, et `pg_cron` la réveille chaque minute (pannes, remises à zéro).
Sur iPhone, l'app doit d'abord être ajoutée à l'écran d'accueil (iOS 16.4 ou plus).

```bash
cd supabase/functions/push && deno test --allow-env --allow-read .
```

## Installer l'app

- **Ordinateur et mobile (web)** : ouvrir le site, puis « Installer l'application » dans Chrome/Edge, ou
  « Partager > Sur l'écran d'accueil » dans Safari (manifeste PWA dans `apps/app/public`).
- **App native Android / iPhone** : `cd apps/app && npx eas-cli@latest build --profile apercu`
  (compte Expo gratuit requis ; pour iPhone, un compte Apple Developer est nécessaire). Définir
  `EXPO_PUBLIC_SUPABASE_URL` et `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` dans les variables d'environnement EAS.
- Icônes : `python3 apps/app/scripts/generate-icons.py`.
