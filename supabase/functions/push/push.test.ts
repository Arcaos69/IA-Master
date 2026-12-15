// Logique de la fonction « push » avec une base simulée en mémoire et un faux envoi (le vrai Web Push est testé
// dans webpush.test.ts). Lancer : cd supabase/functions/push && deno test --allow-env --allow-read .
import { assert, assertEquals } from 'jsr:@std/assert@1';

import { fakeDb, type Row } from '../_shared/fake-db.ts';
import { handlePush, type PushDeps, type PushRequest, sameSecret, type SendResult, type WebPush } from './push.ts';

const SECRET = 'secret-partage-genere-par-la-migration';
const URL_BASE = 'https://abcdefgh.supabase.co';
const OWNER = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000a2';
const NOW = Date.parse('2026-12-09T10:00:00Z');
const at = (min: number) => new Date(NOW + min * 60_000).toISOString();

type Sent = { endpoint: string; keys: unknown; contact: string; message: Record<string, string | boolean> };

function setup(extra: Record<string, Row[]> = {}, behaviour: (endpoint: string) => SendResult = () => 'sent') {
  const tables: Record<string, Row[]> = {
    push_config: [{ id: true, functions_url: null, vapid_keys: null, trigger_secret: SECRET }],
    push_subscriptions: [
      { id: 's1', owner_id: OWNER, endpoint: 'https://push.example/phone', p256dh: 'p1', auth_secret: 'a1' },
      { id: 's2', owner_id: OWNER, endpoint: 'https://push.example/laptop', p256dh: 'p2', auth_secret: 'a2' },
      { id: 's3', owner_id: OTHER, endpoint: 'https://push.example/other', p256dh: 'p3', auth_secret: 'a3' },
    ],
    fcm_tokens: [],
    notification_prefs: [],
    notification_state: [],
    chats: [],
    chat_messages: [],
    projects: [],
    tasks: [],
    engines: [],
    quota_readings: [],
    // La vue open_questions de la base (testée en SQL) : les tests écrivent directement ses lignes.
    open_questions: [],
    ...extra,
  };
  const sent: Sent[] = [];
  const counters = { generated: 0 };
  const webPush: WebPush = {
    generateKeys() {
      counters.generated++;
      return Promise.resolve({ publicKey: { x: `x${counters.generated}`, y: 'y' }, privateKey: { d: `d${counters.generated}` } });
    },
    publicKey: (keys) => `PUB-${keys.publicKey.x}`,
    sender: (keys, contact) => (target, payload) => {
      sent.push({ endpoint: target.endpoint, keys, contact, message: JSON.parse(payload) });
      return Promise.resolve(behaviour(target.endpoint));
    },
  };
  // claim_notification_state : même règle que la fonction SQL (une seule appelante gagne).
  const rpcs = {
    claim_notification_state: (a: Row) => {
      const rows = tables.notification_state;
      const row = rows.find((r) => r.owner_id === a.p_owner && r.key === a.p_key);
      if (a.p_from === null) {
        if (a.p_to === null || row) return false;
        rows.push({ owner_id: a.p_owner, key: a.p_key, state: a.p_to });
        return true;
      }
      if (!row || row.state !== a.p_from) return false;
      if (a.p_to === null) rows.splice(rows.indexOf(row), 1);
      else row.state = a.p_to;
      return true;
    },
  };
  let now = NOW;
  const deps: PushDeps = { db: fakeDb(tables, rpcs) as never, projectUrl: URL_BASE, webPush, now: () => now };
  const internal = (body: unknown, secret: string | null = SECRET): PushRequest => ({ mode: 'internal', secret, body });
  const user = (body: unknown, userId = OWNER): PushRequest => ({ mode: 'user', userId, body });
  return {
    tables,
    sent,
    counters,
    deps,
    internal,
    user,
    clock: (minutes: number) => (now = NOW + minutes * 60_000),
    call: (request: PushRequest) => handlePush(deps, request),
  };
}

const chatSeed = (kind = 'free', taskId: string | null = null) => ({
  chats: [{ id: 'c1', owner_id: OWNER, title: 'Idées de nom', kind, task_id: taskId }],
  chat_messages: [
    { id: 'm1', owner_id: OWNER, chat_id: 'c1', role: 'assistant', status: 'done', content: '## Voici\n\n**Trois** idées : Atelier, Carnet, Établi.' },
    { id: 'm2', owner_id: OWNER, chat_id: 'c1', role: 'assistant', status: 'running', content: 'En cours…' },
    { id: 'm3', owner_id: OWNER, chat_id: 'c1', role: 'user', status: 'done', content: 'Bonjour' },
  ],
});

Deno.test('secret partagé : comparaison exacte', () => {
  assert(sameSecret('abc', 'abc'));
  assert(!sameSecret('abc', 'abd'));
  assert(!sameSecret('abc', 'abcd'));
  assert(!sameSecret('', 'a'));
  assert(sameSecret('', ''));
});

