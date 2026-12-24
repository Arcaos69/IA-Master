import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  applyLatest,
  CACHED_MESSAGES,
  chatSnapshot,
  chatSnapshotKey,
  readChatSnapshot,
  chatTitleFrom,
  contentMove,
  defaultChoice,
  finishRate,
  finishStep,
  followBottom,
  followScroll,
  isEngineOnline,
  listTargets,
  mergeMessage,
  mergeMessages,
  profileDetail,
  revealStep,
  shortModelLabel,
  shortProfileLabel,
  steerClaudeChoice,
} from './chat.ts';
import type { Chat, ChatMessage, Engine, QuotaReading } from './database.ts';
import { MODEL_CATALOG } from './models.ts';

const now = Date.parse('2026-12-08T10:00:00Z');
const ago = (s: number) => new Date(now - s * 1000).toISOString();

const claude = (id: string, ready = true) => ({
  id,
  tool: 'claude' as const,
  label: id,
  ready,
  models: [
    { id: 'opus', label: 'Opus' },
    { id: 'sonnet', label: 'Sonnet' },
  ],
});
const gemini = { id: 'antigravity', tool: 'antigravity' as const, label: 'Gemini', ready: true, models: [{ id: '', label: 'Par défaut' }] };

const engine = (id: string, seenSecondsAgo: number, profiles: Engine['profiles']): Engine => ({
  id,
  owner_id: 'u',
  name: id,
  kind: 'pc',
  platform: 'windows',
  version: '1',
  profiles,
  last_seen_at: ago(seenSecondsAgo),
  created_at: ago(1000),
});

test('moteur en ligne pendant 90 s après sa dernière présence', () => {
  assert.equal(isEngineOnline({ last_seen_at: ago(30) }, now), true);
  assert.equal(isEngineOnline({ last_seen_at: ago(120) }, now), false);
  assert.equal(isEngineOnline({ last_seen_at: 'n’importe quoi' }, now), false);
});

test('IA disponibles : profils prêts, moteurs en ligne d’abord, chaque compte une seule fois', () => {
  const targets = listTargets(
    [
      engine('vieux-pc', 600, [claude('claude-1'), claude('claude-3')]),
      engine('pc', 10, [claude('claude-1'), claude('claude-2', false), gemini]),
      engine('pc-bis', 20, [claude('claude-1'), gemini]),
    ],
    now,
  );
  assert.deepEqual(
    targets.map((t) => `${t.engineName}/${t.profile.id}/${t.online}`),
    ['pc/claude-1/true', 'pc/antigravity/true', 'vieux-pc/claude-3/false'],
  );
});

test('IA disponibles : un serveur en ligne passe avant un PC plus récent, hors ligne il passe après', () => {
  const server = { ...engine('serveur', 60, [claude('claude-1'), gemini]), kind: 'server' as const };
  const pc = engine('pc', 5, [claude('claude-1')]);
  assert.deepEqual(
    listTargets([pc, server], now).map((t) => `${t.engineName}/${t.profile.id}`),
    ['serveur/claude-1', 'serveur/antigravity'],
  );
  const offline = { ...server, last_seen_at: ago(900) };
  assert.deepEqual(
    listTargets([pc, offline], now).map((t) => `${t.engineName}/${t.profile.id}/${t.online}`),
    ['pc/claude-1/true', 'serveur/antigravity/false'],
  );
});

test('noms courts des comptes et des modèles', () => {
  assert.equal(shortProfileLabel('Claude (compte 1) · antoine@example.com'), 'Claude 1');
  assert.equal(shortProfileLabel('Claude (compte 2)'), 'Claude 2');
  assert.equal(shortProfileLabel('Gemini (Google AI Plus, via Antigravity)'), 'Gemini');
  assert.equal(shortProfileLabel('Autre outil'), 'Autre outil');
  assert.equal(profileDetail('Claude (compte 1) · antoine@example.com'), 'antoine@example.com');
  assert.equal(profileDetail('Gemini'), null);
  assert.equal(shortModelLabel('Claude Opus'), 'Opus');
  assert.equal(shortModelLabel('Modèle par défaut'), 'Par défaut');
  assert.equal(shortModelLabel('gemini-4-hydrogen-high (Gemini 4 Hydrogen (High))'), 'Gemini 4 Hydrogen (High)');
  assert.equal(shortModelLabel('gemini-4-hydrogen-high (Gemini 4 Hydrogen (High)'), 'Gemini 4 Hydrogen (High)');
  assert.equal(shortModelLabel('gemini-4-hydrogen (default)'), 'gemini-4-hydrogen');
  assert.equal(shortModelLabel('Gemini 4 Hydrogen (High)'), 'Gemini 4 Hydrogen (High)');
});

