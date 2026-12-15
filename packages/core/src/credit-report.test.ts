import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ChatUsage } from './database.ts';
import {
  BIG_CONTEXT_TOKENS,
  buildCreditReport,
  compareSince,
  compareWeeks,
  formatCost,
  guessReason,
  MASTER_SUMMARY_MAX_CHARS,
  masterMessage,
  MASTER_SUMMARY_HEADER,
  quotaCost,
  snapshotOf,
  summaryForMaster,
  weightedCost,
  type CreditChat,
  type CreditInput,
  type CreditReply,
  type CreditTask,
  type CreditUserMessage,
} from './credit-report.ts';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const DAY = 24 * 3_600_000;
const iso = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();

function usage(extra: Partial<ChatUsage> = {}): ChatUsage {
  return { input_tokens: 10_000, output_tokens: 1000, ...extra };
}
const withQuota = (from: number, to: number, extra: Partial<ChatUsage> = {}): ChatUsage =>
  usage({ ...extra, quota: { profile_id: 'claude-1', seven_day: { from, to } } });

function task(id: string, over: Partial<CreditTask> = {}): CreditTask {
  return { id, title: `Chantier ${id}`, project_id: 'p1', run_state: 'merged', attempt: 1, worker_chat_id: `w-${id}`, finished_at: iso(1), ...over };
}
const workerChat = (id: string): CreditChat => ({ id: `w-${id}`, kind: 'worker', task_id: id, project_id: 'p1' });
const master: CreditChat = { id: 'm1', kind: 'master', task_id: null, project_id: 'p1' };

function input(over: Partial<CreditInput>): CreditInput {
  return { now: NOW, tasks: [], chats: [], replies: [], userMessages: [], ...over };
}

test('weightedCost : sortie et écriture de cache pèsent plus que la lecture de cache', () => {
  const read = weightedCost({ input_tokens: 10_000, cache_read_tokens: 10_000, output_tokens: 0 });
  const write = weightedCost({ input_tokens: 10_000, cache_write_tokens: 10_000, output_tokens: 0 });
  const out = weightedCost({ input_tokens: 0, output_tokens: 10_000 });
  assert.equal(read, 1);
  assert.equal(write, 12.5);
  assert.equal(out, 50);
  assert.equal(weightedCost(null), 0);
  assert.equal(weightedCost({ input_tokens: 100, cache_read_tokens: 5000 }), 0.01); // cache lu borné à l'entrée
});

test('quotaCost : hausse de la jauge 7 j, null sans mesure', () => {
  assert.equal(quotaCost(withQuota(10, 12.5)), 2.5);
  assert.equal(quotaCost(withQuota(20, 5)), 0);
  assert.equal(quotaCost(usage()), null);
  assert.equal(quotaCost({ quota: { profile_id: 'x', seven_day: { to: 4 } } }), null);
});

test('guessReason : conflit, tests, sinon correction', () => {
  assert.equal(guessReason('La fusion a un conflit dans a.ts'), 'conflit');
  assert.equal(guessReason('merge conflict'), 'conflit');
  assert.equal(guessReason('Le lint échoue sur le fichier'), 'tests');
  assert.equal(guessReason('la CI est rouge'), 'tests');
  assert.equal(guessReason('typecheck cassé'), 'tests');
  assert.equal(guessReason('Change la couleur du bouton'), 'correction');
  assert.equal(guessReason(null), 'correction');
  assert.equal(guessReason('Merci. ' + ' '.repeat(700) + 'conflit'), 'correction'); // seul le début compte
  assert.equal(guessReason('ancien et facile'), 'correction'); // « ci » dans un mot : pas la CI
});

test('l’unité est la jauge 7 j quand assez de réponses la mesurent, sinon les jetons pondérés', () => {
  const tasks = [task('a'), task('b'), task('c')];
  const chats = tasks.map((t) => workerChat(t.id));
  const measured = buildCreditReport(
    input({
      tasks,
      chats,
      replies: tasks.map((t, i) => ({ chat_id: `w-${t.id}`, created_at: iso(1 + i / 10), usage: withQuota(10, 12) })),
      userMessages: tasks.map((t) => ({ chat_id: `w-${t.id}`, created_at: iso(2) })),
    }),
  );
  assert.equal(measured.unit, 'quota');
  assert.equal(measured.totalCost, 6);
  assert.match(formatCost(measured.totalCost, measured.unit), /pts$/);

  const none = buildCreditReport(
    input({ tasks, chats, replies: tasks.map((t) => ({ chat_id: `w-${t.id}`, created_at: iso(1), usage: usage() })) }),
  );
  assert.equal(none.unit, 'weighted');
  assert.equal(none.totalCost, 3 * weightedCost(usage()));
  assert.match(formatCost(none.totalCost, none.unit), /unités$/);
});