Deno.test('appel de la base sans bon secret : refusé sans rien toucher ni générer de clé', async () => {
  const t = setup(chatSeed());
  assertEquals((await t.call(t.internal({ type: 'reply', id: 'm1' }, null))).status, 401);
  assertEquals((await t.call(t.internal({ type: 'reply', id: 'm1' }, 'mauvais'))).status, 401);
  assertEquals((await t.call(t.internal({ type: 'reply', id: 'm1' }, SECRET + 'x'))).status, 401);
  assertEquals(t.sent.length, 0);
  assertEquals(t.counters.generated, 0);
  assertEquals(t.tables.push_config[0].vapid_keys, null);
  assertEquals(t.tables.push_config[0].functions_url, null);
});

Deno.test('événement inconnu ou mal formé : refusé', async () => {
  const t = setup();
  assertEquals((await t.call(t.internal({ type: 'autre' }))).status, 400);
  assertEquals((await t.call(t.internal({ type: 'reply' }))).status, 400);
  assertEquals((await t.call(t.internal({ type: 'reply', id: 42 }))).status, 400);
  assertEquals((await t.call(t.internal(null))).status, 400);
  assertEquals(t.sent.length, 0);
});

Deno.test('premier appel : clés VAPID générées et rangées une fois, adresse de la fonction inscrite', async () => {
  const t = setup(chatSeed());
  assertEquals((await t.call(t.internal({ type: 'reply', id: 'm1' }))).status, 200);
  assertEquals(t.counters.generated, 1);
  assertEquals(t.tables.push_config[0].vapid_keys, { publicKey: { x: 'x1', y: 'y' }, privateKey: { d: 'd1' } });
  assertEquals(t.tables.push_config[0].functions_url, `${URL_BASE}/functions/v1/push`);
  // Les appels suivants gardent la même paire (changer de clés casserait tous les abonnements).
  await t.call(t.internal({ type: 'reply', id: 'm1' }));
  await t.call(t.user({ action: 'key' }));
  assertEquals(t.counters.generated, 1);
  assertEquals(t.tables.push_config[0].vapid_keys, { publicKey: { x: 'x1', y: 'y' }, privateKey: { d: 'd1' } });
});

Deno.test('deux premiers appels en même temps : une seule paire de clés reste, utilisée par tous', async () => {
  const t = setup(chatSeed());
  const [a, b] = await Promise.all([t.call(t.user({ action: 'key' })), t.call(t.user({ action: 'key' }, OTHER))]);
  assertEquals(a.status, 200);
  assertEquals(b.status, 200);
  assertEquals(a.body.publicKey, b.body.publicKey, 'la même clé publique pour tout le monde');
  const stored = t.tables.push_config[0].vapid_keys as { publicKey: { x: string } };
  assertEquals(a.body.publicKey, `PUB-${stored.publicKey.x}`);
  assertEquals(t.tables.push_config.length, 1);
});

Deno.test('l’adresse de la fonction est corrigée si elle change, jamais deux lignes de réglages', async () => {
  const t = setup();
  t.tables.push_config[0].functions_url = 'https://ancien.supabase.co/functions/v1/push';
  t.deps.projectUrl = `${URL_BASE}/`;
  await t.call(t.user({ action: 'key' }));
  assertEquals(t.tables.push_config[0].functions_url, `${URL_BASE}/functions/v1/push`);
  t.tables.push_config.length = 0;
  await t.call(t.user({ action: 'key' }));
  assertEquals(t.tables.push_config.length, 1, 'ligne recréée si elle manquait');
});

Deno.test('réponse d’IA : notification à tous les appareils d’Antoine, jamais à ceux des autres', async () => {
  const t = setup(chatSeed());
  const r = await t.call(t.internal({ type: 'reply', id: 'm1' }));
  assertEquals(r, { status: 200, body: { sent: 2, failed: 0, removed: 0, total: 2 } });
  assertEquals(t.sent.map((s) => s.endpoint).sort(), ['https://push.example/laptop', 'https://push.example/phone']);
  assertEquals(t.sent[0].message, {
    type: 'reply',
    title: 'Idées de nom',
    body: 'Voici Trois idées : Atelier, Carnet, Établi.',
    url: '/atelier/discussions/c1',
    tag: 'reply-c1',
  });
  // Les clés VAPID et le contact (adresse https du projet) servent à signer.
  assertEquals(t.sent[0].keys, t.tables.push_config[0].vapid_keys);
  assertEquals(t.sent[0].contact, URL_BASE);
});

Deno.test('conversation de pilotage : le clic ouvre la partie', async () => {
  const t = setup(chatSeed('pilot', 'task-9'));
  await t.call(t.internal({ type: 'reply', id: 'm1' }));
  assertEquals(t.sent[0].message.url, '/projets/tache/task-9');
});

Deno.test('réponse pas terminée, message d’Antoine ou inconnu : aucune notification', async () => {
  const t = setup(chatSeed());
  for (const id of ['m2', 'm3', 'inconnu']) {
    const r = await t.call(t.internal({ type: 'reply', id }));
    assertEquals(r.status, 200);
    assertEquals(r.body, { skipped: 'message' });
  }
  assertEquals(t.sent.length, 0);
});

