import { assertEquals } from 'jsr:@std/assert@1';

import { parseAntigravityLine, parseAntigravityModels } from '../src/tools/antigravity.ts';
import { antigravityUsageArgs, parseAntigravityUsage } from '../src/tools/antigravity-usage.ts';
import { limitResetsAt } from '../src/events.ts';
import { explainClaudeError, isClaudeLimitError, parseClaudeLine } from '../src/tools/claude.ts';

Deno.test('Claude : session, texte, résultat', () => {
  assertEquals(parseClaudeLine('{"type":"system","subtype":"init","session_id":"s1"}'), [{ kind: 'session', id: 's1' }]);
  assertEquals(
    parseClaudeLine('{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"a"}}}'),
    [{ kind: 'delta', text: 'a' }],
  );
  // Début d'un nouveau bloc de texte (après un outil) : séparation.
  assertEquals(
    parseClaudeLine('{"type":"stream_event","event":{"type":"content_block_start","index":2,"content_block":{"type":"text","text":""}}}'),
    [{ kind: 'break' }],
  );
  assertEquals(
    parseClaudeLine('{"type":"stream_event","event":{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"t","name":"Read"}}}'),
    [],
  );
  // Texte d'un sous-agent : ignoré.
  assertEquals(
    parseClaudeLine('{"type":"stream_event","parent_tool_use_id":"t","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"a"}}}'),
    [],
  );
  const [session, final] = parseClaudeLine(
    '{"type":"result","subtype":"success","is_error":false,"result":"ok","session_id":"s1","total_cost_usd":0.5,"usage":{"input_tokens":1,"cache_read_input_tokens":2,"output_tokens":3}}',
  );
  assertEquals(session, { kind: 'session', id: 's1' });
  assertEquals(final, {
    kind: 'final',
    text: 'ok',
    error: undefined,
    usage: { input_tokens: 3, output_tokens: 3, cost_usd: 0.5, duration_ms: undefined, cache_read_tokens: 2, cache_write_tokens: undefined, turns: undefined },
  });
  // Début d'un appel au modèle : taille du contexte relu (cache compris).
  assertEquals(
    parseClaudeLine(
      '{"type":"stream_event","event":{"type":"message_start","message":{"usage":{"input_tokens":5,"cache_read_input_tokens":30000,"cache_creation_input_tokens":1200}}}}',
    ),
    [{ kind: 'context', tokens: 31_205 }],
  );
  // Appel d'un sous-agent : ignoré.
  assertEquals(
    parseClaudeLine('{"type":"stream_event","parent_tool_use_id":"t","event":{"type":"message_start","message":{"usage":{"input_tokens":5}}}}'),
    [],
  );
});

Deno.test('Claude : résumé automatique de la conversation (compact_boundary)', () => {
  assertEquals(
    parseClaudeLine('{"type":"system","subtype":"compact_boundary","session_id":"s1","compact_metadata":{"trigger":"auto","pre_tokens":120000}}'),
    [{ kind: 'compaction' }],
  );
});

Deno.test('Claude : erreurs expliquées', () => {
  const [, final] = parseClaudeLine('{"type":"result","subtype":"success","is_error":true,"result":"Not logged in · Please run /login","session_id":"s"}');
  assertEquals(final.kind === 'final' && final.error?.startsWith('Ce compte Claude n’est plus connecté'), true);
  assertEquals(explainClaudeError('No conversation found with session ID: x'), 'SESSION_INTROUVABLE');
  assertEquals(explainClaudeError('API Error: 400 ... is bound to a different conversation'), 'SESSION_INTROUVABLE');
  assertEquals(explainClaudeError("Claude AI usage limit reached|1765000000").startsWith('Limite d’utilisation'), true);
  assertEquals(parseClaudeLine('pas du json'), []);
  assertEquals(parseClaudeLine('{"type":"assistant"}'), []);
});

Deno.test('Antigravity : étapes et résultat', () => {
  assertEquals(parseAntigravityLine('{"event":"step_update","step_update":{"conversation_id":"c","text_delta":"x"}}'), [
    { kind: 'session', id: 'c' },
    { kind: 'delta', text: 'x' },
  ]);
  const ev = parseAntigravityLine('{"event":"result","result":{"conversation_id":"c","status":"SUCCESS","response":"fini","duration_seconds":2}}');
  assertEquals(ev[1], { kind: 'final', text: 'fini', error: undefined, usage: { input_tokens: undefined, output_tokens: undefined, duration_ms: 2000 } });
  const err = parseAntigravityLine('{"event":"result","result":{"status":"ERROR","error":"authentication required"}}');
  assertEquals(err[0].kind === 'final' && err[0].error?.startsWith('Antigravity n’est pas connecté'), true);
});

