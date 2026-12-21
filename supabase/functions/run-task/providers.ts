// Appels aux fournisseurs. Claude passe par le SDK officiel Anthropic, Gemini par le Vercel AI SDK.
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import Anthropic from '@anthropic-ai/sdk';
import type { AiProvider } from '@ia-master/core';
import { generateText } from 'ai';

export type Generation = { text: string; inputTokens: number; outputTokens: number };
export type Generate = (args: {
  provider: AiProvider;
  apiModel: string;
  apiKey: string;
  prompt: string;
}) => Promise<Generation>;

const MAX_OUTPUT_TOKENS = 16000;
// Modèles Claude qui acceptent le repli automatique côté serveur en cas de refus.
const WITH_FALLBACK = new Set([
  'claude-opus-5-6',
  'claude-sonnet-5-6',
  'claude-fable-5-2',
  // Anciens identifiants, encore acceptés.
  'claude-opus-5-5',
  'claude-sonnet-5-5',
]);

async function generateClaude(apiModel: string, apiKey: string, prompt: string): Promise<Generation> {
  const client = new Anthropic({ apiKey });
  const response = await client.beta.messages.create({
    model: apiModel,
    max_tokens: MAX_OUTPUT_TOKENS,
    thinking: { type: 'adaptive' },
    output_config: { effort: 'high' },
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

async function generateGemini(apiModel: string, apiKey: string, prompt: string): Promise<Generation> {
  const google = createGoogleGenerativeAI({ apiKey });
  const result = await generateText({
    model: google(apiModel),
    prompt,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
  });
  return {
    text: result.text.trim(),
    inputTokens: result.usage.inputTokens ?? 0,
    outputTokens: result.usage.outputTokens ?? 0,
  };
}

export const generate: Generate = ({ provider, apiModel, apiKey, prompt }) => {
  switch (provider) {
    case 'anthropic':
      return generateClaude(apiModel, apiKey, prompt);
    case 'google':
      return generateGemini(apiModel, apiKey, prompt);
    default:
      throw new Error(`Fournisseur pas encore pris en charge par l’API : ${provider}`);
  }
};