Deno.test('interrupteur coupé : rien n’est envoyé pour ce type, le reste continue', async () => {
  const t = setup({
    ...chatSeed(),
    notification_prefs: [{ owner_id: OWNER, type: 'reply', enabled: false }, { owner_id: OTHER, type: 'review', enabled: false }],
  });
  assertEquals((await t.call(t.internal({ type: 'reply', id: 'm1' }))).body.skipped, 'reglage');
  assertEquals(t.sent.length, 0);
  // La notification de test n'est jamais filtrée.
  assertEquals((await t.call(t.user({ action: 'test' }))).body.sent, 2);
  // Une autre ligne de réglages (autre utilisateur, autre type) ne change rien pour Antoine.
  t.tables.notification_prefs[0].enabled = true;
  assertEquals((await t.call(t.internal({ type: 'reply', id: 'm1' }))).body.sent, 2);
});

Deno.test('abonnements expirés (404, 410) retirés ; les autres échecs gardent l’abonnement', async () => {
  const t = setup(chatSeed(), (endpoint) => (endpoint.endsWith('phone') ? 'gone' : 'failed'));
  const r = await t.call(t.internal({ type: 'reply', id: 'm1' }));
  assertEquals(r.body, { sent: 0, failed: 1, removed: 1, total: 2 });
  assertEquals(t.tables.push_subscriptions.map((s) => s.id), ['s2', 's3']);
});

Deno.test('un envoi qui plante n’empêche pas les autres appareils', async () => {
  const t = setup(chatSeed());
  const original = t.deps.webPush.sender;
  t.deps.webPush.sender = (keys, contact) => {
    const send = original(keys, contact);
    return (target, payload) => (target.endpoint.endsWith('phone') ? Promise.reject(new Error('boum')) : send(target, payload));
  };
  const r = await t.call(t.internal({ type: 'reply', id: 'm1' }));
  assertEquals(r.body, { sent: 1, failed: 1, removed: 0, total: 2 });
});

Deno.test('partie à relire : projet et lien vers la partie', async () => {
  const t = setup({
    projects: [{ id: 'p1', owner_id: OWNER, name: 'Site vitrine' }],
    tasks: [
      { id: 't1', owner_id: OWNER, project_id: 'p1', title: 'Page d’accueil', status: 'review' },
      { id: 't2', owner_id: OWNER, project_id: 'p1', title: 'Contact', status: 'in_progress' },
    ],
  });
  const r = await t.call(t.internal({ type: 'review', id: 't1' }));
  assertEquals(r.body.sent, 2);
  assertEquals(t.sent[0].message, {
    type: 'review',
    title: 'À relire : Page d’accueil',
    body: 'Projet « Site vitrine » : cette partie est prête à être relue.',
    url: '/projets/tache/t1',
    tag: 'review-t1',
  });
  // Plus à relire entre-temps, ou inconnue : rien.
  assertEquals((await t.call(t.internal({ type: 'review', id: 't2' }))).body, { skipped: 'partie' });
  assertEquals((await t.call(t.internal({ type: 'review', id: 'nope' }))).body, { skipped: 'partie' });
  assertEquals(t.sent.length, 2);
});

// --- Chantiers et Master ---------------------------------------------------------------------------------------------

const masterSeed = (extra: Record<string, Row[]> = {}): Record<string, Row[]> => ({
  projects: [{ id: 'p1', owner_id: OWNER, name: 'Site vitrine' }],
  tasks: [
    { id: 't1', owner_id: OWNER, project_id: 'p1', title: 'Connexion', status: 'review', run_state: 'failed', attention: 'Claude Code s’est arrêté : limite atteinte.', pr_number: null },
    { id: 't2', owner_id: OWNER, project_id: 'p1', title: 'Contact', status: 'review', run_state: 'reported', attention: 'Fusion automatique coupée : fusionne toi-même.', pr_number: 7 },
    { id: 't3', owner_id: OWNER, project_id: 'p1', title: 'Accueil', status: 'done', run_state: 'merged', attention: '', pr_number: 12 },
    { id: 't4', owner_id: OWNER, project_id: 'p1', title: 'Pied de page', status: 'in_progress', run_state: 'running', attention: '', pr_number: null },
  ],
  chats: [
    { id: 'cm', owner_id: OWNER, project_id: 'p1', title: 'Master', kind: 'master', task_id: null },
    { id: 'cw', owner_id: OWNER, project_id: 'p1', title: 'Session', kind: 'worker', task_id: 't1' },
  ],
  chat_messages: [],
  ...extra,
});

Deno.test('chantier en échec : notification « en échec » avec la raison, jamais « À relire »', async () => {
  const t = setup(masterSeed());
  const r = await t.call(t.internal({ type: 'review', id: 't1' }));
  assertEquals(r.body.sent, 2);
  assertEquals(t.sent[0].message, {
    type: 'failed',
    title: 'Chantier en échec : Connexion',
    body: 'Claude Code s’est arrêté : limite atteinte.',
    url: '/projets/tache/t1',
    tag: 'failed-t1',
  });
  // Un autre motif (fusion refusée) : « À toi de jouer », avec le motif.
  const other = await t.call(t.internal({ type: 'review', id: 't2' }));
  assertEquals(other.body.sent, 2);
  assertEquals(t.sent[2].message.type, 'review');
  assertEquals(t.sent[2].message.title, 'À toi de jouer : Contact');
  assertEquals(t.sent[2].message.body, 'Fusion automatique coupée : fusionne toi-même.');
});