Deno.test('Antigravity : liste des modèles', () => {
  assertEquals(parseAntigravityModels('Available models:\n  gemini-4-hydrogen   (default)\n  - gemini-3.8-flash\n\nUse --model'), [
    { id: 'gemini-4-hydrogen', label: 'gemini-4-hydrogen' },
    { id: 'gemini-3.8-flash', label: 'gemini-3.8-flash' },
  ]);
  // Identifiant + nom lisible : le libellé est le nom lisible, sans répéter l'identifiant.
  assertEquals(
    parseAntigravityModels(
      'Available models:\n  gemini-4-hydrogen-high  Gemini 4 Hydrogen (High)\n  gemini-4-hydrogen-low (Gemini 4 Hydrogen (Low))\n  gemini-4-hydrogen-medium - Gemini 4 Hydrogen (Medium)\n',
    ),
    [
      { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
      { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)' },
      { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
    ],
  );
});

// 1796814000 s = 2026-12-09T11:00:00Z.
const RESET = '2026-12-09T11:00:00.000Z';
const limitLine = (info: unknown) => JSON.stringify({ type: 'rate_limit_event', rate_limit_info: info, uuid: 'u', session_id: 's' });

Deno.test('Claude : évènement rate_limit_event → limite mesurée', () => {
  assertEquals(
    parseClaudeLine(limitLine({ status: 'allowed', resetsAt: 1796814000, rateLimitType: 'five_hour', utilization: 0.42, surpassedThreshold: 0.25 })),
    [{ kind: 'limit', window: 'five_hour', status: 'allowed', usedPct: 42, resetsAt: RESET }],
  );
  // Remise à zéro en millisecondes : même date.
  assertEquals(
    parseClaudeLine(limitLine({ status: 'allowed_warning', resetsAt: 1796814000000, rateLimitType: 'seven_day', utilization: 0.9 })),
    [{ kind: 'limit', window: 'seven_day', status: 'allowed_warning', usedPct: 90, resetsAt: RESET }],
  );
  // Limite atteinte, sans pourcentage ni heure de remise à zéro : rien d'inventé.
  assertEquals(parseClaudeLine(limitLine({ status: 'rejected', rateLimitType: 'seven_day_opus' })), [
    { kind: 'limit', window: 'seven_day_opus', status: 'rejected', usedPct: null, resetsAt: null },
  ]);
  // Pourcentage arrondi au dixième.
  const [precise] = parseClaudeLine(limitLine({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.073 }));
  assertEquals(precise.kind === 'limit' && precise.usedPct, 7.3);
});

Deno.test('Claude : rate_limit_event défensif (champs absents, valeurs étranges)', () => {
  // Pas de type de limite : la fenêtre est « unknown » mais l'état reste connu.
  assertEquals(parseClaudeLine(limitLine({ status: 'rejected' })), [
    { kind: 'limit', window: 'unknown', status: 'rejected', usedPct: null, resetsAt: null },
  ]);
  // État inconnu : null ; pourcentage hors de 0..1 : null (on ne devine pas si c'est déjà un pourcentage).
  assertEquals(parseClaudeLine(limitLine({ status: 'bizarre', rateLimitType: 'five_hour', utilization: 55, resetsAt: 'demain' })), []);
  assertEquals(parseClaudeLine(limitLine({ status: 'bizarre', rateLimitType: 'five_hour', utilization: 1 })), [
    { kind: 'limit', window: 'five_hour', status: null, usedPct: 100, resetsAt: null },
  ]);
  // Remise à zéro en texte ISO ; zéro, négatif ou absurde : null.
  assertEquals(limitResetsAt('2026-12-09T11:00:00Z'), RESET);
  assertEquals(limitResetsAt(0), null);
  assertEquals(limitResetsAt(-5), null);
  assertEquals(limitResetsAt(Number.NaN), null);
  assertEquals(limitResetsAt(null), null);
  assertEquals(limitResetsAt({}), null);
  // Rien d'exploitable, ou forme inattendue.
  assertEquals(parseClaudeLine(limitLine({})), []);
  assertEquals(parseClaudeLine(limitLine(null)), []);
  assertEquals(parseClaudeLine(limitLine([1, 2])), []);
  assertEquals(parseClaudeLine('{"type":"rate_limit_event"}'), []);
});

Deno.test('Claude : limite atteinte reconnue dans l’erreur brute ou expliquée', () => {
  assertEquals(isClaudeLimitError('Claude AI usage limit reached|1765000000'), true);
  assertEquals(isClaudeLimitError('5-hour limit reached ∙ resets 3pm'), true);
  assertEquals(isClaudeLimitError('You’ve hit your limit · resets 3pm'), true);
  assertEquals(isClaudeLimitError(explainClaudeError('Claude AI usage limit reached')), true);
  assertEquals(isClaudeLimitError('Ce compte Claude n’est plus connecté sur ton PC.'), false);
  assertEquals(isClaudeLimitError('Claude Code a échoué sans message.'), false);
  assertEquals(explainClaudeError('You’ve hit your limit').startsWith('Limite d’utilisation de ton abonnement Claude atteinte'), true);
});

const NOW = new Date('2026-12-09T10:00:00Z');

Deno.test('Antigravity : « agy usage --json » → une limite par groupe et par fenêtre', () => {
  assertEquals(antigravityUsageArgs(), ['usage', '--json']);
  const sample = JSON.stringify({
    limits: [
      { group: 'Gemini Pro', window: '5h', remaining_percent: 62, resets_at: '2026-12-09T14:00:00Z' },
      { group: 'Gemini Pro', window: 'weekly', remaining_percent: 85.5, resets_at: '2026-12-14T09:00:00Z' },
      { group: 'Gemini Flash', limit: '5-hour', remaining: 120, total: 150, reset_in_seconds: 5400 },
    ],
  });
  assertEquals(parseAntigravityUsage(sample, NOW), [
    { window: 'gemini:gemini-pro:5h', label: 'Gemini Pro · 5 heures', usedPct: 38, resetsAt: '2026-12-09T14:00:00.000Z' },
    { window: 'gemini:gemini-pro:week', label: 'Gemini Pro · semaine', usedPct: 14.5, resetsAt: '2026-12-14T09:00:00.000Z' },
    { window: 'gemini:gemini-flash:5h', label: 'Gemini Flash · 5 heures', usedPct: 20, resetsAt: '2026-12-09T11:30:00.000Z' },
  ]);
});

Deno.test('Antigravity : autres formes plausibles (tableau nu, fenêtres imbriquées, lignes JSON, texte autour)', () => {
  // Tableau nu, pourcentage utilisé en texte, instant UNIX en secondes.
  assertEquals(
    parseAntigravityUsage('[{"model":"Gemini 3 Pro","period":"week","used":"30%","reset":1796814000}]', NOW),
    [{ window: 'gemini:gemini-3-pro:week', label: 'Gemini 3 Pro · semaine', usedPct: 30, resetsAt: RESET }],
  );
  // Fenêtres imbriquées sous le groupe, durée restante écrite en toutes lettres.
  assertEquals(
    parseAntigravityUsage(
      JSON.stringify([{ model_group: 'Claude (Sonnet, Opus)', five_hour: { used_percent: 10, resets_at: 1796814000 }, weekly: { utilization: 0.55, reset: 'in 2d 4h' } }]),
      NOW,
    ),
    [
      { window: 'gemini:claude-sonnet-opus:5h', label: 'Claude (Sonnet, Opus) · 5 heures', usedPct: 10, resetsAt: RESET },
      { window: 'gemini:claude-sonnet-opus:week', label: 'Claude (Sonnet, Opus) · semaine', usedPct: 55, resetsAt: '2026-12-11T14:00:00.000Z' },
    ],
  );
  // Lignes JSON précédées d'un en-tête ; reste en nombre avec l'unité « percent » ; utilisé + reste.
  const lines = [
    'Usage (agy 1.5.22)',
    '{"group":"Gemini Pro","window":"5h","remaining":62,"unit":"percent"}',
    '{"group":"Gemini Flash","window":"week","used":30,"remaining":70,"resets_at":1796814000000}',
  ].join('\n');
  assertEquals(parseAntigravityUsage(lines, NOW), [
    { window: 'gemini:gemini-pro:5h', label: 'Gemini Pro · 5 heures', usedPct: 38, resetsAt: null },
    { window: 'gemini:gemini-flash:week', label: 'Gemini Flash · semaine', usedPct: 30, resetsAt: RESET },
  ]);
  // JSON entouré de texte.
  assertEquals(
    parseAntigravityUsage('Voici : {"rows":[{"name":"Gemini Pro","window":"5h","percent_used":12}]} fin', NOW).map((l) => l.usedPct),
    [12],
  );
  // Seule l'heure de remise à zéro est connue : le pourcentage reste null.
  assertEquals(parseAntigravityUsage('[{"group":"Gemini Pro","window":"weekly","resets_at":"2026-12-14T09:00:00Z"}]', NOW), [
    { window: 'gemini:gemini-pro:week', label: 'Gemini Pro · semaine', usedPct: null, resetsAt: '2026-12-14T09:00:00.000Z' },
  ]);
  // Doublons : une seule ligne par fenêtre.
  const row = '{"group":"Gemini Pro","window":"5h","used_percent":5}';
  assertEquals(parseAntigravityUsage(`[${row},${row}]`, NOW).length, 1);
});

Deno.test('Antigravity : ce qui n’est pas reconnu ne donne rien (jamais de chiffre inventé)', () => {
  for (const output of [
    '',
    'Error: not signed in',
    'pas du json {',
    '{"version":"1.5.22","user":{"email":"a@b.c"},"models":["a","b"]}',
    '[{"name":"x","value":1}]',
    // Un nombre seul, sans total ni unité : on ne sait pas si c'est un pourcentage ou un nombre de requêtes.
    '[{"group":"Gemini Pro","window":"5h","remaining":3}]',
    // Pourcentage impossible.
    '[{"group":"Gemini Pro","window":"5h","remaining_percent":340}]',
    // Total nul.
    '[{"group":"Gemini Pro","window":"5h","remaining":0,"total":0}]',
  ]) {
    assertEquals(parseAntigravityUsage(output, NOW), [], output);
  }
});
