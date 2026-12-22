// Appel à l'API Claude (SDK officiel Anthropic). À part de providers.ts pour être testé sans les autres SDK.
import Anthropic from '@anthropic-ai/sdk';

import type { Generation } from './providers.ts';

export const MAX_OUTPUT_TOKENS = 16000;
/** Effort demandé à l'API Claude : moyen, le niveau conseillé pour Opus et Sonnet 5.6. */
export const CLAUDE_API_EFFORT = 'medium' as const;
// Modèles Claude qui acceptent le repli automatique côté serveur en cas de refus.
const WITH_FALLBACK = new Set([
  'claude-opus-5-6',
  'claude-sonnet-5-6',
  'claude-fable-5-2',
  // Anciens identifiants, encore acceptés.
  'claude-opus-5-5',
  'claude-sonnet-5-5',
]);

export async function generateClaude(apiModel: string, apiKey: string, prompt: string): Promise<Generation> {
  const client = new Anthropic({ apiKey });
  const response = await client.beta.messages.create({
    model: apiModel,
    max_tokens: MAX_OUTPUT_TOKENS,
    thinking: { type: 'adaptive' },
    output_config: { effort: CLAUDE_API_EFFORT },
    ...(WITH_FALLBACK.has(apiModel)
      ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }
      : {}),
    messages: [{ role: 'user', content: prompt }],
  });
  if (response.stop_reason === 'refusal') {
    throw new Error('Claude a refusé cette demande.');
  }
  const text = response.content
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('')
    .trim();
  const suffix = response.stop_reason === 'max_tokens' ? '\n\n_(Réponse tronquée : limite de longueur atteinte.)_' : '';
  return {
    text: text + suffix,
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
  };
}