Deno.test('rapport de chantier : une notification pour le rapport, pas pour un message normal', async () => {
  const t = setup(masterSeed({
    chat_messages: [
      { id: 'r1', owner_id: OWNER, chat_id: 'cm', role: 'user', status: 'done', kind: 'report', chantier_id: 't3', content: 'Rapport' },
      { id: 'r2', owner_id: OWNER, chat_id: 'cm', role: 'user', status: 'done', kind: 'text', chantier_id: null, content: 'Bonjour' },
      { id: 'r3', owner_id: OWNER, chat_id: 'cm', role: 'user', status: 'done', kind: 'report', chantier_id: 'inconnu', content: 'Rapport' },
    ],
  }));
  const r = await t.call(t.internal({ type: 'report', id: 'r1' }));
  assertEquals(r.body.sent, 2);
  assertEquals(t.sent[0].message, {
    type: 'report',
    title: 'Rapport reçu : Accueil',
    body: 'Projet « Site vitrine » : le Master relit le travail de Claude Code.',
    url: '/projets/tache/t3',
    tag: 'report-t3',
  });
  assertEquals((await t.call(t.internal({ type: 'report', id: 'r2' }))).body, { skipped: 'message' });
  assertEquals((await t.call(t.internal({ type: 'report', id: 'r3' }))).body, { skipped: 'chantier' });
  assertEquals((await t.call(t.internal({ type: 'report', id: 'absent' }))).body, { skipped: 'message' });
  assertEquals(t.sent.length, 2);
});

Deno.test('PR fusionnée : notification seulement si le chantier est bien fusionné', async () => {
  const t = setup(masterSeed());
  const r = await t.call(t.internal({ type: 'merged', id: 't3' }));
  assertEquals(r.body.sent, 2);
  assertEquals(t.sent[0].message, {
    type: 'merged',
    title: 'PR fusionnée : Accueil',
    body: 'La PR n° 12 est fusionnée dans « Site vitrine ».',
    url: '/projets/tache/t3',
    tag: 'merged-t3',
  });
  for (const id of ['t1', 't4', 'nope']) {
    assertEquals((await t.call(t.internal({ type: 'merged', id }))).body, { skipped: 'chantier' });
  }
  assertEquals(t.sent.length, 2);
});

Deno.test('question du Master : notification avec la question, vers la page du projet', async () => {
  const question = [{ kind: 'question', status: 'done', message: 'Un écran de connexion ou deux ?' }];
  const t = setup(masterSeed({
    chat_messages: [
      { id: 'q1', owner_id: OWNER, chat_id: 'cm', role: 'assistant', status: 'done', content: 'Une question.', actions: question },
      { id: 'q2', owner_id: OWNER, chat_id: 'cm', role: 'assistant', status: 'done', content: 'Lancé.', actions: [{ kind: 'note', status: 'done', message: 'ok' }] },
      { id: 'q3', owner_id: OWNER, chat_id: 'cm', role: 'assistant', status: 'running', content: '', actions: question },
      { id: 'q4', owner_id: OWNER, chat_id: 'cw', role: 'assistant', status: 'done', content: 'Session', actions: question },
      { id: 'q5', owner_id: OWNER, chat_id: 'cm', role: 'assistant', status: 'done', content: 'Rien', actions: null },
    ],
  }));
  const r = await t.call(t.internal({ type: 'question', id: 'q1' }));
  assertEquals(r.body.sent, 2);
  assertEquals(t.sent[0].message, {
    type: 'review',
    title: 'Réponds au Master : Site vitrine',
    body: 'Un écran de connexion ou deux ?',
    url: '/projets/p1',
    tag: 'question-p1',
    urgent: true,
  });
  assertEquals((await t.call(t.internal({ type: 'question', id: 'q2' }))).body, { skipped: 'question' });
  assertEquals((await t.call(t.internal({ type: 'question', id: 'q3' }))).body, { skipped: 'message' });
  assertEquals((await t.call(t.internal({ type: 'question', id: 'q4' }))).body, { skipped: 'discussion' });
  assertEquals((await t.call(t.internal({ type: 'question', id: 'q5' }))).body, { skipped: 'question' });
  assertEquals(t.sent.length, 2);
});

