// Moteur de recommandation v1 : règles transparentes + ajustement par les avis.
import type { AiProvider, EngineTool, TaskKind, WorkChannel } from './domain.ts';
import { LABELS } from './domain.ts';
import { canonicalModelId, MODEL_CATALOG, type AccessRoute, type ModelProfile } from './models.ts';

export type UserAccess = {
  /** Fournisseurs pour lesquels Antoine a un abonnement (Claude Pro, Google AI Plus…). */
  subscriptions: AiProvider[];
  /** Fournisseurs pour lesquels une clé API est enregistrée. */
  apiKeys: AiProvider[];
  /** Budget mensuel pour les API payantes, en dollars. 0 = jamais d'API payante. */
  monthlyBudgetUsd: number;
  /** Outils prêts sur un moteur local en ligne (vide ou absent : pas de moteur). */
  engineTools?: EngineTool[];
};

export type RecommendInput = {
  kind: TaskKind;
  /** Données sensibles : on écarte les accès qui entraînent les modèles sur les données envoyées. */
  sensitive?: boolean;
  /** Taille approximative du contexte nécessaire, en milliers de tokens. */
  contextK?: number;
  /** Ne garder que ces canaux (ex. ['api'] pour les lancements directs). */
  channels?: WorkChannel[];
  /** Avis passés par modèle pour ce type de tâche (👍 = up, 👎 = down). */
  feedback?: Record<string, { up: number; down: number }>;
};

export type Recommendation = {
  model: ModelProfile;
  route: AccessRoute;
  score: number;
  /** Pourquoi ce choix, en une phrase (sans le nom du modèle). */
  reason: string;
};

const CHANNEL_BONUS: Record<WorkChannel, number> = {
  local_engine: 12, // discussion directe dans IA Master, sur l'abonnement
  subscription_mcp: 10, // tout reste centralisé, sans copier/coller
  api: 6,
  manual: 0,
};
const COST_BONUS: Record<AccessRoute['cost'], number> = { included: 8, free: 5, paid: -10 };
const FEEDBACK_STEP = 4;
const FEEDBACK_CAP = 24; // au-delà d’environ 6 avis nets, peut faire perdre un point de note

function canUse(route: AccessRoute, model: ModelProfile, access: UserAccess, input: RecommendInput): boolean {
  if (route.requires === 'subscription' && !access.subscriptions.includes(model.provider)) return false;
  if (route.requires === 'api_key' && !access.apiKeys.includes(model.provider)) return false;
  if (route.cost === 'paid' && access.monthlyBudgetUsd <= 0) return false;
  if (input.sensitive && route.trainsOnData) return false;
  if (input.contextK && route.contextK < input.contextK) return false;
  if (input.channels && !input.channels.includes(route.channel)) return false;
  if (route.channel === 'local_engine' && !(route.engineTool && access.engineTools?.includes(route.engineTool))) {
    return false;
  }
  // Seuls les modèles Claude se branchent sur le connecteur MCP via Claude.ai / Claude Code.
  if (route.channel === 'subscription_mcp' && model.provider !== 'anthropic') return false;
  return true;
}

function routeScore(route: AccessRoute): number {
  return CHANNEL_BONUS[route.channel] + COST_BONUS[route.cost];
}

function feedbackScore(model: ModelProfile, input: RecommendInput): number {
  // Les avis enregistrés sous un ancien identifiant (ex. claude-opus-5-5) comptent pour le modèle actuel.
  let up = 0;
  let down = 0;
  let found = false;
  for (const [id, f] of Object.entries(input.feedback ?? {})) {
    if (canonicalModelId(id) !== model.id) continue;
    up += f.up;
    down += f.down;
    found = true;
  }
  if (!found) return 0;
  const f = { up, down };
  return Math.max(-FEEDBACK_CAP, Math.min(FEEDBACK_CAP, (f.up - f.down) * FEEDBACK_STEP));
}

function describe(model: ModelProfile, route: AccessRoute, input: RecommendInput, adj: number): string {
  const strength = model.strengths[input.kind];
  const level = strength >= 5 ? 'excellent' : strength >= 4 ? 'très bon' : strength >= 3 ? 'correct' : 'limité';
  const via =
    route.channel === 'local_engine'
      ? 'ton abonnement, directement dans IA Master'
      : route.channel === 'subscription_mcp'
      ? 'ton abonnement, via le connecteur'
      : route.channel === 'manual'
        ? route.cost === 'included'
          ? 'ton abonnement, dans l’app officielle'
          : 'l’app gratuite'
        : route.cost === 'free'
          ? 'l’API gratuite'
          : 'l’API payante';
  const parts = [`${level} en ${LABELS.taskKind[input.kind].toLowerCase()}`, `par ${via}`];
  if (adj > 0) parts.push('tes avis passés sont positifs');
  if (adj < 0) parts.push('tes avis passés sont mitigés');
  if (route.trainsOnData) parts.push('à éviter pour des données sensibles (offre gratuite)');
  const sentence = parts.join(', ');
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
}

/** Classe les modèles utilisables pour une tâche, du plus recommandé au moins recommandé. */
export function recommend(
  input: RecommendInput,
  access: UserAccess,
  catalog: ModelProfile[] = MODEL_CATALOG,
): Recommendation[] {
  const results: Recommendation[] = [];
  for (const model of catalog) {
    const strength = model.strengths[input.kind];
    if (strength <= 0) continue;
    const routes = model.routes.filter((r) => canUse(r, model, access, input));
    if (routes.length === 0) continue;
    const route = routes.reduce((best, r) => (routeScore(r) > routeScore(best) ? r : best));
    const adj = feedbackScore(model, input);
    const score = strength * 20 + routeScore(route) + adj + model.speed;
    results.push({ model, route, score, reason: describe(model, route, input, adj) });
  }
  return results.sort((a, b) => b.score - a.score);
}
