// Lancer : deno test --allow-env --allow-read supabase/functions/run-task/
import { assert, fakeDb, type Row } from '../_shared/fake-db.ts';
import type { Generate } from './providers.ts';
import { RunError, runTask } from './run.ts';

const P = '11111111-1111-4111-8111-111111111111';
const T = '22222222-2222-4222-8222-222222222222';
const base = { owner_id: 'u', created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z' };

function seed(accounts: Row[] = [], runs: Row[] = []): Record<string, Row[]> {
  return {
    projects: [{ ...base, id: P, name: 'Site vitrine', goal: 'Lancer le site.', context_summary: '', status: 'active', color: 'ocre', repo_url: '', claude_kit: true }],
    tasks: [{ ...base, id: T, project_id: P, title: 'Comparer 3 hébergeurs', description: '', kind: 'research', status: 'todo', position: 0 }],
    notes: [],
    runs,
    provider_accounts: accounts,
  };
}

const geminiKey = { ...base, id: 'a-google', provider: 'google', kind: 'api_key', label: 'Gemini gratuit', key_hint: 'abcd', monthly_budget_usd: 0 };
const claudeKey = (budget: number) => ({ ...base, id: 'a-claude', provider: 'anthropic', kind: 'api_key', label: 'Claude API', key_hint: 'wxyz', monthly_budget_usd: budget });

const calls: Parameters<Generate>[0][] = [];
const generate: Generate = (args) => {
  calls.push(args);
  return Promise.resolve({ text: 'Voici la comparaison.', inputTokens: 1_000_000, outputTokens: 100_000 });
};
const readKey = (id: string) => Promise.resolve(`cle-de-${id}`);

async function expectError(p: Promise<unknown>, status: number, pattern: RegExp) {
  try {
    await p;
  } catch (e) {
    assert(e instanceof RunError, `RunError attendu, reçu ${e}`);
    assert(e.status === status, `statut ${e.status} au lieu de ${status}`);
    assert(pattern.test(e.message), e.message);
    return;
  }
  throw new Error('aurait dû échouer');
}

Deno.test('Gemini gratuit : enregistre le résultat, coût 0, tâche à valider', async () => {
  const db = seed([geminiKey]);
  calls.length = 0;
  const out = await runTask({ db: fakeDb(db) as never, readKey, generate, taskId: T, modelId: 'gemini-3.8-flash' });
  assert(out.cost_usd === 0, JSON.stringify(out));
  assert(calls[0].apiModel === 'gemini-3.8-flash' && calls[0].apiKey === 'cle-de-a-google', JSON.stringify(calls[0]));
  assert(calls[0].prompt.includes('# Ta tâche : Comparer 3 hébergeurs'), 'consigne');
  assert(db.runs.length === 1 && db.runs[0].channel === 'api' && db.runs[0].account_id === 'a-google', JSON.stringify(db.runs));
  assert(db.tasks[0].status === 'review', 'statut');
});

Deno.test('sans clé enregistrée : refus clair', async () => {
  await expectError(runTask({ db: fakeDb(seed()) as never, readKey, generate, taskId: T, modelId: 'gemini-3.8-flash' }), 400, /Aucune clé API/);
});

Deno.test('modèle sans accès API : refus', async () => {
  await expectError(runTask({ db: fakeDb(seed([geminiKey])) as never, readKey, generate, taskId: T, modelId: 'mistral-le-chat' }), 400, /par API/);
});

Deno.test('Claude payant avec budget 0 € : bloqué avant l’appel', async () => {
  calls.length = 0;
  await expectError(
    runTask({ db: fakeDb(seed([claudeKey(0)])) as never, readKey, generate, taskId: T, modelId: 'claude-opus-5-6' }),
    402,
    /Budget mensuel atteint/,
  );
  assert(calls.length === 0, 'aucun appel ne doit partir');
});

Deno.test('Claude payant sous le budget : coût calculé', async () => {
  const db = seed([claudeKey(20)], [{ ...base, id: 'r0', account_id: 'a-claude', cost_usd: 5, created_at: '2026-12-02T00:00:00Z' }]);
  const out = await runTask({ db: fakeDb(db) as never, readKey, generate, taskId: T, modelId: 'claude-opus-5-6', now: new Date('2026-12-07T12:00:00Z') });
  assert(out.cost_usd === 6, JSON.stringify(out));
});

Deno.test('ancien identifiant claude-opus-5-5 : retrouve Opus 5.6', async () => {
  const db = seed([claudeKey(20)]);
  calls.length = 0;
  const out = await runTask({ db: fakeDb(db) as never, readKey, generate, taskId: T, modelId: 'claude-opus-5-5', now: new Date('2026-12-07T12:00:00Z') });
  assert(out.cost_usd === 6, JSON.stringify(out));
  assert(calls[0].apiModel === 'claude-opus-5-6', JSON.stringify(calls[0]));
  assert(db.runs[0].model_id === 'claude-opus-5-6' && db.tasks[0].chosen_model_id === 'claude-opus-5-6', 'id enregistré = id actuel');
});

Deno.test('le budget ne compte que le mois en cours', async () => {
  const db = seed([claudeKey(10)], [{ ...base, id: 'r0', account_id: 'a-claude', cost_usd: 50, created_at: '2026-11-30T23:00:00Z' }]);
  const out = await runTask({ db: fakeDb(db) as never, readKey, generate, taskId: T, modelId: 'claude-sonnet-5-6', now: new Date('2026-12-07T12:00:00Z') });
  assert(out.cost_usd === 3, JSON.stringify(out));
});