Deno.test('réponses : pas de notification pour la session de travail ni pour le Master qui relit un rapport tout seul', async () => {
  const t = setup(masterSeed({
    chat_messages: [
      { id: 'u1', owner_id: OWNER, chat_id: 'cm', role: 'user', status: 'done', kind: 'report', content: 'Rapport' },
      { id: 'a1', owner_id: OWNER, chat_id: 'cm', role: 'assistant', status: 'done', content: 'Je relis, tout est bon.' },
      { id: 'a2', owner_id: OWNER, chat_id: 'cw', role: 'assistant', status: 'done', content: 'J’ai fini.' },
    ],
  }));
  assertEquals((await t.call(t.internal({ type: 'reply', id: 'a2' }))).body, { skipped: 'session de travail' });
  assertEquals((await t.call(t.internal({ type: 'reply', id: 'a1' }))).body, { skipped: 'réponse automatique' });
  assertEquals(t.sent.length, 0);

  // Réponse du Master à un message d'Antoine : notification normale.
  const asked = setup(masterSeed({
    chat_messages: [
      { id: 'u1', owner_id: OWNER, chat_id: 'cm', role: 'user', status: 'done', kind: 'text', content: 'Où en est-on ?' },
      { id: 'a1', owner_id: OWNER, chat_id: 'cm', role: 'assistant', status: 'done', content: 'Deux chantiers en cours.' },
    ],
  }));
  assertEquals((await asked.call(asked.internal({ type: 'reply', id: 'a1' }))).body.sent, 2);
  assertEquals(asked.sent[0].message.type, 'reply');

  // Le Master ne fait que réagir d'un emoji : pas de notification ; avec du texte en plus, elle part.
  const reacted = setup(masterSeed({
    chat_messages: [
      { id: 'u1', owner_id: OWNER, chat_id: 'cm', role: 'user', status: 'done', kind: 'text', content: 'Merci' },
      { id: 'a1', owner_id: OWNER, chat_id: 'cm', role: 'assistant', status: 'done', content: '```reagir\n{"emoji":"👍"}\n```' },
      { id: 'a2', owner_id: OWNER, chat_id: 'cm', role: 'assistant', status: 'done', content: 'Avec plaisir !\n\n```reagir\n{"emoji":"👍"}\n```' },
    ],
  }));
  assertEquals((await reacted.call(reacted.internal({ type: 'reply', id: 'a1' }))).body, { skipped: 'réaction' });
  assertEquals(reacted.sent.length, 0);
  assertEquals((await reacted.call(reacted.internal({ type: 'reply', id: 'a2' }))).body.sent, 2);
});

Deno.test('réglages : chaque nouveau type a son interrupteur', async () => {
  const t = setup(masterSeed({
    notification_prefs: [
      { owner_id: OWNER, type: 'failed', enabled: false },
      { owner_id: OWNER, type: 'merged', enabled: false },
    ],
  }));
  assertEquals((await t.call(t.internal({ type: 'review', id: 't1' }))).body.skipped, 'reglage');
  assertEquals((await t.call(t.internal({ type: 'merged', id: 't3' }))).body.skipped, 'reglage');
  assertEquals((await t.call(t.internal({ type: 'review', id: 't2' }))).body.sent, 2, 'les autres types continuent');
});

const server = (lastSeenMin: number, ready = true) => ({
  id: 'e1',
  owner_id: OWNER,
  name: 'Serveur Oracle',
  kind: 'server',
  platform: 'linux',
  version: '1',
  profiles: [{ id: 'claude-1', tool: 'claude', label: 'Claude (compte 1) · a@b.fr', ready, detail: 'Compte pas encore connecté.', models: [] }],
  last_seen_at: at(lastSeenMin),
  created_at: at(-9999),
});

const quota = (p: Row = {}) => ({
  id: 'q1',
  owner_id: OWNER,
  engine_id: 'e1',
  profile_id: 'claude-1',
  tool: 'claude',
  window: 'five_hour',
  label: '5 heures',
  status: 'allowed',
  used_pct: 30,
  resets_at: at(120),
  source: 'officiel',
  measured_at: at(0),
  ...p,
});

const titles = (t: ReturnType<typeof setup>) => t.sent.filter((s) => s.endpoint.endsWith('phone')).map((s) => s.message.title);

Deno.test('panne du serveur : une seule notification, puis « de retour », vérification après vérification', async () => {
  const t = setup({ engines: [server(0)] });
  const tick = () => t.call(t.internal({ type: 'tick' }));

  t.clock(0);
  await tick();
  assertEquals(titles(t), [], 'première vue : on mémorise sans rien dire');

  // Le serveur se tait. À 6 min : soupçon ; à 7 min : panne annoncée.
  t.clock(6);
  await tick();
  assertEquals(titles(t), []);
  t.clock(7);
  await tick();
  assertEquals(titles(t), ['Serveur hors ligne : Serveur Oracle']);
  assertEquals(t.sent.length, 2, 'les deux appareils d’Antoine, pas celui de l’autre utilisateur');

  // La panne dure : pas de répétition.
  for (const m of [8, 9, 30, 120]) {
    t.clock(m);
    await tick();
  }
  assertEquals(titles(t).length, 1);

  // Il revient.
  t.tables.engines[0].last_seen_at = at(121);
  t.clock(121);
  await tick();
  assertEquals(titles(t), ['Serveur hors ligne : Serveur Oracle', 'Serveur de retour : Serveur Oracle']);
  t.clock(122);
  t.tables.engines[0].last_seen_at = at(122);
  await tick();
  assertEquals(titles(t).length, 2);
  assertEquals(t.tables.notification_state.find((s) => s.key === 'engine:e1')?.state, 'up');
});

Deno.test('compte déconnecté : notification puis retour', async () => {
  const t = setup({ engines: [server(0)] });
  const tick = (min: number, ready: boolean) => {
    t.tables.engines[0] = server(min, ready);
    t.clock(min);
    return t.call(t.internal({ type: 'tick' }));
  };
  await tick(0, true);
  await tick(1, false);
  assertEquals(titles(t), []);
  await tick(2, false);
  assertEquals(titles(t), ['Compte déconnecté : Claude 1']);
  assertEquals(t.sent[0].message.body, 'Compte pas encore connecté. À reconnecter dans Réglages.');
  await tick(3, false);
  assertEquals(titles(t).length, 1);
  await tick(4, true);
  assertEquals(titles(t), ['Compte déconnecté : Claude 1', 'Compte de retour : Claude 1']);
});