test('unité quota : les réponses sans mesure sont converties avec le rapport observé', () => {
  const tasks = [task('a'), task('b'), task('c'), task('d')];
  const chats = tasks.map((t) => workerChat(t.id));
  const replies: CreditReply[] = [
    ...tasks.slice(0, 3).map((t) => ({ chat_id: `w-${t.id}`, created_at: iso(1), usage: withQuota(0, 4) })),
    { chat_id: 'w-d', created_at: iso(1), usage: usage() },
  ];
  const r = buildCreditReport(input({ tasks, chats, replies }));
  assert.equal(r.unit, 'quota');
  assert.equal(r.converted, 1);
  assert.ok(Math.abs(r.totalCost - 16) < 1e-9); // 4 réponses × 4 points, la dernière estimée
});

test('découpe par passage, raison devinée, chantier abandonné et pertes classées', () => {
  const a = task('a', { attempt: 3 });
  const x = task('x', { run_state: 'cancelled', attempt: 1 });
  const chats = [workerChat('a'), workerChat('x'), master];
  const users: CreditUserMessage[] = [
    { chat_id: 'w-a', created_at: iso(5), content: null },
    { chat_id: 'w-a', created_at: iso(3), content: 'Un conflit est apparu dans index.ts' },
    { chat_id: 'w-a', created_at: iso(2), content: 'Les tests échouent' },
    { chat_id: 'w-x', created_at: iso(4) },
  ];
  const replies: CreditReply[] = [
    { chat_id: 'w-a', created_at: iso(4.9), usage: usage() },
    { chat_id: 'w-a', created_at: iso(2.9), usage: usage() },
    { chat_id: 'w-a', created_at: iso(2.8), usage: usage() },
    { chat_id: 'w-a', created_at: iso(1.9), usage: usage() },
    { chat_id: 'w-x', created_at: iso(3.9), usage: usage({ output_tokens: 8000 }) },
  ];
  const r = buildCreditReport(input({ tasks: [a, x], chats, replies, userMessages: users }));
  const ta = r.tasks.find((t) => t.id === 'a')!;
  assert.equal(ta.passCount, 3);
  assert.deepEqual(ta.passes.map((p) => [p.index, p.replies, p.reason]), [[1, 1, null], [2, 2, 'conflit'], [3, 1, 'tests']]);
  assert.equal(ta.extraCost, 3 * weightedCost(usage()));
  const tx = r.tasks.find((t) => t.id === 'x')!;
  assert.equal(tx.unmerged, true);
  assert.equal(r.lostCost, tx.cost + ta.extraCost);
  const ids = r.losses.map((l) => l.id);
  assert.ok(ids.includes('unmerged') && ids.includes('extra_passes'));
  assert.ok(r.losses[0].cost >= r.losses[r.losses.length - 1].cost);
  const extra = r.losses.find((l) => l.id === 'extra_passes')!;
  assert.deepEqual(extra.reasons?.map((q) => q.reason).sort(), ['conflit', 'tests']);
  assert.deepEqual(extra.taskIds, ['a']);
  // le chantier abandonné n'est pas recompté dans les passages en plus
  assert.ok(!extra.taskIds.includes('x'));
});

test('gros contexte, résumés automatiques, écriture de cache : pertes marquées « recoupe »', () => {
  const t = task('a');
  const replies: CreditReply[] = [
    { chat_id: 'w-a', created_at: iso(1), usage: usage({ context_tokens: BIG_CONTEXT_TOKENS + 1, compactions: 1 }) },
    { chat_id: 'w-a', created_at: iso(1), usage: usage({ input_tokens: 100_000, cache_write_tokens: 90_000, output_tokens: 0 }) },
  ];
  const r = buildCreditReport(input({ tasks: [t], chats: [workerChat('a')], replies }));
  const big = r.losses.find((l) => l.id === 'big_context')!;
  assert.ok(big.overlaps && big.cost > 0);
  assert.equal(r.tasks[0].compactions, 1);
  assert.equal(r.tasks[0].maxContext, BIG_CONTEXT_TOKENS + 1);
  const cache = r.losses.find((l) => l.id === 'cache_write')!;
  assert.ok(cache.overlaps && cache.cost > 0);
});

