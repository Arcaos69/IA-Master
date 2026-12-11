import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Engine, QuotaReading } from './database.ts';
import {
  accountName,
  applicationServerKeyBytes,
  ENGINE_DOWN_MS,
  isParisNight,
  limitMessage,
  planAlerts,
  planReminders,
  plainSnippet,
  pushSupport,
  replyMessage,
  resetMessage,
  resolvePrefs,
  failedMessage,
  mergedMessage,
  questionMessage,
  reportMessage,
  reviewMessage,
  type StateChange,
  testMessage,
} from './notifications.ts';

const now = Date.parse('2026-12-09T10:00:00Z');
const at = (min: number) => new Date(now + min * 60000).toISOString();

const engine = (p: Partial<Engine> = {}): Engine => ({
  id: 'e1',
  owner_id: 'u',
  name: 'Serveur Oracle',
  kind: 'server',
  platform: 'linux',
  version: '1',
  profiles: [
    { id: 'claude-1', tool: 'claude', label: 'Claude (compte 1) · a@b.fr', ready: true, models: [] },
    { id: 'claude-2', tool: 'claude', label: 'Claude (compte 2)', ready: true, models: [] },
  ],
  last_seen_at: at(0),
  created_at: at(-1000),
  ...p,
});

const reading = (p: Partial<QuotaReading> = {}): QuotaReading => ({
  id: 'q',
  owner_id: 'u',
  engine_id: 'e1',
  profile_id: 'claude-1',
  tool: 'claude',
  window: 'five_hour',
  label: '5 heures',
  status: 'allowed',
  used_pct: 20,
  resets_at: at(134),
  source: 'officiel',
  measured_at: at(-1),
  ...p,
});

/** Rejoue ce que fait la fonction serveur : chaque changement n'est pris que si l'état en base est celui attendu. */
function run(states: Record<string, string>, changes: StateChange[]) {
  const sent: StateChange[] = [];
  for (const c of changes) {
    if ((states[c.key] ?? null) !== c.from) continue;
    if (c.to === null) delete states[c.key];
    else states[c.key] = c.to;
    if (c.message) sent.push(c);
  }
  return sent;
}

test('réglages : tout est activé tant qu’on n’a rien changé', () => {
  assert.deepEqual(resolvePrefs(null), {
    reply: true,
    review: true,
    report: true,
    merged: true,
    failed: true,
    down: true,
    limit: true,
    reset: true,
  });
  const prefs = resolvePrefs([
    { type: 'review', enabled: false },
    { type: 'inconnu', enabled: false },
  ]);
  assert.equal(prefs.review, false);
  assert.equal(prefs.reply, true);
  assert.equal('inconnu' in prefs, false);
});

test('début de réponse : le Markdown disparaît, la longueur est bornée', () => {
  assert.equal(plainSnippet('## Titre\n\n**Voici** le [lien](https://x.fr) et `du code`.'), 'Titre Voici le lien et du code.');
  assert.equal(plainSnippet('- un\n- deux\n1. trois'), 'un deux trois');
  assert.equal(plainSnippet('chat_messages et mon_fichier.ts'), 'chat_messages et mon_fichier.ts');
  const long = plainSnippet('mot '.repeat(100), 50);
  assert.equal(long.length, 50);
  assert.ok(long.endsWith('…'));
  assert.equal(plainSnippet('   '), '');
});

test('réponse : titre de la discussion, début du texte, clic vers la bonne page', () => {
  const free = replyMessage({ id: 'c1', kind: 'free', task_id: null, title: 'Idées de nom' }, 'Voici **trois** idées.');
  assert.deepEqual(free, {
    type: 'reply',
    title: 'Idées de nom',
    body: 'Voici trois idées.',
    url: '/atelier/discussions/c1',
    tag: 'reply-c1',
  });
  // Pilotage d'une partie : même adresse que chatHref dans l'app.
  const pilot = replyMessage({ id: 'c2', kind: 'pilot', task_id: 't9', title: 'Pilotage · Accueil' }, 'Prompt prêt.');
  assert.equal(pilot.url, '/projets/tache/t9');
  // Pilotage sans partie liée : discussion normale.
  assert.equal(replyMessage({ id: 'c3', kind: 'pilot', task_id: null, title: 'x' }, 'ok').url, '/atelier/discussions/c3');
  // Texte vide : message de remplacement.
  assert.equal(replyMessage({ id: 'c1', kind: 'free', task_id: null, title: ' ' }, '').title, 'Nouvelle réponse');
  assert.equal(replyMessage({ id: 'c1', kind: 'free', task_id: null, title: 'T' }, '').body, 'La réponse est prête.');
});