Deno.test('limite atteinte puis remise à zéro : une notification chacune, même avec des vérifications simultanées', async () => {
  const t = setup({ engines: [server(0)], quota_readings: [quota()] });
  const tick = async (min: number, n = 1) => {
    t.tables.engines[0].last_seen_at = at(min);
    t.clock(min);
    await Promise.all(Array.from({ length: n }, () => t.call(t.internal({ type: 'tick', owner_id: OWNER }))));
  };
  await tick(0);
  assertEquals(titles(t), []);

  // Mesure « pleine » : deux vérifications en même temps (déclencheur + minute), une seule notification.
  t.tables.quota_readings[0] = quota({ status: 'rejected', used_pct: 100, measured_at: at(5) });
  await tick(5, 2);
  assertEquals(titles(t), ['Limite atteinte : Claude 1']);
  assertEquals(t.sent[0].message.body, '5 heures. Remise à zéro dans 1 h 55 (vers 13 h 00).');
  assertEquals(t.sent[0].message.url, '/quotas');
  await tick(6, 3);
  assertEquals(titles(t).length, 1, 'pas de doublon tant que c’est plein');

  // L'heure de remise à zéro passe.
  await tick(121, 2);
  assertEquals(titles(t), ['Limite atteinte : Claude 1', 'Limite remise à zéro : Claude 1']);
  await tick(122, 2);
  assertEquals(titles(t).length, 2);
  assertEquals(t.tables.notification_state.some((s) => String(s.key).startsWith('limit:')), false);
});

Deno.test('limite ou panne avec l’interrupteur coupé : rien d’envoyé, et pas de rattrapage plus tard', async () => {
  const t = setup({
    engines: [server(0)],
    quota_readings: [quota({ status: 'rejected', used_pct: 100 })],
    notification_prefs: [{ owner_id: OWNER, type: 'limit', enabled: false }],
  });
  t.clock(0);
  await t.call(t.internal({ type: 'tick' }));
  assertEquals(t.sent.length, 0);
  assertEquals(t.tables.notification_state.find((s) => s.key === 'limit:claude-1:five_hour')?.state, 'full');
  // On réactive : la limite déjà signalée en silence ne revient pas.
  t.tables.notification_prefs[0].enabled = true;
  t.tables.engines[0].last_seen_at = at(1);
  t.clock(1);
  await t.call(t.internal({ type: 'tick' }));
  assertEquals(t.sent.length, 0);
});

Deno.test('vérification générale : seulement les utilisateurs qui ont un appareil abonné', async () => {
  const t = setup({
    engines: [server(0), { ...server(-60), id: 'e2', owner_id: '00000000-0000-4000-8000-0000000000a9', name: 'Serveur d’un autre sans appareil' }],
    quota_readings: [
      quota({ status: 'rejected', used_pct: 100 }),
      quota({ id: 'q9', owner_id: '00000000-0000-4000-8000-0000000000a9', engine_id: 'e2', status: 'rejected' }),
    ],
  });
  t.clock(0);
  const r = await t.call(t.internal({ type: 'tick' }));
  assertEquals(r.body.owners, 2, 'Antoine et l’autre utilisateur abonné (OTHER)');
  assertEquals(titles(t), ['Limite atteinte : Claude 1']);
  assertEquals(t.tables.notification_state.some((s) => s.owner_id === '00000000-0000-4000-8000-0000000000a9'), false);
});

Deno.test('appel de l’app : clé publique pour s’abonner', async () => {
  const t = setup();
  const r = await t.call(t.user({ action: 'key' }));
  assertEquals(r, { status: 200, body: { publicKey: 'PUB-x1' } });
  assertEquals((await t.call(t.user({ action: 'autre' }))).status, 400);
  assertEquals((await t.call(t.user(null))).status, 400);
});

Deno.test('notification de test : tous les appareils de la personne, ou celui qu’on désigne', async () => {
  const t = setup();
  const all = await t.call(t.user({ action: 'test' }));
  assertEquals(all, { status: 200, body: { sent: 2, failed: 0, removed: 0, total: 2 } });
  assertEquals(t.sent[0].message.type, 'test');
  assertEquals(t.sent[0].message.url, '/reglages');
  t.sent.length = 0;

  const one = await t.call(t.user({ action: 'test', endpoint: 'https://push.example/laptop' }));
  assertEquals(one.body.total, 1);
  assertEquals(t.sent.map((s) => s.endpoint), ['https://push.example/laptop']);
  t.sent.length = 0;

  // Jamais l'appareil de quelqu'un d'autre, même en donnant son adresse.
  const stolen = await t.call(t.user({ action: 'test', endpoint: 'https://push.example/other' }));
  assertEquals(stolen.status, 404);
  assertEquals(t.sent.length, 0);

  // Aucun appareil abonné : message clair.
  const none = await t.call(t.user({ action: 'test' }, '00000000-0000-4000-8000-0000000000ff'));
  assertEquals(none.status, 404);
  assert(String(none.body.error).includes('Active d’abord'));
});

Deno.test('test avec un abonnement expiré : retiré, l’app est prévenue qu’aucun envoi n’a abouti', async () => {
  const t = setup({}, () => 'gone');
  const r = await t.call(t.user({ action: 'test', endpoint: 'https://push.example/phone' }));
  assertEquals(r.body, { sent: 0, failed: 0, removed: 1, total: 1 });
  assertEquals(t.tables.push_subscriptions.some((s) => s.id === 's1'), false);
});

