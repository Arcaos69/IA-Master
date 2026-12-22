// Appels aux fournisseurs. Claude passe par le SDK officiel Anthropic, Gemini par le Vercel AI SDK.
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import type { AiProvider } from '@ia-master/core';
import { generateText } from 'ai';

import { generateClaude, MAX_OUTPUT_TOKENS } from './claude.ts';

export type Generation = { text: string; inputTokens: number; outputTokens: number };
export type Generate = (args: {
  provider: AiProvider;
  apiModel: string;
  apiKey: string;
  prompt: string;
}) => Promise<Generation>;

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
