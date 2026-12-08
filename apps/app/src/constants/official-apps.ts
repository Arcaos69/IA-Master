import type { AiProvider } from '@ia-master/core';

/** Apps officielles ouvertes par la passerelle copier/coller (canal C). Aucune connexion n'est automatisée. */
export const OFFICIAL_APPS: { provider: AiProvider; label: string; url: string; defaultModel: string }[] = [
  { provider: 'anthropic', label: 'Claude', url: 'https://claude.ai/new', defaultModel: 'claude' },
  { provider: 'google', label: 'Gemini', url: 'https://gemini.google.com/app', defaultModel: 'gemini' },
  { provider: 'mistral', label: 'Le Chat (Mistral)', url: 'https://chat.mistral.ai/chat', defaultModel: 'mistral' },
];
