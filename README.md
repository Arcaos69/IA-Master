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
