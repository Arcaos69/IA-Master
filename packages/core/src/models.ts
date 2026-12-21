// Catalogue des modèles connus d'IA Master. Mis à jour à la main quand l'offre change :
// jamais codé en dur ailleurs. Les notes (0 à 5) sont une estimation de départ, ajustée ensuite
// par les avis 👍/👎 d'Antoine (voir recommend.ts).
//
// Vérifié le 07/12/2026 (moteur local : 08/12/2026) (prix API Claude : tarifs Anthropic, contexte 1M) :
// - Claude Pro inclut Opus 5.6, Sonnet 5.6 (sortis le 21/12/2026) et Haiku 5.5 ; Fable 5.2 est facturé à l'usage.
//   Les 5.5 existent encore chez Anthropic mais ne sont plus proposés : leurs anciens identifiants
//   restent reconnus via MODEL_ALIASES (données déjà enregistrées).
// - Google AI Plus donne Gemini 4 Hydrogen dans l'app Gemini (contexte 128k), sans crédits API.
// - API Gemini gratuite : gemini-3.8-flash, gemini-3.5-flash-lite… ; les données de l'offre gratuite
//   peuvent servir à entraîner les modèles de Google.
import type { AiProvider, EngineTool, TaskKind, WorkChannel } from './domain.ts';

/** Ce qu'il faut posséder pour emprunter un accès. */
export type AccessRequirement = 'subscription' | 'api_key' | 'none';

export type AccessRoute = {
  channel: WorkChannel;
  requires: AccessRequirement;
  /** included : compris dans un abonnement ; free : gratuit ; paid : facturé à l'usage. */
  cost: 'included' | 'free' | 'paid';
  /** Vrai si le fournisseur peut entraîner ses modèles sur les données envoyées par cet accès. */
  trainsOnData?: boolean;
  /** Taille de contexte utilisable par cet accès, en milliers de tokens. */
  contextK: number;
  /** Pour channel = 'api' : identifiant du modèle chez le fournisseur. */
  apiModel?: string;
  /** Pour channel = 'local_engine' : outil officiel qui fait tourner le modèle. */
  engineTool?: EngineTool;
  /** Pour channel = 'local_engine' : nom du modèle pour cet outil (absent = modèle par défaut). */
  engineModel?: string;
  /** Pour cost = 'paid' : prix en dollars par million de tokens. */
  priceUsdPerMTok?: { input: number; output: number };
};

export type ModelProfile = {
  id: string;
  label: string;
  provider: AiProvider;
  /** Note de 0 (inadapté) à 5 (excellent) par type de tâche. */
  strengths: Record<TaskKind, number>;
  /** 1 (lent) à 5 (très rapide). */
  speed: number;
  routes: AccessRoute[];
};

