import { listTargets, recommend, type Recommendation, type TaskKind, type UserAccess } from '@ia-master/core';

import { listEngines } from '@/lib/chat';
import { listAccounts, loadFeedback } from '@/lib/data';

export type RecommendationContext = {
  access: UserAccess;
  feedback: Awaited<ReturnType<typeof loadFeedback>>;
  hasAccounts: boolean;
};

/** Charge ce dont le moteur a besoin : comptes déclarés (abonnements, clés) et avis passés. */
export async function loadRecommendationContext(): Promise<RecommendationContext> {
  const [accounts, feedback, engines] = await Promise.all([
    listAccounts(),
    loadFeedback(),
    listEngines().catch(() => []),
  ]);
  const engineTools = [...new Set(listTargets(engines).filter((t) => t.online).map((t) => t.profile.tool))];
  const subscriptions = [...new Set(accounts.filter((a) => a.kind === 'subscription').map((a) => a.provider))];
  const keyed = accounts.filter((a) => a.kind === 'api_key' && a.key_hint);
  return {
    access: {
      subscriptions,
      apiKeys: [...new Set(keyed.map((a) => a.provider))],
      monthlyBudgetUsd: keyed.reduce((sum, a) => sum + Number(a.monthly_budget_usd), 0),
      engineTools,
    },
    feedback,
    hasAccounts: accounts.length > 0 || engines.length > 0,
  };
}

export function recommendFor(ctx: RecommendationContext, kind: TaskKind): Recommendation[] {
  return recommend({ kind, feedback: ctx.feedback[kind] }, ctx.access);
}