// --- Téléphones Android (FCM) -------------------------------------------------------------------------------------------

const phones = (): Row[] => [
  { id: 'f1', owner_id: OWNER, token: 'jeton-pixel', device: 'Pixel' },
  { id: 'f2', owner_id: OWNER, token: 'jeton-vieux', device: 'Vieux' },
  { id: 'f3', owner_id: OTHER, token: 'jeton-autre', device: 'Autre' },
];

/** Un faux envoi FCM : note chaque appel, réponse choisie par jeton. */
function withFcm(t: ReturnType<typeof setup>, behaviour: (token: string) => SendResult = () => 'sent') {
  const fcmSent: Array<{ token: string; type: string; url: string }> = [];
  t.deps.fcm = (token, message) => {
    fcmSent.push({ token, type: message.type, url: message.url });
    return Promise.resolve(behaviour(token));
  };
  return fcmSent;
}

Deno.test('Android : une réponse part sur les navigateurs ET sur les téléphones du compte', async () => {
  const t = setup({ ...chatSeed(), fcm_tokens: phones() });
  const fcmSent = withFcm(t);
  const r = await t.call(t.internal({ type: 'reply', id: 'm1' }));
  assertEquals(r.body, { sent: 4, failed: 0, removed: 0, total: 4 });
  assertEquals(fcmSent.map((s) => s.token).sort(), ['jeton-pixel', 'jeton-vieux']);
  assertEquals(fcmSent[0].type, 'reply');
  assertEquals(fcmSent[0].url, '/atelier/discussions/c1');
});

Deno.test('Android : les interrupteurs de notification s’appliquent aussi au téléphone', async () => {
  const t = setup({
    ...chatSeed(),
    fcm_tokens: phones(),
    notification_prefs: [{ owner_id: OWNER, type: 'reply', enabled: false }],
  });
  const fcmSent = withFcm(t);
  assertEquals((await t.call(t.internal({ type: 'reply', id: 'm1' }))).body.skipped, 'reglage');
  assertEquals(fcmSent.length, 0);
  assertEquals(t.sent.length, 0);
});

Deno.test('Android : jetons déclarés disparus retirés, les autres échecs gardent le jeton', async () => {
  const t = setup({ ...chatSeed(), fcm_tokens: phones() });
  withFcm(t, (token) => (token === 'jeton-vieux' ? 'gone' : 'failed'));
  const r = await t.call(t.internal({ type: 'reply', id: 'm1' }));
  assertEquals(r.body, { sent: 2, failed: 1, removed: 1, total: 4 });
  assertEquals(t.tables.fcm_tokens.map((f) => f.id).sort(), ['f1', 'f3']);
  assertEquals(t.tables.push_subscriptions.length, 3, 'aucun abonnement web retiré');
});

Deno.test('Android : sans FCM_SERVICE_ACCOUNT, le mobile est ignoré sans erreur', async () => {
  const t = setup({ ...chatSeed(), fcm_tokens: phones() });
  assertEquals(t.deps.fcm, undefined);
  const r = await t.call(t.internal({ type: 'reply', id: 'm1' }));
  assertEquals(r, { status: 200, body: { sent: 2, failed: 0, removed: 0, total: 2 } });
  assertEquals(t.tables.fcm_tokens.length, 3, 'jetons intacts');
});

Deno.test('Android : un compte qui n’a qu’un téléphone reçoit les alertes de la minute', async () => {
  const t = setup({ push_subscriptions: [], fcm_tokens: phones() });
  withFcm(t);
  const r = await t.call(t.internal({ type: 'tick' }));
  assertEquals(r.body.owners, 2, 'les deux comptes ayant un jeton sont vérifiés');
  // Sans FCM configuré, personne n'est vérifié : rien à envoyer.
  const sans = setup({ push_subscriptions: [], fcm_tokens: phones() });
  assertEquals((await sans.call(sans.internal({ type: 'tick' }))).body.owners, 0);
});

Deno.test('Android : notification de test sur un téléphone précis, jamais celui d’un autre compte', async () => {
  const t = setup({ fcm_tokens: phones() });
  const fcmSent = withFcm(t);
  const one = await t.call(t.user({ action: 'test', token: 'jeton-pixel' }));
  assertEquals(one, { status: 200, body: { sent: 1, failed: 0, removed: 0, total: 1 } });
  assertEquals(fcmSent, [{ token: 'jeton-pixel', type: 'test', url: '/reglages' }]);
  assertEquals(t.sent.length, 0, 'aucun navigateur touché par un test de téléphone');

  const stolen = await t.call(t.user({ action: 'test', token: 'jeton-autre' }));
  assertEquals(stolen.status, 404);
  assertEquals(fcmSent.length, 1);

  // Un test de navigateur ne touche pas les téléphones.
  await t.call(t.user({ action: 'test', endpoint: 'https://push.example/phone' }));
  assertEquals(fcmSent.length, 1);

  // Test sans désigner d'appareil : navigateurs et téléphones.
  const all = await t.call(t.user({ action: 'test' }));
  assertEquals(all.body.total, 4);
});