export const MODEL_CATALOG: ModelProfile[] = [
  {
    id: 'claude-opus-5-6',
    label: 'Claude Opus 5.6',
    provider: 'anthropic',
    strengths: { code: 5, writing: 5, document_analysis: 5, research: 4, brainstorming: 5, translation: 5, image: 0, other: 5 },
    speed: 2,
    routes: [
      { channel: 'local_engine', requires: 'subscription', cost: 'included', contextK: 200, engineTool: 'claude', engineModel: 'opus' },
      { channel: 'subscription_mcp', requires: 'subscription', cost: 'included', contextK: 200 },
      { channel: 'manual', requires: 'subscription', cost: 'included', contextK: 200 },
      { channel: 'api', requires: 'api_key', cost: 'paid', contextK: 1000, apiModel: 'claude-opus-5-6', priceUsdPerMTok: { input: 4, output: 20 } },
    ],
  },
  {
    id: 'claude-sonnet-5-6',
    label: 'Claude Sonnet 5.6',
    provider: 'anthropic',
    strengths: { code: 4, writing: 4, document_analysis: 4, research: 4, brainstorming: 4, translation: 5, image: 0, other: 4 },
    speed: 4,
    routes: [
      { channel: 'local_engine', requires: 'subscription', cost: 'included', contextK: 200, engineTool: 'claude', engineModel: 'sonnet' },
      { channel: 'subscription_mcp', requires: 'subscription', cost: 'included', contextK: 200 },
      { channel: 'manual', requires: 'subscription', cost: 'included', contextK: 200 },
      { channel: 'api', requires: 'api_key', cost: 'paid', contextK: 1000, apiModel: 'claude-sonnet-5-6', priceUsdPerMTok: { input: 2, output: 10 } },
    ],
  },
  {
    id: 'claude-haiku-5-5',
    label: 'Claude Haiku 5.5',
    provider: 'anthropic',
    strengths: { code: 3, writing: 3, document_analysis: 3, research: 2, brainstorming: 3, translation: 4, image: 0, other: 3 },
    speed: 5,
    routes: [
      { channel: 'local_engine', requires: 'subscription', cost: 'included', contextK: 200, engineTool: 'claude', engineModel: 'haiku' },
      { channel: 'subscription_mcp', requires: 'subscription', cost: 'included', contextK: 200 },
      { channel: 'manual', requires: 'subscription', cost: 'included', contextK: 200 },
      // Prix jusqu'à 100k tokens d'entrée (0,50 $ / 2,50 $ au-delà).
      { channel: 'api', requires: 'api_key', cost: 'paid', contextK: 1000, apiModel: 'claude-haiku-5-5', priceUsdPerMTok: { input: 0.1, output: 0.5 } },
    ],
  },
  {
    id: 'claude-fable-5-2',
    label: 'Claude Fable 5.2',
    provider: 'anthropic',
    strengths: { code: 5, writing: 5, document_analysis: 5, research: 5, brainstorming: 5, translation: 5, image: 0, other: 5 },
    speed: 1,
    // Non inclus dans Claude Pro : facturé à l'usage, donc écarté tant que le budget est à 0 €.
    routes: [
      { channel: 'api', requires: 'api_key', cost: 'paid', contextK: 1000, apiModel: 'claude-fable-5-2', priceUsdPerMTok: { input: 8, output: 40 } },
    ],
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    provider: 'google',
    strengths: { code: 4, writing: 4, document_analysis: 4, research: 5, brainstorming: 4, translation: 4, image: 4, other: 4 },
    speed: 4,
    routes: [
      // L'app Gemini (Google AI Plus) : la recherche Google et la génération d'images y sont intégrées.
      // Antigravity CLI (abonnement Google, à la place de Gemini CLI depuis le 18/06/2026).
      { channel: 'local_engine', requires: 'subscription', cost: 'included', contextK: 128, engineTool: 'antigravity' },
      { channel: 'manual', requires: 'subscription', cost: 'included', contextK: 128 },
      { channel: 'api', requires: 'api_key', cost: 'free', trainsOnData: true, contextK: 1000, apiModel: 'gemini-4-hydrogen' },
    ],
  },
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    provider: 'google',
    strengths: { code: 3, writing: 3, document_analysis: 4, research: 3, brainstorming: 3, translation: 4, image: 0, other: 3 },
    speed: 5,
    routes: [
      { channel: 'api', requires: 'api_key', cost: 'free', trainsOnData: true, contextK: 1000, apiModel: 'gemini-3.8-flash' },
    ],
  },
  {
    id: 'mistral-le-chat',
    label: 'Le Chat (Mistral)',
    provider: 'mistral',
    strengths: { code: 3, writing: 4, document_analysis: 3, research: 3, brainstorming: 3, translation: 4, image: 3, other: 3 },
    speed: 5,
    routes: [{ channel: 'manual', requires: 'none', cost: 'free', trainsOnData: true, contextK: 128 }],
  },
];

/** Anciens identifiants encore présents en base (messages, avis, choix, runs) → identifiant actuel. */
export const MODEL_ALIASES: Record<string, string> = {
  'claude-opus-5-5': 'claude-opus-5-6',
  'claude-sonnet-5-5': 'claude-sonnet-5-6',
};

/** Identifiant actuel d'un modèle ; un identifiant inconnu ou déjà actuel reste tel quel. */
export function canonicalModelId(id: string): string;
export function canonicalModelId(id: string | null | undefined): string | null | undefined;
export function canonicalModelId(id: string | null | undefined): string | null | undefined {
  return id && Object.prototype.hasOwnProperty.call(MODEL_ALIASES, id) ? MODEL_ALIASES[id] : id;
}

export function findModel(id: string | null | undefined): ModelProfile | undefined {
  const canonical = canonicalModelId(id);
  return MODEL_CATALOG.find((m) => m.id === canonical);
}

/** Coût estimé d'un appel, en dollars (0 pour un accès inclus ou gratuit). */
export function estimateCostUsd(route: AccessRoute, inputTokens: number, outputTokens: number): number {
  if (route.cost !== 'paid' || !route.priceUsdPerMTok) return 0;
  return (inputTokens * route.priceUsdPerMTok.input + outputTokens * route.priceUsdPerMTok.output) / 1_000_000;
}
