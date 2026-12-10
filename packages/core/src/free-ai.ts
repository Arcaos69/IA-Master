// Catalogue des IA gratuites qu'Antoine peut ajouter (bouton « Ajouter une IA »). Règle : uniquement des offres
// gratuites, sans carte bancaire. Les quantités sont des ordres de grandeur annoncés par les services.
import type { ApiTool } from './domain.ts';

type Common = {
  name: string;
  /** Ce à quoi cette IA est bonne, en une phrase simple. */
  specialty: string;
  /** Ce que donne l'offre gratuite. */
  freeAccess: string;
  /** Page où créer la clé ou le compte. */
  url: string;
};

export type FreeAi =
  | (Common & { id: ApiTool; status: 'disponible' })
  | (Common & { id: 'mistral' | 'copilot'; status: 'bientôt' });

export const FREE_AI_CATALOG: readonly FreeAi[] = [
  {
    id: 'groq',
    name: 'Groq',
    specialty: 'La vitesse : résumés, traductions et petites questions.',
    freeAccess: 'Clé gratuite, sans carte bancaire : environ 1 000 demandes par jour.',
    url: 'https://console.groq.com/keys',
    status: 'disponible',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    specialty: 'Le choix : plusieurs modèles gratuits (Nemotron pour réfléchir, Gemma pour rédiger). La liste change souvent.',
    freeAccess: 'Clé gratuite, sans carte bancaire : environ 50 demandes par jour, modèles « :free » seulement.',
    url: 'https://openrouter.ai/keys',
    status: 'disponible',
  },
  {
    id: 'mistral',
    name: 'Mistral',
    specialty: 'Le français et la rédaction.',
    freeAccess: 'Offre gratuite.',
    url: 'https://console.mistral.ai',
    status: 'bientôt',
  },
  {
    id: 'copilot',
    name: 'GitHub Copilot',
    specialty: 'Le code.',
    freeAccess: 'Offre gratuite limitée avec un compte GitHub.',
    url: 'https://github.com/features/copilot',
    status: 'bientôt',
  },
];
