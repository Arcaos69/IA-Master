// Canal B : lance une tâche directement par API avec la clé chiffrée d'Antoine.
import { buildTaskPrompt, type Database, estimateCostUsd, findModel } from '@ia-master/core';
import type { SupabaseClient } from '@supabase/supabase-js';

import type { Generate } from './providers.ts';

type Db = SupabaseClient<Database>;

export class RunError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

function check<R extends { data: unknown; error: unknown }>(result: R, notFound: string): NonNullable<R['data']> {
  if (result.error || result.data === null || result.data === undefined) throw new RunError(notFound, 404);
  return result.data as NonNullable<R['data']>;
}

export async function runTask(deps: {
  /** Client de l'utilisateur : la RLS limite tout à ses propres données. */
  db: Db;
  /** Déchiffre la clé d'un compte (service_role uniquement). */
  readKey: (accountId: string) => Promise<string | null>;
  generate: Generate;
  taskId: string;
  modelId: string;
  now?: Date;
}) {
  const { db, taskId, modelId } = deps;

  const model = findModel(modelId);
  const route = model?.routes.find((r) => r.channel === 'api' && r.apiModel);
  if (!model || !route?.apiModel) throw new RunError('Ce modèle ne peut pas être lancé par API.');

  const task = check(await db.from('tasks').select('*').eq('id', taskId).single(), 'Tâche introuvable.');
  const [project, tasks, notes, accounts] = await Promise.all([
    db.from('projects').select('*').eq('id', task.project_id).single(),
    db.from('tasks').select('*').eq('project_id', task.project_id).order('position').order('created_at'),
    db.from('notes').select('*').eq('project_id', task.project_id).order('created_at', { ascending: false }).limit(5),
    db
      .from('provider_accounts')
      .select('*')
      .eq('provider', model.provider)
      .eq('kind', 'api_key')
      .not('key_hint', 'is', null)
      .order('created_at', { ascending: false }),
  ]);
  const account = check(accounts, 'Comptes introuvables.')[0];
  if (!account) throw new RunError(`Aucune clé API enregistrée pour ${model.label}.`);

  if (route.cost === 'paid') {
    const now = deps.now ?? new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
    const spent = check(
      await db.from('runs').select('cost_usd').eq('account_id', account.id).gte('created_at', monthStart),
      'Historique introuvable.',
    ).reduce((sum, r) => sum + Number(r.cost_usd ?? 0), 0);
    if (spent >= Number(account.monthly_budget_usd)) {
      throw new RunError(
        `Budget mensuel atteint pour « ${account.label} » (${spent.toFixed(2)} $ sur ${account.monthly_budget_usd} $).`,
        402,
      );
    }
  }

  const prompt = buildTaskPrompt({
    project: check(project, 'Projet introuvable.'),
    tasks: check(tasks, 'Tâches introuvables.'),
    notes: check(notes, 'Notes introuvables.'),
    task,
  });

  const apiKey = await deps.readKey(account.id);
  if (!apiKey) throw new RunError('Clé API illisible : enregistre-la à nouveau dans Réglages.');

  const result = await deps.generate({ provider: model.provider, apiModel: route.apiModel, apiKey, prompt });
  const cost = estimateCostUsd(route, result.inputTokens, result.outputTokens);

  const run = await db
    .from('runs')
    .insert({
      task_id: task.id,
      account_id: account.id,
      model_id: model.id,
      provider: model.provider,
      channel: 'api',
      prompt,
      output: result.text,
      input_tokens: result.inputTokens,
      output_tokens: result.outputTokens,
      cost_usd: cost,
    })
    .select('id')
    .single();
  if (run.error) throw new RunError(run.error.message, 500);
  const update = await db
    .from('tasks')
    .update({ status: 'review', chosen_model_id: model.id, channel: 'api' })
    .eq('id', task.id);
  if (update.error) throw new RunError(update.error.message, 500);

  return { run_id: run.data.id, cost_usd: cost };
}