test('choix par défaut : dernier utilisé, sinon conseillé, sinon premier en ligne', () => {
  const targets = listTargets([engine('pc', 10, [claude('claude-1'), claude('claude-2'), gemini])], now);
  const prev = defaultChoice(targets, { engineId: 'pc', profileId: 'claude-2', model: 'opus' });
  assert.equal(prev?.target.profile.id, 'claude-2');
  assert.equal(prev?.model, 'opus');

  const geminiRoute = MODEL_CATALOG.find((m) => m.id === 'gemini-4-hydrogen')!.routes.find((r) => r.channel === 'local_engine');
  const reco = defaultChoice(targets, undefined, geminiRoute);
  assert.equal(reco?.target.profile.id, 'antigravity');
  assert.equal(reco?.model, '');

  const sonnetRoute = MODEL_CATALOG.find((m) => m.id === 'claude-sonnet-5-6')!.routes.find((r) => r.channel === 'local_engine');
  assert.equal(defaultChoice(targets, undefined, sonnetRoute)?.model, 'sonnet');

  const first = defaultChoice(targets, { profileId: 'disparu' });
  assert.equal(first?.target.profile.id, 'claude-1');
  assert.equal(first?.model, 'opus');
  assert.equal(defaultChoice([]), null);
});

test('compte Claude conseillé : neuve → le meilleur ; existante → gardée sauf nettement moins bonne', () => {
  const targets = listTargets([engine('pc', 10, [claude('claude-1'), claude('claude-2'), gemini])], now);
  const q = (profile_id: string, window: string, used_pct: number, resetInH: number): QuotaReading => ({
    id: 'q',
    owner_id: 'u',
    engine_id: 'pc',
    profile_id,
    tool: 'claude',
    window,
    label: window,
    status: null,
    used_pct,
    resets_at: new Date(now + resetInH * 3_600_000).toISOString(),
    source: 'officiel',
    measured_at: new Date(now).toISOString(),
  });
  // Claude 2 : semaine à 50 %, remise à zéro dans 10 h. Claude 1 : 20 %, dans 6 jours.
  const r = [q('claude-1', 'seven_day', 20, 144), q('claude-2', 'seven_day', 50, 10)];
  const c1 = defaultChoice(targets, undefined)!;
  assert.equal(c1.target.profile.id, 'claude-1');
  const fresh = steerClaudeChoice(targets, { ...c1, model: 'sonnet' }, r, true, now);
  assert.deepEqual([fresh.target.profile.id, fresh.model], ['claude-2', 'sonnet']);
  // Discussion existante sur Claude 1 : Claude 2 a bien plus à perdre → on passe sur Claude 2.
  assert.equal(steerClaudeChoice(targets, c1, r, false, now).target.profile.id, 'claude-2');
  // Petite différence : on garde le compte de la discussion.
  const close = [q('claude-1', 'seven_day', 40, 100), q('claude-2', 'seven_day', 45, 90)];
  assert.equal(steerClaudeChoice(targets, c1, close, false, now).target.profile.id, 'claude-1');
  // Sans mesure, ou un choix Gemini : rien ne change.
  assert.equal(steerClaudeChoice(targets, c1, [], true, now).target.profile.id, 'claude-1');
  const g = { target: targets.find((t) => t.profile.id === 'antigravity')!, model: '' };
  assert.equal(steerClaudeChoice(targets, g, r, true, now).target.profile.id, 'antigravity');
});

