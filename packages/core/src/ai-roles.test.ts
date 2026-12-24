import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  adviceFor,
  aiName,
  aiOptions,
  bestAi,
  defaultAi,
  fallbackNotice,
  GEMINI_READS_CODE,
  masterAutoModelFor,
  NO_MASTER_AI_MESSAGE,
  NO_WORKER_AI_MESSAGE,
  renfortIgnoredReason,
  resolveAi,
  savedChoice,
  sortAccounts,
  sortAiGroups,
  WORKER_EXCEPTION_NOTE,
  type AiProfile,
  profileAdvice,
  workerAiLabel,
} from './ai-roles.ts';
import { buildWorkerContext, MASTER_AUTO_MODEL, MASTER_MODEL, WORKER_MODEL } from './master.ts';

const claudeModels = [
  { id: 'opus', label: 'Claude Opus' },
  { id: 'sonnet', label: 'Claude Sonnet' },
  { id: 'haiku', label: 'Claude Haiku' },
];
const claude = (n: number, ready = true): AiProfile => ({ id: `claude-${n}`, tool: 'claude', label: `Claude (compte ${n}) · a@b.fr`, ready, models: claudeModels });
const groq: AiProfile = { id: 'groq', tool: 'groq', label: 'Groq', ready: true, models: [{ id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B (principal)' }] };
const openrouter: AiProfile = { id: 'openrouter', tool: 'openrouter', label: 'OpenRouter', ready: true, models: [{ id: 'nvidia/x:free', label: 'Nemotron' }] };
const gemini: AiProfile = { id: 'antigravity', tool: 'antigravity', label: 'Gemini', ready: true, models: [{ id: '', label: 'Modèle par défaut' }] };

test('conseils du Master : Opus conseillé, Sonnet bien, Gemini correct, Groq et OpenRouter déconseillés, tout est choisissable', () => {
  assert.equal(adviceFor('master', 'claude', 'opus').badge, 'Conseillé');
  assert.equal(adviceFor('master', 'claude', 'sonnet').badge, 'Bien');
  assert.equal(adviceFor('master', 'antigravity', '').badge, 'Correct');
  for (const tool of ['groq', 'openrouter'] as const) {
    const a = adviceFor('master', tool, 'x');
    assert.equal(a.badge, 'Déconseillé');
    assert.match(a.text, /ne lit pas le code du projet et se trompe plus souvent/);
  }
  for (const tool of ['claude', 'antigravity', 'groq', 'openrouter'] as const) assert.equal(adviceFor('master', tool, 'opus').selectable, true);
  // Le classement suit les conseils.
  assert.ok(adviceFor('master', 'claude', 'opus').rank > adviceFor('master', 'claude', 'sonnet').rank);
  assert.ok(adviceFor('master', 'claude', 'haiku').rank > adviceFor('master', 'antigravity').rank);
  assert.ok(adviceFor('master', 'antigravity').rank > adviceFor('master', 'groq').rank);
});

test('Gemini en Master : peut lire le code en lecture seule, mention « à activer sur le serveur » (vraie dans les deux cas)', () => {
  const text = adviceFor('master', 'antigravity').text;
  assert.equal(GEMINI_READS_CODE, true);
  assert.match(text, /suit moins bien les consignes/);
  assert.match(text, /lit le code du projet en lecture seule \(à activer sur le serveur\)/);
  assert.doesNotMatch(text, /ne lit pas encore/);
  // Groq et OpenRouter, eux, ne lisent toujours pas le code.
  assert.match(adviceFor('master', 'groq').text, /ne lit pas le code du projet/);
});

test('conseils des chantiers : Sonnet conseillé, Opus très bon, Gemini bientôt, Groq et OpenRouter impossibles', () => {
  assert.equal(adviceFor('worker', 'claude', 'sonnet').badge, 'Conseillé');
  const opus = adviceFor('worker', 'claude', 'opus');
  assert.equal(opus.selectable, true);
  assert.match(opus.text, /Très bon mais use vite tes limites/);
  const g = adviceFor('worker', 'antigravity', '');
  assert.equal(g.badge, 'Bientôt');
  assert.equal(g.selectable, false);
  const ready = adviceFor('worker', 'antigravity', '', true);
  assert.equal(ready.selectable, true);
  assert.equal(ready.badge, 'Correct');
  assert.ok(ready.rank < adviceFor('worker', 'claude', 'opus').rank);
  for (const tool of ['groq', 'openrouter'] as const) {
    const a = adviceFor('worker', tool, 'x');
    assert.equal(a.badge, 'Impossible');
    assert.equal(a.selectable, false);
    assert.match(a.text, /ne peuvent pas modifier les fichiers du projet/);
  }
  assert.ok(adviceFor('worker', 'claude', 'sonnet').rank > adviceFor('worker', 'claude', 'opus').rank);
  assert.match(WORKER_EXCEPTION_NOTE, /exception/);
});

test('aiOptions : seulement les profils prêts, un par modèle, avec le conseil du rôle', () => {
  const list = aiOptions('master', [claude(1), claude(2, false), groq]);
  assert.deepEqual(list.map((o) => `${o.profile.id}:${o.model}`), ['claude-1:opus', 'claude-1:sonnet', 'claude-1:haiku', 'groq:openai/gpt-oss-120b']);
  assert.equal(list[0].advice.level, 'conseille');
  // Gemini n'a que le modèle par défaut.
  assert.equal(aiOptions('master', [gemini])[0].model, '');
  assert.deepEqual(aiOptions('master', []), []);
});

test('bestAi : Opus pour le Master, Sonnet pour les chantiers, jamais une IA grisée', () => {
  assert.equal(bestAi('master', [groq, claude(1), gemini])?.model, 'opus');
  assert.equal(bestAi('worker', [groq, claude(1), gemini])?.model, 'sonnet');
  assert.equal(bestAi('master', [groq, gemini])?.profile.id, 'antigravity');
  assert.equal(bestAi('worker', [groq, gemini, openrouter]), null);
  assert.equal(bestAi('master', []), null);
  assert.equal(bestAi('master', [claude(1, false)]), null);
});

test('savedChoice : lit la bonne moitié de la ligne, null sans outil', () => {
  const row = { master_tool: 'groq', master_profile_id: 'groq', master_model: 'm', worker_tool: null, worker_profile_id: null, worker_model: null } as const;
  assert.deepEqual(savedChoice(row, 'master'), { tool: 'groq', profileId: 'groq', model: 'm' });
  assert.equal(savedChoice(row, 'worker'), null);
  assert.equal(savedChoice(null, 'master'), null);
  assert.equal(savedChoice(undefined, 'worker'), null);
});

test('réglage par défaut : Master Claude Opus, chantiers Claude Sonnet', () => {
  assert.deepEqual(defaultAi('master'), { tool: 'claude', model: MASTER_MODEL });
  assert.deepEqual(defaultAi('worker'), { tool: 'claude', model: WORKER_MODEL });
});

test('resolveAi sans choix : comme avant (Opus pour le Master, Sonnet pour les chantiers)', () => {
  const m = resolveAi('master', [claude(1), groq], null);
  assert.ok(m.ok && m.profile.id === 'claude-1' && m.model === 'opus' && m.notice === null && !m.fromChoice);
  const w = resolveAi('worker', [claude(1), groq], null);
  assert.ok(w.ok && w.profile.id === 'claude-1' && w.model === 'sonnet' && w.notice === null);
});

test('resolveAi : le choix prêt est utilisé, compte et modèle compris', () => {
  const r = resolveAi('master', [claude(1), claude(2), groq], { tool: 'claude', profileId: 'claude-2', model: 'sonnet' });
  assert.ok(r.ok && r.profile.id === 'claude-2' && r.model === 'sonnet' && r.notice === null && r.fromChoice);
  const g = resolveAi('master', [claude(1), groq], { tool: 'groq', profileId: 'groq', model: 'openai/gpt-oss-120b' });
  assert.ok(g.ok && g.profile.id === 'groq' && g.model === 'openai/gpt-oss-120b' && g.advice.level === 'deconseille');
  const o = resolveAi('worker', [claude(1)], { tool: 'claude', profileId: 'claude-1', model: 'opus' });
  assert.ok(o.ok && o.model === 'opus');
});

test('resolveAi : un autre compte du même outil remplace le compte choisi sans avis', () => {
  const r = resolveAi('worker', [claude(1, false), claude(2)], { tool: 'claude', profileId: 'claude-1', model: 'opus' });
  assert.ok(r.ok && r.profile.id === 'claude-2' && r.model === 'opus' && r.notice === null);
});

test('resolveAi : un modèle qui n’existe plus revient au modèle par défaut du rôle', () => {
  const m = resolveAi('master', [groq], { tool: 'groq', profileId: 'groq', model: 'ancien-modele' });
  assert.ok(m.ok && m.model === 'openai/gpt-oss-120b');
  const w = resolveAi('worker', [claude(1)], { tool: 'claude', profileId: 'claude-1', model: 'fable' });
  assert.ok(w.ok && w.model === 'sonnet');
});

test('resolveAi : IA choisie pas prête, on se rabat sur la meilleure IA prête avec un avis', () => {
  const r = resolveAi('master', [claude(1), groq], { tool: 'antigravity', profileId: 'antigravity', model: '' });
  assert.ok(r.ok);
  assert.equal(r.profile.id, 'claude-1');
  assert.equal(r.model, 'opus');
  assert.equal(r.notice, 'Ton IA choisie n’est pas prête : réponse faite avec Claude 1 · Opus.');
  const g = resolveAi('master', [groq], { tool: 'claude', profileId: 'claude-1', model: 'opus' });
  assert.ok(g.ok && g.profile.id === 'groq');
  assert.equal(g.notice, 'Ton IA choisie n’est pas prête : réponse faite avec Groq · GPT-OSS 120B (principal).');
});

test('resolveAi : sans choix et sans Claude, le Master répond avec ce qui est prêt (cas des IA gratuites)', () => {
  const r = resolveAi('master', [groq, openrouter], null);
  assert.ok(r.ok && r.profile.id === 'groq');
  assert.match(r.notice ?? '', /^Aucun compte Claude n’est prêt : réponse faite avec Groq/);
  assert.ok(!(r.notice ?? '').includes('choisie'));
  const g = resolveAi('master', [openrouter, gemini], null);
  assert.ok(g.ok && g.profile.id === 'antigravity');
});

test('resolveAi : un chantier ne se rabat jamais sur une IA qui ne modifie pas le code', () => {
  const none = resolveAi('worker', [groq, gemini, openrouter], null);
  assert.deepEqual(none, { ok: false, message: NO_WORKER_AI_MESSAGE });
  const saved = resolveAi('worker', [groq, gemini], { tool: 'groq', profileId: 'groq', model: 'x' });
  assert.equal(saved.ok, false);
  // Un vieux choix impossible (Groq pour les chantiers) est ignoré au profit de Claude.
  const r = resolveAi('worker', [groq, claude(1)], { tool: 'groq', profileId: 'groq', model: 'x' });
  assert.ok(r.ok && r.profile.id === 'claude-1' && r.model === 'sonnet');
  assert.match(r.notice ?? '', /^Ton IA choisie n’est pas prête : chantier fait avec Claude 1 · Sonnet\.$/);
});

test('resolveAi : aucune IA prête, un message clair qui dit quoi faire', () => {
  const m = resolveAi('master', [], null);
  assert.deepEqual(m, { ok: false, message: NO_MASTER_AI_MESSAGE });
  assert.match(NO_MASTER_AI_MESSAGE, /Réglages/);
  assert.deepEqual(resolveAi('master', [claude(1, false), { ...groq, ready: false }], { tool: 'groq', profileId: 'groq', model: null }), {
    ok: false,
    message: NO_MASTER_AI_MESSAGE,
  });
  assert.equal(NO_WORKER_AI_MESSAGE, 'Aucune IA capable de faire des chantiers n’est connectée : il faut Claude (abonnement payant), ou Gemini si ton serveur l’autorise pour les chantiers.');
  assert.deepEqual(resolveAi('worker', [], null), { ok: false, message: NO_WORKER_AI_MESSAGE });
});

test('réactions automatiques : Sonnet quand le choix est Opus, sinon la même IA', () => {
  assert.equal(masterAutoModelFor('claude', 'opus'), MASTER_AUTO_MODEL);
  assert.equal(masterAutoModelFor('claude', 'sonnet'), 'sonnet');
  assert.equal(masterAutoModelFor('claude', 'haiku'), 'haiku');
  assert.equal(masterAutoModelFor('groq', 'openai/gpt-oss-120b'), 'openai/gpt-oss-120b');
  assert.equal(masterAutoModelFor('antigravity', ''), '');
});

test('noms et avis', () => {
  assert.equal(aiName(claude(2), 'opus'), 'Claude 2 · Opus');
  assert.equal(aiName(gemini, ''), 'Gemini');
  assert.equal(fallbackNotice('master', 'Groq', true), 'Ton IA choisie n’est pas prête : réponse faite avec Groq.');
});

test('Gemini pour les chantiers : choisi explicitement seulement, jamais par défaut ni en repli', () => {
  const geminiWorker = { ...gemini, worker_ready: true };
  // Activé par le serveur et choisi : utilisé.
  const chosen = resolveAi('worker', [claude(1), geminiWorker], { tool: 'antigravity', profileId: 'antigravity', model: '' });
  assert.ok(chosen.ok && chosen.profile.id === 'antigravity');
  // Pas de choix : Claude, même si Gemini est prêt.
  const byDefault = resolveAi('worker', [geminiWorker, claude(1)], null);
  assert.ok(byDefault.ok && byDefault.profile.id === 'claude-1');
  // Gemini seul et pas de choix : pas de chantier.
  assert.equal(resolveAi('worker', [geminiWorker], null).ok, false);
  // Choix de Gemini mais serveur non activé : repli sur Claude.
  const off = resolveAi('worker', [gemini, claude(1)], { tool: 'antigravity', profileId: 'antigravity', model: '' });
  assert.ok(off.ok && off.profile.id === 'claude-1');
  assert.equal(profileAdvice('worker', geminiWorker, '').selectable, true);
  assert.equal(profileAdvice('worker', gemini, '').selectable, false);
});

test('renfort Opus : ignoré quand Antoine a choisi Gemini ou un modèle précis pour les chantiers', () => {
  assert.equal(renfortIgnoredReason(null), null);
  assert.equal(renfortIgnoredReason({ tool: 'claude', profileId: 'claude-1', model: null }), null);
  assert.match(renfortIgnoredReason({ tool: 'claude', profileId: 'claude-1', model: 'haiku' }) ?? '', /modèle précis/);
  assert.match(renfortIgnoredReason({ tool: 'antigravity', profileId: 'antigravity', model: null }) ?? '', /Gemini/);
  assert.match(renfortIgnoredReason(null, 'antigravity') ?? '', /Gemini/);
});

test('contexte d’un chantier : Claude Code par défaut, Gemini si demandé, mêmes règles', () => {
  const input = {
    project: { name: 'Recettes', repo_url: 'https://github.com/a/b' },
    task: { id: '3f9a1c2b-0000-4000-8000-000000000001', title: 'Page', branch: 'ia-master/3f9a1c2b-page' },
  };
  const claudeText = buildWorkerContext(input);
  assert.match(claudeText, /Tu es Claude Code/);
  const geminiText = buildWorkerContext({ ...input, ai: 'Gemini' });
  assert.match(geminiText, /Tu es Gemini/);
  assert.equal(geminiText.replace('Gemini', 'Claude Code'), claudeText);
});

test('IA d’un chantier : Gemini seulement si sa conversation l’indique, Claude Code sinon', () => {
  assert.equal(workerAiLabel(null), 'Claude Code');
  assert.equal(workerAiLabel({ system_context: 'Tu es Claude Code et tu travailles…', sessions: { 'claude-1': 's' } }), 'Claude Code');
  assert.equal(workerAiLabel({ system_context: 'Tu es Gemini et tu travailles…', sessions: {} }), 'Gemini');
  assert.equal(workerAiLabel({ system_context: '', sessions: { antigravity: 'conv-9' } }), 'Gemini');
});

test('liste à l’écran : la conseillée en premier, les IA impossibles à la fin, les comptes restent groupés', () => {
  const order = (role: 'master' | 'worker') =>
    sortAiGroups(aiOptions(role, [groq, claude(1), claude(2)])).map((g) => [g.profile.id, g.options.map((o) => o.model)]);
  const master = order('master');
  assert.deepEqual(master.map(([id]) => id), ['claude-1', 'claude-2', 'groq']);
  assert.equal(master[0]![1]![0], 'opus');
  const worker = order('worker');
  assert.deepEqual(worker.map(([id]) => id), ['claude-1', 'claude-2', 'groq']);
  assert.equal(worker[0]![1]![0], 'sonnet');
});

test('comptes d’un serveur : les déconnectés d’abord, sans toucher à la liste reçue', () => {
  const list = [{ id: 'a', ready: true }, { id: 'b', ready: false }, { id: 'c', ready: true }, { id: 'd', ready: false }];
  assert.deepEqual(sortAccounts(list).map((p) => p.id), ['b', 'd', 'a', 'c']);
  assert.deepEqual(list.map((p) => p.id), ['a', 'b', 'c', 'd']);
});