Deno.test('Android : test demandé alors que le serveur n’a pas FCM_SERVICE_ACCOUNT : message clair', async () => {
  const t = setup({ fcm_tokens: phones() });
  const r = await t.call(t.user({ action: 'test', token: 'jeton-pixel' }));
  assertEquals(r.status, 503);
  assert(String(r.body.error).includes('Android'));
});

// --- Questions du Master : pas de doublon, puis rappels ---------------------------------------------------------------

const BLOCK = 'Il me faut une décision.\n\n```question\n{"texte": "On publie ?\\n- Oui (conseillé)\\n- Non"}\n```';

const askedByAntoine = (content: string, prefs: Row[] = []) =>
  setup(masterSeed({
    notification_prefs: prefs,
    chat_messages: [
      { id: 'u1', owner_id: OWNER, chat_id: 'cm', role: 'user', status: 'done', kind: 'text', content: 'Où en est-on ?' },
      { id: 'a1', owner_id: OWNER, chat_id: 'cm', role: 'assistant', status: 'done', content, actions: [] },
    ],
  }));

Deno.test('réponse avec une question : pas de notification « réponse » en plus', async () => {
  const t = askedByAntoine(BLOCK);
  assertEquals((await t.call(t.internal({ type: 'reply', id: 'a1' }))).body, { skipped: 'question' });
  assertEquals(t.sent.length, 0);

  // Bloc invalide (aucune question ne partira) : la notification de réponse reste.
  const broken = askedByAntoine('```question\n{"texte": ""}\n```');
  assertEquals((await broken.call(broken.internal({ type: 'reply', id: 'a1' }))).body.sent, 2);

  // « À toi de jouer » coupé : la question ne partira pas, on garde la réponse.
  const muted = askedByAntoine(BLOCK, [{ owner_id: OWNER, type: 'review', enabled: false }]);
  assertEquals((await muted.call(muted.internal({ type: 'reply', id: 'a1' }))).body.sent, 2);
  assertEquals(muted.sent[0].message.type, 'reply');
});

const openQuestion = (askedMin: number) => ({
  message_id: 'q1',
  chat_id: 'cm',
  owner_id: OWNER,
  project_id: 'p1',
  project_name: 'Site vitrine',
  project_color: 'ocre',
  question: 'On publie ?\n- Oui (conseillé)\n- Non',
  asked_at: at(askedMin),
});

/** NOW = 11 h à Paris. `tick(min, n)` : n vérifications en même temps, min minutes après NOW. */
function reminders(extra: Record<string, Row[]> = {}) {
  const t = setup({ open_questions: [openQuestion(0)], ...extra });
  const tick = async (min: number, n = 1) => {
    t.clock(min);
    await Promise.all(Array.from({ length: n }, () => t.call(t.internal({ type: 'tick', owner_id: OWNER }))));
  };
  return { ...t, tick };
}

Deno.test('rappels : 30 minutes puis 3 heures, sans doublon même si deux vérifications se chevauchent', async () => {
  const t = reminders();
  await t.tick(29);
  assertEquals(titles(t), []);
  await t.tick(30, 2);
  assertEquals(titles(t), ['Réponds au Master : Site vitrine']);
  assertEquals(t.sent[0].message.tag, 'question-p1');
  assertEquals(t.sent[0].message.body, 'On publie ?\nChoix : Oui · Non');
  await t.tick(31, 2);
  assertEquals(titles(t).length, 1);
  await t.tick(180, 3);
  assertEquals(titles(t).length, 2);
  await t.tick(600);
  await t.tick(1400);
  assertEquals(titles(t).length, 2, 'puis plus rien');
});

Deno.test('rappels : question répondue, plus de rappel et mémoire nettoyée', async () => {
  const t = reminders();
  await t.tick(30);
  assertEquals(t.tables.notification_state, [{ owner_id: OWNER, key: 'question:q1', state: '1' }]);
  t.tables.open_questions.length = 0;
  await t.tick(180);
  assertEquals(titles(t).length, 1);
  assertEquals(t.tables.notification_state, []);
});

Deno.test('rappels : rien la nuit, un seul après 8 h', async () => {
  // Question à 21 h 45 à Paris (NOW + 645 min).
  const t = reminders({ open_questions: [openQuestion(645)] });
  for (const min of [675, 825, 1000, 1259]) await t.tick(min);
  assertEquals(titles(t), []);
  await t.tick(1260); // 8 h le lendemain
  await t.tick(1261);
  assertEquals(titles(t).length, 1);
});

Deno.test('rappels : réglage « À toi de jouer » coupé, rien d’envoyé et pas de rattrapage', async () => {
  const t = reminders({ notification_prefs: [{ owner_id: OWNER, type: 'review', enabled: false }] });
  await t.tick(30);
  await t.tick(180);
  assertEquals(t.sent.length, 0);
  t.tables.notification_prefs[0].enabled = true;
  await t.tick(181);
  assertEquals(t.sent.length, 0);
});

Deno.test('rappels : question de plus de 24 h (mise en ligne) ou d’un autre utilisateur, jamais rappelée', async () => {
  const t = reminders({ open_questions: [openQuestion(-25 * 60), { ...openQuestion(-60), message_id: 'q2', owner_id: OTHER }] });
  await t.tick(0);
  assertEquals(t.sent.length, 0);
});