test('mode focus : discussion neuve ou existante, le compte du focus l’emporte (même sans mesure)', () => {
  const targets = listTargets([engine('pc', 10, [claude('claude-1'), claude('claude-2'), gemini])], now);
  const c1 = defaultChoice(targets, undefined)!;
  const focus2 = { profileId: 'claude-2', until: null };
  assert.equal(steerClaudeChoice(targets, c1, [], true, now, focus2).target.profile.id, 'claude-2');
  assert.equal(steerClaudeChoice(targets, c1, [], false, now, focus2).target.profile.id, 'claude-2');
  // Sans focus ou focus expiré : rien ne change.
  assert.equal(steerClaudeChoice(targets, c1, [], true, now, null).target.profile.id, 'claude-1');
  assert.equal(steerClaudeChoice(targets, c1, [], true, now, { profileId: 'claude-2', until: now - 1 }).target.profile.id, 'claude-1');
  // Un choix Gemini n'est pas touché.
  const g = { target: targets.find((t) => t.profile.id === 'antigravity')!, model: '' };
  assert.equal(steerClaudeChoice(targets, g, [], true, now, focus2).target.profile.id, 'antigravity');
});

test('titre tiré du premier message', () => {
  assert.equal(chatTitleFrom('  Salut   toi \n ça va ? '), 'Salut toi ça va ?');
  assert.equal(chatTitleFrom(''), 'Nouvelle discussion');
  assert.equal(chatTitleFrom('a'.repeat(100)).length, 60);
});

test('mergeMessage : une version plus ancienne ne fait pas reculer le texte', () => {
  const base = { id: 'a', created_at: '2026-12-09T10:00:00Z' };
  let list = mergeMessage([], { ...base, status: 'running', content: 'Bonjour', updated_at: '2026-12-09T10:00:02.000Z' });
  list = mergeMessage(list, { ...base, status: 'running', content: 'Bon', updated_at: '2026-12-09T10:00:01.000Z' });
  assert.equal(list[0].content, 'Bonjour');
  list = mergeMessage(list, { ...base, status: 'done', content: 'Bonjour !', updated_at: '2026-12-09T10:00:03.000Z' });
  assert.equal(list[0].status, 'done');
  // Réponse finie : une version « en cours » arrivée en retard est ignorée, même sans date lisible.
  list = mergeMessage(list, { ...base, status: 'running', content: 'Bonjour', updated_at: '' });
  assert.equal(list[0].content, 'Bonjour !');
  list = mergeMessage(list, { id: 'b', created_at: '2026-12-09T09:00:00Z', status: 'done', content: 'avant', updated_at: '' });
  assert.deepEqual(list.map((m) => m.id), ['b', 'a']);
});

test('mergeMessage : la question toujours avant sa réponse', () => {
  const t = '2026-12-10T08:16:41.123456+00:00';
  // Ancienne conversation : même date à la microseconde, la réponse arrive en premier (temps réel).
  let list = mergeMessage([], { id: 'r', role: 'assistant', created_at: t, status: 'pending' });
  list = mergeMessage(list, { id: 'q', role: 'user', created_at: t, status: 'done' });
  assert.deepEqual(list.map((m) => m.id), ['q', 'r']);
  // Les microsecondes comptent (Date.parse s'arrête à la milliseconde), quel que soit le format de la date.
  list = mergeMessage([], { id: 'r', role: 'assistant', created_at: '2026-12-10T08:16:41.123457+00:00', status: 'pending' });
  list = mergeMessage(list, { id: 'q', role: 'user', created_at: '2026-12-10 08:16:41.123456Z', status: 'done' });
  assert.deepEqual(list.map((m) => m.id), ['q', 'r']);
});

test('mergeMessages : relecture fusionnée, messages supprimés retirés', () => {
  const a = { id: 'a', created_at: '1', status: 'running', content: 'long texte', updated_at: '2026-12-09T10:00:02Z' };
  const b = { id: 'b', created_at: '2', status: 'done', content: 'x', updated_at: '2026-12-09T10:00:00Z' };
  const next = mergeMessages([a, b], [{ ...a, content: 'long', updated_at: '2026-12-09T10:00:01Z' }]);
  assert.deepEqual(next, [a]);
});