test('Master : réponses automatiques et longues, coût moyen par réponse', () => {
  const users: CreditUserMessage[] = [
    { chat_id: 'm1', created_at: iso(3), kind: 'text' },
    { chat_id: 'm1', created_at: iso(2), kind: 'report' },
    { chat_id: 'm1', created_at: iso(1), kind: 'event' },
  ];
  const replies: CreditReply[] = [
    { chat_id: 'm1', created_at: iso(2.9), usage: usage() },
    { chat_id: 'm1', created_at: iso(1.9), usage: usage({ output_tokens: 4000 }) },
    { chat_id: 'm1', created_at: iso(0.9), usage: usage() },
  ];
  const r = buildCreditReport(input({ chats: [master], replies, userMessages: users }));
  assert.equal(r.masterReplies.length, 3);
  assert.deepEqual(r.masterReplies.map((m) => [m.auto, m.long]), [[false, false], [true, true], [true, false]]);
  assert.ok(r.masterAvgCost !== null && Math.abs(r.masterAvgCost - r.masterCost / 3) < 1e-9);
  assert.ok(r.losses.some((l) => l.id === 'master_auto'));
  assert.ok(r.losses.some((l) => l.id === 'master_long'));
});

test('suggestions : seules les règles déclenchées, avec identifiant stable et mesure', () => {
  const quiet = buildCreditReport(
    input({ tasks: [task('a')], chats: [workerChat('a')], replies: [{ chat_id: 'w-a', created_at: iso(1), usage: usage() }] }),
  );
  assert.deepEqual(quiet.suggestions, []);

  const a = task('a', { attempt: 3 });
  const b = task('b', { attempt: 2 });
  const users: CreditUserMessage[] = [
    { chat_id: 'w-a', created_at: iso(5) },
    { chat_id: 'w-a', created_at: iso(3), content: 'conflit sur le fichier' },
    { chat_id: 'w-a', created_at: iso(2), content: 'les tests échouent' },
    { chat_id: 'w-b', created_at: iso(5) },
    { chat_id: 'w-b', created_at: iso(3), content: 'conflit' },
  ];
  const replies: CreditReply[] = ['a', 'b'].flatMap((id) => [
    { chat_id: `w-${id}`, created_at: iso(4.9), usage: usage() },
    { chat_id: `w-${id}`, created_at: iso(2.9), usage: usage() },
    { chat_id: `w-${id}`, created_at: iso(1.9), usage: usage() },
  ]);
  const r = buildCreditReport(input({ tasks: [a, b], chats: [workerChat('a'), workerChat('b')], replies, userMessages: users }));
  const ids = r.suggestions.map((s) => s.id);
  assert.ok(ids.includes('chain-conflicts'));
  assert.ok(ids.includes('exact-checks'));
  for (const s of r.suggestions) {
    assert.ok(s.gain > 0 && s.title && s.measure.text && s.measure.metric);
  }
  assert.equal(r.suggestions.find((s) => s.id === 'chain-conflicts')!.measure.metric, 'avgPasses');
});

function mergedTasks(count: number, daysAgo: number, attempt: number, prefix: string) {
  const tasks = Array.from({ length: count }, (_, i) => task(`${prefix}${i}`, { attempt, finished_at: iso(daysAgo + i / 100) }));
  const replies = tasks.map((t, i) => ({ chat_id: `w-${t.id}`, created_at: iso(daysAgo + 0.5 + i / 100), usage: usage({ output_tokens: attempt * 1000 }) }));
  return { tasks, chats: tasks.map((t) => workerChat(t.id)), replies };
}