test('partie à relire', () => {
  assert.deepEqual(reviewMessage({ id: 't1', title: 'Page d’accueil' }, 'Site vitrine'), {
    type: 'review',
    title: 'À relire : Page d’accueil',
    body: 'Projet « Site vitrine » : cette partie est prête à être relue.',
    url: '/projets/tache/t1',
    tag: 'review-t1',
  });
  assert.equal(reviewMessage({ id: 't1', title: 'A' }, null).body, 'Cette partie est prête à être relue.');
});

test('chantier qui attend Antoine : le motif remplace le texte d’une ancienne partie', () => {
  const m = reviewMessage({ id: 't1', title: 'Connexion' }, 'Site', 'Fusion automatique coupée : à fusionner par toi.');
  assert.equal(m.type, 'review');
  assert.equal(m.title, 'À toi de jouer : Connexion');
  assert.equal(m.body, 'Fusion automatique coupée : à fusionner par toi.');
  assert.equal(m.url, '/projets/tache/t1');
});

test('question du Master, rapport reçu, PR fusionnée et chantier en échec', () => {
  const q = questionMessage('Un seul écran ou deux ?\n```x```', 'Recettes', 'p1');
  assert.deepEqual([q.type, q.url, q.tag], ['review', '/projets/p1', 'question-p1']);
  assert.equal(q.title, 'Réponds au Master : Recettes');
  assert.doesNotMatch(q.body, /```/);
  assert.equal(q.urgent, true);

  const r = reportMessage({ id: 't1', title: 'Connexion' }, 'Recettes');
  assert.deepEqual([r.type, r.title, r.url, r.tag], ['report', 'Rapport reçu : Connexion', '/projets/tache/t1', 'report-t1']);

  const merged = mergedMessage({ id: 't1', title: 'Connexion', pr_number: 12 }, 'Recettes');
  assert.equal(merged.type, 'merged');
  assert.equal(merged.body, 'La PR n° 12 est fusionnée dans « Recettes ».');
  assert.equal(mergedMessage({ id: 't1', title: 'A', pr_number: null }, null).body, 'La PR est fusionnée.');

  const failed = failedMessage({ id: 't1', title: 'Connexion' }, 'Claude Code n’a pas fini en 45 minutes.');
  assert.deepEqual([failed.type, failed.title], ['failed', 'Chantier en échec : Connexion']);
  assert.match(failed.body, /45 minutes/);
  assert.equal(failedMessage({ id: 't1', title: 'A' }, '').body, 'Le travail de Claude Code a planté.');
});

test('notification d’une question : la question, puis ses choix sur une ligne courte', () => {
  const m = questionMessage('On publie ?\nPourquoi : la fusion attend.\n- Oui (conseillé)\n- Non', 'Recettes', 'p1');
  assert.equal(m.body, 'On publie ?\nChoix : Oui · Non');
  const long = questionMessage(`On publie ?\n- ${'a'.repeat(200)}\n- ${'b'.repeat(200)}`, null, 'p1');
  assert.equal(long.title, 'Réponds au Master');
  assert.equal(long.body.split('\n').length, 2);
  assert.ok(long.body.split('\n')[1].length <= 90);
  assert.equal(questionMessage('', null, 'p1').body, 'Il attend ta réponse.');
});

/** 9 décembre 2026, heure de Paris (UTC+1 en hiver). */
const paris = (time: string) => Date.parse(`2026-12-09T${time}:00+01:00`);
const asked = (time: string) => ({
  message_id: 'm1',
  project_id: 'p1',
  project_name: 'Recettes',
  question: 'On publie ?',
  asked_at: new Date(paris(time)).toISOString(),
});
const remind = (askedAt: string, time: string, states: Record<string, string> = {}) =>
  planReminders({ questions: [asked(askedAt)], states, now: paris(time) });

test('rappels : 30 minutes puis 3 heures, puis plus rien', () => {
  assert.deepEqual(remind('10:00', '10:29'), []);
  const first = remind('10:00', '10:30');
  assert.deepEqual([first[0].key, first[0].from, first[0].to], ['question:m1', null, '1']);
  assert.equal(first[0].message?.tag, 'question-p1');
  assert.deepEqual(remind('10:00', '12:59', { 'question:m1': '1' }), []);
  const second = remind('10:00', '13:00', { 'question:m1': '1' });
  assert.deepEqual([second[0].from, second[0].to], ['1', '2']);
  assert.deepEqual(remind('10:00', '18:00', { 'question:m1': '2' }), []);
});

test('rappels : rien la nuit ; au matin, un seul même si les deux sont en retard', () => {
  assert.ok(isParisNight(paris('22:00')) && isParisNight(paris('07:59')));
  assert.ok(!isParisNight(paris('21:59')) && !isParisNight(paris('08:00')));
  // Heure d'été : 6 h UTC = 8 h à Paris.
  assert.ok(!isParisNight(Date.parse('2026-07-01T06:00:00Z')) && isParisNight(Date.parse('2026-07-01T20:00:00Z')));
  assert.deepEqual(remind('21:45', '22:15'), []);
  const morning = remind('01:00', '08:00');
  assert.equal(morning.length, 1);
  assert.equal(morning[0].to, '2');
});

test('rappels : vieilles questions ignorées, mémoire oubliée quand la question n’attend plus', () => {
  const old = { ...asked('10:00'), asked_at: new Date(paris('10:00') - 25 * 3600_000).toISOString() };
  assert.deepEqual(planReminders({ questions: [old], states: {}, now: paris('10:00') }), []);
  assert.deepEqual(planReminders({ questions: [old], states: { 'question:m1': '1' }, now: paris('10:00') }), [], 'attend encore : on garde');
  assert.deepEqual(planReminders({ questions: [], states: { 'question:m1': '1', 'engine:e1': 'up' }, now: paris('23:00') }), [
    { key: 'question:m1', from: '1', to: null, message: null },
  ]);
  // Les autres alertes ne touchent pas à la mémoire des rappels.
  assert.deepEqual(planAlerts({ engines: [], readings: [], states: { 'question:m1': '1' }, now }), []);
});

test('notification de test : jamais filtrée par les interrupteurs', () => {
  assert.equal(testMessage().type, 'test');
  assert.equal(testMessage().url, '/reglages');
});

test('nom d’un compte', () => {
  assert.equal(accountName('claude-1', [engine()]), 'Claude 1');
  assert.equal(accountName('claude-3', []), 'Claude 3');
  assert.equal(accountName('antigravity', []), 'Gemini');
});

test('serveur : une seule alerte par panne, puis une alerte « de retour »', () => {
  const states: Record<string, string> = {};
  let e = engine();
  const tick = (min: number, p: Partial<Engine> = {}) => {
    const t = now + min * 60000;
    return run(states, planAlerts({ engines: [{ ...e, ...p }], readings: [], states: { ...states }, now: t }));
  };

  // Première vue : on mémorise sans rien dire.
  assert.deepEqual(tick(0), []);
  assert.equal(states['engine:e1'], 'up');
  assert.deepEqual(tick(1), []);

  // Plus de nouvelles depuis 6 minutes : d'abord un soupçon (pas d'alerte), puis la panne à la vérification suivante.
  e = engine({ last_seen_at: at(0) });
  assert.deepEqual(tick(6), []);
  assert.equal(states['engine:e1'], 'suspect');
  const down = tick(7);
  assert.equal(down.length, 1);
  assert.equal(down[0].message?.type, 'down');
  assert.match(down[0].message!.title, /Serveur hors ligne : Serveur Oracle/);
  assert.equal(down[0].message!.url, '/reglages');
  assert.equal(states['engine:e1'], 'down');

  // La panne continue : pas de doublon, même des heures plus tard.
  assert.deepEqual(tick(8), []);
  assert.deepEqual(tick(600), []);

  // Il répond de nouveau : une alerte « de retour », puis plus rien.
  e = engine({ last_seen_at: at(601) });
  const back = tick(601);
  assert.equal(back.length, 1);
  assert.match(back[0].message!.title, /Serveur de retour/);
  assert.equal(back[0].message!.tag, down[0].message!.tag);
  assert.equal(states['engine:e1'], 'up');
  assert.deepEqual(tick(602), []);
});

test('serveur : un redémarrage rapide ou un trou de moins de 5 minutes ne dérange personne', () => {
  const states: Record<string, string> = { 'engine:e1': 'up', 'profile:e1:claude-1': 'up', 'profile:e1:claude-2': 'up' };
  // Arrêt propre (last_seen_at = 1970) vu une fois, puis il repart.
  const stopped = engine({ last_seen_at: new Date(0).toISOString() });
  assert.deepEqual(run(states, planAlerts({ engines: [stopped], readings: [], states: { ...states }, now })), []);
  assert.equal(states['engine:e1'], 'suspect');
  assert.deepEqual(run(states, planAlerts({ engines: [engine()], readings: [], states: { ...states }, now: now + 60000 })), []);
  assert.equal(states['engine:e1'], 'up');
  // Quatre minutes de silence : on attend encore.
  const quiet = engine({ last_seen_at: at(-4) });
  assert.deepEqual(planAlerts({ engines: [quiet], readings: [], states: { ...states }, now }), []);
  assert.ok(ENGINE_DOWN_MS === 5 * 60_000);
});

test('un PC éteint la nuit n’est pas une panne ; ses comptes sont ignorés tant qu’il ne répond pas', () => {
  const pc = engine({ id: 'pc', kind: 'pc', last_seen_at: at(-600) });
  assert.deepEqual(planAlerts({ engines: [pc], readings: [], states: {}, now }), []);
  // Les comptes d'un serveur muet ne génèrent rien non plus (la panne du serveur suffit).
  const silent = engine({ last_seen_at: at(-30), profiles: [{ id: 'claude-1', tool: 'claude', label: 'Claude (compte 1)', ready: false, models: [] }] });
  const changes = planAlerts({ engines: [silent], readings: [], states: { 'profile:e1:claude-1': 'up' }, now });
  assert.deepEqual(changes.map((c) => c.key), ['engine:e1']);
});

test('compte déconnecté : alerte après deux vérifications, puis « de retour »', () => {
  const states: Record<string, string> = {};
  const withReady = (ready: boolean) =>
    engine({
      profiles: [
        { id: 'claude-1', tool: 'claude', label: 'Claude (compte 1) · a@b.fr', ready: true, models: [] },
        { id: 'claude-2', tool: 'claude', label: 'Claude (compte 2)', ready, detail: 'Compte pas encore connecté.', models: [] },
      ],
    });
  const tick = (ready: boolean) => run(states, planAlerts({ engines: [withReady(ready)], readings: [], states: { ...states }, now }));

  assert.deepEqual(tick(true), []);
  assert.equal(states['profile:e1:claude-2'], 'up');
  assert.deepEqual(tick(false), []);
  const down = tick(false);
  assert.equal(down.length, 1);
  assert.equal(down[0].message!.title, 'Compte déconnecté : Claude 2');
  assert.match(down[0].message!.body, /Compte pas encore connecté\. À reconnecter dans Réglages\./);
  assert.deepEqual(tick(false), []);
  const back = tick(true);
  assert.equal(back.length, 1);
  assert.equal(back[0].message!.title, 'Compte de retour : Claude 2');
  assert.deepEqual(tick(true), []);
});

test('compte jamais prêt (outil pas installé) : aucune alerte, même quand on le connecte', () => {
  const states: Record<string, string> = {};
  const e = (ready: boolean) =>
    engine({ profiles: [{ id: 'antigravity', tool: 'antigravity', label: 'Gemini (Google AI Plus)', ready, models: [] }] });
  assert.deepEqual(run(states, planAlerts({ engines: [e(false)], readings: [], states: { ...states }, now })), []);
  assert.equal(states['profile:e1:antigravity'], 'off');
  assert.deepEqual(run(states, planAlerts({ engines: [e(false)], readings: [], states: { ...states }, now })), []);
  assert.deepEqual(run(states, planAlerts({ engines: [e(true)], readings: [], states: { ...states }, now })), []);
  assert.equal(states['profile:e1:antigravity'], 'up');
});

test('limite atteinte puis remise à zéro : une alerte chacune, pas de doublon', () => {
  const states: Record<string, string> = {};
  // Le serveur répond toujours : sa présence suit l'horloge.
  const tick = (readings: QuotaReading[], min = 0) =>
    run(states, planAlerts({ engines: [engine({ last_seen_at: at(min) })], readings, states: { ...states }, now: now + min * 60000 }));

  assert.deepEqual(tick([reading()]), []);

  const full = reading({ status: 'rejected', used_pct: 100, resets_at: at(134) });
  const first = tick([full]);
  assert.equal(first.length, 1);
  assert.equal(first[0].message!.type, 'limit');
  assert.equal(first[0].message!.title, 'Limite atteinte : Claude 1');
  assert.equal(first[0].message!.body, '5 heures. Remise à zéro dans 2 h 14 (vers 13 h 14).');
  assert.equal(first[0].message!.url, '/quotas');
  // Mesures répétées tant que c'est plein : rien de plus.
  assert.deepEqual(tick([full], 1), []);
  assert.deepEqual(tick([reading({ ...full, measured_at: at(5) })], 5), []);

  // L'heure de remise à zéro passe (la mesure, elle, n'a pas bougé) : alerte « remise à zéro ».
  const reset = tick([full], 135);
  assert.equal(reset.length, 1);
  assert.equal(reset[0].message!.type, 'reset');
  assert.equal(reset[0].message!.title, 'Limite remise à zéro : Claude 1');
  assert.equal(reset[0].message!.tag, first[0].message!.tag);
  assert.deepEqual(tick([full], 136), []);
  assert.deepEqual(states, { 'engine:e1': 'up', 'profile:e1:claude-1': 'up', 'profile:e1:claude-2': 'up' });

  // Nouvelle limite plus tard : nouvelle alerte.
  const again = tick([reading({ status: 'rejected', resets_at: at(600) })], 200);
  assert.equal(again.length, 1);
  assert.equal(again[0].message!.type, 'limit');
});

test('limite levée par une nouvelle mesure avant l’heure annoncée : alerte « remise à zéro »', () => {
  const states: Record<string, string> = { 'limit:claude-1:five_hour': 'full' };
  const out = run(states, planAlerts({ engines: [], readings: [reading({ status: 'allowed', used_pct: 3 })], states: { ...states }, now }));
  assert.equal(out.length, 1);
  assert.equal(out[0].message!.type, 'reset');
  assert.equal(states['limit:claude-1:five_hour'], undefined);
});

test('limite sans heure de remise à zéro, ou lointaine', () => {
  const none = limitMessage(reading({ status: 'rejected', resets_at: null }), 'Claude 1', now);
  assert.equal(none.body, '5 heures. On ne sait pas encore quand elle sera remise à zéro.');
  const week = limitMessage(reading({ status: 'rejected', window: 'seven_day', label: '7 jours', resets_at: at(3 * 24 * 60 + 240) }), 'Claude 1', now);
  assert.equal(week.body, '7 jours. Remise à zéro dans 3 j 4 h.');
  assert.equal(resetMessage(reading({ label: '7 jours' }), 'Claude 2').body, '7 jours : tu peux de nouveau l’utiliser.');
});

test('deux vérifications en même temps : un seul gagne le droit d’envoyer', () => {
  const states: Record<string, string> = {};
  const input = { engines: [engine()], readings: [reading({ status: 'rejected' })], states: {}, now };
  const a = planAlerts(input);
  const b = planAlerts(input);
  const sent = [...run(states, a), ...run(states, b)];
  assert.equal(sent.filter((c) => c.message?.type === 'limit').length, 1);
});

test('mémoire d’éléments disparus : oubliée sans notification', () => {
  const states = { 'engine:vieux': 'down', 'profile:vieux:claude-1': 'up', 'limit:claude-9:five_hour': 'full', 'autre:truc': 'x' };
  const changes = planAlerts({ engines: [], readings: [], states, now });
  assert.deepEqual(
    changes.map((c) => [c.key, c.to, c.message]),
    [
      ['engine:vieux', null, null],
      ['profile:vieux:claude-1', null, null],
      ['limit:claude-9:five_hour', null, null],
    ],
  );
});

test('navigateur : iPhone hors écran d’accueil, navigateur trop ancien, tout va bien', () => {
  const base = { userAgent: 'Mozilla/5.0 Chrome', standalone: false, hasServiceWorker: true, hasPushManager: true, hasNotification: true };
  assert.equal(pushSupport(base), 'ok');
  const iphone = { ...base, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) Safari', hasPushManager: false };
  assert.equal(pushSupport(iphone), 'ios-install');
  assert.equal(pushSupport({ ...iphone, standalone: true, hasPushManager: true }), 'ok');
  // iPad qui se présente comme un Mac.
  assert.equal(pushSupport({ ...base, platform: 'MacIntel', maxTouchPoints: 5 }), 'ios-install');
  assert.equal(pushSupport({ ...base, platform: 'MacIntel', maxTouchPoints: 0 }), 'ok');
  assert.equal(pushSupport({ ...base, hasPushManager: false }), 'unsupported');
  assert.equal(pushSupport({ ...base, hasServiceWorker: false }), 'unsupported');
  assert.equal(pushSupport({ ...base, hasNotification: false }), 'unsupported');
});

test('clé publique VAPID : base64 « URL » vers octets', () => {
  assert.deepEqual([...applicationServerKeyBytes('AQID')], [1, 2, 3]);
  assert.deepEqual([...applicationServerKeyBytes('-_8')], [251, 255]);
  assert.equal(applicationServerKeyBytes('').length, 0);
});