test('mergeMessages : relecture partielle, les plus anciens messages déjà affichés sont gardés', () => {
  const m = (id: string, at: string) => ({ id, created_at: `2026-12-09T10:00:0${at}Z`, status: 'done', content: id, updated_at: `2026-12-09T10:00:0${at}Z` });
  const list = [m('a', '1'), m('b', '2'), m('c', '3')];
  // Relecture des deux derniers : « a » (plus ancien) reste, « b » est présent, rien n'est perdu.
  assert.deepEqual(mergeMessages(list, [m('b', '2'), m('c', '3')], true).map((x) => x.id), ['a', 'b', 'c']);
  // Un message récent absent de la relecture est bien supprimé, même en relecture partielle.
  assert.deepEqual(mergeMessages(list, [m('b', '2')], true).map((x) => x.id), ['a', 'b']);
  // Relecture complète : « a » absent = supprimé.
  assert.deepEqual(mergeMessages(list, [m('b', '2'), m('c', '3')]).map((x) => x.id), ['b', 'c']);
});

test('mergeMessage : une version identique garde le même objet (pas de nouveau rendu)', () => {
  const a = { id: 'a', created_at: '2026-12-09T10:00:00Z', status: 'done', content: 'x', updated_at: '2026-12-09T10:00:01Z' };
  const list = mergeMessages([a], [{ ...a }]);
  assert.equal(list[0], a);
  const changed = mergeMessages(list, [{ ...a, content: 'xy', updated_at: '2026-12-09T10:00:02Z' }]);
  assert.notEqual(changed[0], a);
});

test('revealStep : lettre par lettre, rattrape le retard, jamais au-delà', () => {
  assert.equal(revealStep(0, 10, 16), 1);
  assert.equal(revealStep(0, 3000, 16), 160);
  assert.equal(revealStep(9, 10, 1000), 10);
  assert.equal(revealStep(12, 10, 16), 10);
  assert.equal(revealStep(0, 600, 300), 600);
});

test('fin de réponse : vitesse constante, terminée en une demi-seconde environ', () => {
  const rate = finishRate(2000);
  assert.equal(rate, 4);
  assert.equal(finishRate(20), 0.4);
  let shown = 0;
  const steps: number[] = [];
  while (shown < 2000) {
    const next = finishStep(shown, 2000, 16, rate);
    steps.push(next - shown);
    shown = next;
  }
  assert.ok(steps.slice(0, -1).every((s) => s === 64), 'pas toujours égal, jamais tout d’un coup');
  assert.equal(steps.length, 32);
  assert.equal(finishStep(9, 10, 1000, rate), 10);
  assert.equal(finishStep(12, 10, 16, rate), 10);
  assert.equal(finishStep(3, 10, 0, rate), 4);
});

test('followBottom : remonter arrête le suivi, redescendre près du bas le reprend', () => {
  assert.equal(followBottom(true, 500, 470, 30), false); // remonte un peu : on ne le ramène pas
  assert.equal(followBottom(false, 470, 470, 200), false); // du texte arrive, sans défiler
  assert.equal(followBottom(false, 300, 350, 400), false); // redescend, encore loin
  assert.equal(followBottom(false, 470, 480, 90), true); // redescend près du bas
  assert.equal(followBottom(true, 100, 300, 800), true); // glissement vers le bas en cours
  assert.equal(followBottom(true, 500, 460, 0), true); // contenu raccourci ou clavier : toujours en bas
  assert.equal(followBottom(false, 500, 520, -8), true); // rebond sur téléphone
});

test('followScroll : ouverture et liste masquée ne changent pas le suivi', () => {
  assert.equal(followScroll(true, true, 500, 100, 900, 600), true); // la liste recule toute seule à l'ouverture
  assert.equal(followScroll(false, false, 400, 0, 0, 0), false); // masquée : la position de lecture est gardée
  assert.equal(followScroll(true, false, 500, 470, 30, 600), false); // ouverture finie : remonter arrête le suivi
});