test('comparaison : variation en %, et « pas assez de données » sous 3 chantiers par période', () => {
  const before = mergedTasks(4, 10, 3, 'o');
  const after = mergedTasks(4, 2, 1, 'n');
  const r = buildCreditReport(
    input({ tasks: [...before.tasks, ...after.tasks], chats: [...before.chats, ...after.chats], replies: [...before.replies, ...after.replies] }),
  );
  const c = compareWeeks(r);
  assert.equal(c.enough, true);
  const passes = c.lines.find((l) => l.key === 'avgPasses')!;
  assert.equal(passes.before, 3);
  assert.equal(passes.after, 1);
  assert.equal(Math.round(passes.changePct!), -67);
  assert.equal(passes.verdict, 'mieux');
  const cost = c.lines.find((l) => l.key === 'avgCostPerMerged')!;
  assert.equal(cost.verdict, 'mieux');
  // Master sans réponse : pas assez de données
  assert.equal(c.lines.find((l) => l.key === 'masterAvgCost')!.verdict, 'pas assez de données');

  const few = mergedTasks(2, 2, 1, 'f');
  const r2 = buildCreditReport(
    input({ tasks: [...before.tasks, ...few.tasks], chats: [...before.chats, ...few.chats], replies: [...before.replies, ...few.replies] }),
  );
  const c2 = compareWeeks(r2);
  assert.equal(c2.enough, false);
  assert.ok(c2.lines.every((l) => l.changePct === null && l.verdict === 'pas assez de données'));
});

test('« depuis le dernier bilan » : compare le bilan gardé à ce qui s’est passé depuis ; unité différente : rien', () => {
  const old = mergedTasks(4, 10, 3, 'o');
  const earlier = buildCreditReport(input({ now: NOW - 5 * DAY, tasks: old.tasks, chats: old.chats, replies: old.replies }));
  const snap = snapshotOf(earlier, NOW - 5 * DAY);
  assert.equal(snap.metrics.merged, 4);

  const fresh = mergedTasks(3, 2, 1, 'n');
  const now = buildCreditReport(
    input({ tasks: [...old.tasks, ...fresh.tasks], chats: [...old.chats, ...fresh.chats], replies: [...old.replies, ...fresh.replies] }),
  );
  const c = compareSince(snap, now)!;
  assert.equal(c.enough, true);
  assert.equal(c.lines.find((l) => l.key === 'avgPasses')!.verdict, 'mieux');
  assert.equal(compareSince({ ...snap, unit: 'quota' }, now), null);
});

test('résumé pour le Master : 3 000 caractères au plus, aucun prompt ni rapport', () => {
  const secret = 'PROMPT-SECRET-À-NE-PAS-ENVOYER';
  const tasks = Array.from({ length: 200 }, (_, i) =>
    task(`t${i}`, { attempt: 3, title: `Un titre très long ${'mot '.repeat(40)}${i}`, finished_at: iso(1 + (i % 6)) }),
  );
  const chats = [...tasks.map((t) => workerChat(t.id)), master];
  const users: CreditUserMessage[] = tasks.flatMap((t) => [
    { chat_id: `w-${t.id}`, created_at: iso(9) },
    { chat_id: `w-${t.id}`, created_at: iso(7), content: `conflit ${secret}` },
    { chat_id: `w-${t.id}`, created_at: iso(5), content: `tests ${secret}` },
  ]);
  const replies: CreditReply[] = tasks.flatMap((t, i) => [
    { chat_id: `w-${t.id}`, created_at: iso(8.9), usage: usage({ context_tokens: BIG_CONTEXT_TOKENS }) },
    { chat_id: `w-${t.id}`, created_at: iso(6.9), usage: usage() },
    { chat_id: `w-${t.id}`, created_at: iso(4.9), usage: usage() },
    { chat_id: 'm1', created_at: iso(1 + (i % 6)), usage: usage({ output_tokens: 3000 }) },
  ]);
  const r = buildCreditReport(input({ tasks, chats, replies, userMessages: users }));
  const text = summaryForMaster(r, compareWeeks(r), 'Mon projet');
  assert.ok(text.length > 300);
  assert.ok(text.length <= MASTER_SUMMARY_MAX_CHARS, `${text.length} caractères`);
  assert.ok(!text.includes(secret));
  const full = masterMessage(r, compareWeeks(r), 'Mon projet');
  assert.ok(full.startsWith(MASTER_SUMMARY_HEADER));
  assert.ok(full.length <= MASTER_SUMMARY_MAX_CHARS);
  // un rapport vide reste court et lisible
  const empty = summaryForMaster(buildCreditReport(input({})), null);
  assert.ok(empty.length < 400);
});