test('contentMove : collé en bas sans animation pendant l’ouverture', () => {
  assert.equal(contentMove(true, true, 800, 900, false), 'jump'); // même un petit ajout
  assert.equal(contentMove(true, true, 900, 850, false), 'jump'); // ou un contenu qui raccourcit
  assert.equal(contentMove(true, true, 900, 900, false), 'none');
  assert.equal(contentMove(false, true, 800, 900, false), 'glide'); // réponse qui s'écrit
  assert.equal(contentMove(false, true, 800, 900, true), 'jump'); // animations réduites
  assert.equal(contentMove(false, true, 800, 1200, false), 'jump'); // gros ajout
  assert.equal(contentMove(false, true, 900, 850, false), 'none');
  assert.equal(contentMove(false, false, 800, 900, false), 'offer'); // Antoine lit plus haut
  assert.equal(contentMove(false, false, 0, 900, false), 'none');
  assert.equal(contentMove(true, true, 900, 0, false), 'none'); // liste masquée
});

type Msg = { id: string; chat_id: string; created_at: string; updated_at: string; status: string; role: string; content: string };
const msg = (n: number, over: Partial<Msg> = {}): Msg => ({
  id: `m${n}`,
  chat_id: 'c1',
  created_at: ago(1000 - n),
  updated_at: ago(1000 - n),
  status: 'done',
  role: 'user',
  content: `texte ${n}`,
  ...over,
});
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => msg(from + i));
const idsOf = (list: { id: string }[]) => list.map((m) => m.id);

test('réouverture : le cache puis la relecture, sans doublon ni nouvel objet inutile', () => {
  const cached = range(11, 50);
  const next = applyLatest(cached, { messages: range(1, 52), older: 0 });
  assert.deepEqual(idsOf(next.messages), idsOf(range(1, 52)));
  assert.equal(next.older, 0);
  assert.equal(applyLatest(cached, { messages: range(11, 50), older: 10 }).messages, cached);
});

test('réouverture : un message supprimé disparaît, un message modifié est remplacé', () => {
  const page = { messages: [msg(1), msg(2), msg(3, { content: 'corrigé', updated_at: ago(1) })], older: 0 };
  const next = applyLatest(range(1, 6), page);
  assert.deepEqual(idsOf(next.messages), ['m1', 'm2', 'm3']);
  assert.equal(next.messages[2].content, 'corrigé');
  assert.deepEqual(applyLatest(range(1, 3), { messages: [], older: 0 }).messages, []);
});

test('relecture des derniers messages : les anciens gardés seulement sans trou', () => {
  const joined = applyLatest(range(10, 20), { messages: range(15, 25), older: 14 });
  assert.deepEqual(idsOf(joined.messages), idsOf(range(10, 25)));
  assert.equal(joined.older, 9);
  const apart = applyLatest(range(10, 20), { messages: range(200, 205), older: 199 });
  assert.deepEqual(idsOf(apart.messages), idsOf(range(200, 205)));
  assert.equal(apart.older, 199);
});

test('réponse en cours restée figée dans le cache : la version terminée la remplace', () => {
  const frozen = [msg(1), msg(2, { role: 'assistant', status: 'running', content: 'Bon' })];
  const done = msg(2, { role: 'assistant', content: 'Bonjour !', updated_at: ago(1) });
  const next = applyLatest(frozen, { messages: [msg(1), done], older: 0 });
  assert.equal(next.messages[1].status, 'done');
  assert.equal(next.messages[1].content, 'Bonjour !');
});

test('cache d’une discussion : borné, propre à la discussion, vérifié à la lecture', () => {
  const chat = { id: 'c1' } as Chat;
  const messages = range(1, 100) as unknown as ChatMessage[];
  const snapshot = chatSnapshot(chat, messages, 5)!;
  assert.equal(snapshot.messages.length, CACHED_MESSAGES);
  assert.equal(snapshot.older, 5 + 100 - CACHED_MESSAGES);
  assert.equal(chatSnapshot(chat, [], 0), null);
  const stored: unknown = JSON.parse(JSON.stringify(snapshot));
  assert.deepEqual(readChatSnapshot(stored, 'c1'), snapshot);
  // Changement de discussion : ce qui vient d'une autre n'est jamais affiché.
  assert.equal(readChatSnapshot(stored, 'c2'), null);
  assert.equal(readChatSnapshot({ ...snapshot, messages: [null] }, 'c1'), null);
  assert.equal(readChatSnapshot(null, 'c1'), null);
  assert.notEqual(chatSnapshotKey('c1'), chatSnapshotKey('c2'));
});
