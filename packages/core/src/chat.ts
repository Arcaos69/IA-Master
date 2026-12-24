// Règles partagées des discussions : moteur en ligne, IA disponibles, choix par défaut.
import type { Chat, ChatMessage, Engine, EngineProfile, QuotaReading } from './database.ts';
import type { AccessRoute } from './models.ts';
import { adviseClaudeAccount, type ClaudeFocus, type ClaudeUrgence, effectiveSwitchSettings } from './quotas.ts';

/** Le moteur signale sa présence toutes les 30 s : au-delà de 90 s sans nouvelles, il est hors ligne. */
export const ENGINE_ONLINE_MS = 90_000;

export function isEngineOnline(engine: Pick<Engine, 'last_seen_at'>, now = Date.now()): boolean {
  const seen = Date.parse(engine.last_seen_at);
  return Number.isFinite(seen) && now - seen < ENGINE_ONLINE_MS;
}

/**
 * Adresse d'une discussion dans l'app : le Master s'ouvre sur la page de son projet, une session de travail ou un
 * ancien pilotage sur la page de leur chantier.
 */
export function chatPath(chat: Pick<Chat, 'id' | 'kind' | 'task_id'> & { project_id?: string | null }): `/${string}` {
  if (chat.kind === 'master' && chat.project_id) return `/projets/${chat.project_id}`;
  if ((chat.kind === 'pilot' || chat.kind === 'worker') && chat.task_id) return `/projets/tache/${chat.task_id}`;
  return `/atelier/discussions/${chat.id}`;
}

/** Une IA joignable : un profil prêt sur un moteur (ex. « Claude, compte 2 » sur « PC-Antoine »). */
export type ChatTarget = {
  engineId: string;
  engineName: string;
  online: boolean;
  profile: EngineProfile;
};

/**
 * Profils prêts, moteurs en ligne d'abord (le serveur avant les PC, puis le plus récent en premier).
 * Un même compte présent sur plusieurs moteurs (ancien serveur, PC) n'apparaît qu'une fois : sur le meilleur moteur.
 */
export function listTargets(engines: Engine[], now = Date.now()): ChatTarget[] {
  const sorted = [...engines].sort((a, b) => Date.parse(b.last_seen_at) - Date.parse(a.last_seen_at));
  const targets: (ChatTarget & { server: boolean })[] = [];
  for (const engine of sorted) {
    const online = isEngineOnline(engine, now);
    for (const profile of engine.profiles ?? []) {
      if (!profile.ready) continue;
      targets.push({ engineId: engine.id, engineName: engine.name, online, profile, server: engine.kind === 'server' });
    }
  }
  const seen = new Set<string>();
  // En ligne d'abord, puis le serveur (toujours allumé : il fait aussi tourner les chantiers du Master), puis le plus récent.
  return targets
    .sort((a, b) => Number(b.online) - Number(a.online) || Number(b.server) - Number(a.server))
    .filter((t) => (seen.has(t.profile.id) ? false : (seen.add(t.profile.id), true)))
    .map(({ server: _server, ...target }) => target);
}

/** Nom court d'un compte, sans adresse e-mail : « Claude 1 », « Gemini ». */
export function shortProfileLabel(label: string): string {
  const base = label.split(' · ')[0].trim();
  const claude = /^Claude \(compte (\d+)\)$/.exec(base);
  if (claude) return `Claude ${claude[1]}`;
  if (/^Gemini\b/.test(base)) return 'Gemini';
  return base;
}

/** Détail du compte (adresse e-mail) s'il y en a un. */
export function profileDetail(label: string): string | null {
  const i = label.indexOf(' · ');
  return i >= 0 ? label.slice(i + 3).trim() : null;
}

/** Nom court d'un modèle : « Opus » plutôt que « Claude Opus ». */
export function shortModelLabel(label: string): string {
  let l = label.trim();
  // Ancien libellé du moteur « gemini-4-hydrogen-high (Gemini 4 Hydrogen (High)) » : on garde le nom lisible.
  const dup = /^([a-z0-9][a-z0-9._]*(?:-[a-z0-9._]+)+)\s+\((.+?)\)?$/i.exec(l);
  if (dup) {
    let name = dup[2].trim();
    if ((name.match(/\(/g) ?? []).length > (name.match(/\)/g) ?? []).length) name += ')';
    l = /^(default|défaut|par défaut)$/i.test(name) ? dup[1] : name;
  }
  return l.replace(/^Claude\s+/, '').replace(/^Modèle par défaut$/, 'Par défaut');
}

export type TargetChoice = { target: ChatTarget; model: string };

/**
 * Choix proposé à l'ouverture d'une discussion : le dernier utilisé s'il est encore là,
 * sinon la route conseillée (outil + modèle), sinon la première IA en ligne.
 */
export function defaultChoice(
  targets: ChatTarget[],
  previous?: { engineId?: string | null; profileId?: string | null; model?: string | null },
  recommended?: AccessRoute,
): TargetChoice | null {
  if (targets.length === 0) return null;
  const modelFor = (t: ChatTarget, wanted?: string | null) =>
    wanted !== undefined && wanted !== null && t.profile.models.some((m) => m.id === wanted)
      ? wanted
      : (t.profile.models[0]?.id ?? '');

  if (previous?.profileId) {
    const t =
      targets.find((x) => x.engineId === previous.engineId && x.profile.id === previous.profileId) ??
      targets.find((x) => x.profile.id === previous.profileId && x.online);
    if (t) return { target: t, model: modelFor(t, previous.model) };
  }
  if (recommended?.channel === 'local_engine' && recommended.engineTool) {
    const t = targets.find((x) => x.online && x.profile.tool === recommended.engineTool);
    if (t) return { target: t, model: modelFor(t, recommended.engineModel ?? '') };
  }
  const t = targets.find((x) => x.online) ?? targets[0];
  return { target: t, model: modelFor(t) };
}

/**
 * Compte Claude conseillé pour une discussion, d'après le % utilisé et la remise à zéro de chaque compte :
 * pour une discussion neuve (`fresh`), le meilleur compte ; pour une discussion qui a déjà son compte, on le garde sauf
 * s'il est nettement moins bon (sa session reste sur son compte). Le modèle choisi est gardé s'il existe sur l'autre.
 * Ne touche pas un choix qui n'est pas Claude, ni sans mesure.
 */
export function steerClaudeChoice(
  targets: ChatTarget[],
  choice: TargetChoice,
  readings: QuotaReading[] | null | undefined,
  fresh: boolean,
  now: number = Date.now(),
  focus?: ClaudeFocus | null,
  urgence?: ClaudeUrgence | null,
): TargetChoice {
  if (choice.target.profile.tool !== 'claude') return choice;
  // Mode focus : le compte du focus, même sans mesure.
  if (!focus && (!readings || readings.length === 0)) return choice;
  const claude = targets.filter((t) => t.profile.tool === 'claude' && t.online);
  const ids = [...new Set(claude.map((t) => t.profile.id))];
  if (ids.length < 2) return choice;
  const advice = adviseClaudeAccount(readings ?? [], ids, fresh ? null : choice.target.profile.id, (id) => id, now, effectiveSwitchSettings(urgence, now), focus);
  if (!advice || advice.best === choice.target.profile.id || (!fresh && !advice.reason)) return choice;
  const target =
    claude.find((t) => t.profile.id === advice.best && t.engineId === choice.target.engineId) ?? claude.find((t) => t.profile.id === advice.best);
  if (!target) return choice;
  const model = target.profile.models.some((m) => m.id === choice.model) ? choice.model : (target.profile.models[0]?.id ?? '');
  return { target, model };
}

/** Titre d'une discussion tiré du premier message. */
export function chatTitleFrom(text: string, max = 60): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (!line) return 'Nouvelle discussion';
  return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`;
}

const FINISHED_STATUSES: readonly string[] = ['done', 'error', 'cancelled'];

type Mergeable = { id: string; created_at: string; updated_at?: string | null; status?: string | null; role?: string | null };

/** Microsecondes d'une date Postgres (« …T08:16:41.123456+00:00 »), que Date.parse arrondit à la milliseconde. */
function micros(iso: string): number {
  const m = /\.(\d+)/.exec(iso);
  return m ? Number(m[1].padEnd(6, '0').slice(3, 6)) : 0;
}

/**
 * Ordre d'affichage d'une conversation : date de création, puis, à date égale, le message d'Antoine avant la réponse
 * (avant décembre 2026, la question et sa réponse en attente naissaient dans la même transaction, donc à la même date).
 */
export function compareMessages(a: Mergeable, b: Mergeable): number {
  const ta = Date.parse(a.created_at);
  const tb = Date.parse(b.created_at);
  const byTime =
    Number.isFinite(ta) && Number.isFinite(tb) ? ta - tb || micros(a.created_at) - micros(b.created_at) : a.created_at.localeCompare(b.created_at);
  if (byTime) return byTime;
  return Number(a.role === 'assistant') - Number(b.role === 'assistant');
}

/**
 * Ajoute ou met à jour un message dans la liste affichée, sans jamais revenir en arrière : le temps réel et la relecture
 * de secours peuvent arriver dans le désordre, et une version plus ancienne (texte plus court, réponse encore « en cours »
 * alors qu'elle est finie) faisait reculer puis ré-avancer le texte à l'écran.
 */
export function mergeMessage<T extends Mergeable>(list: readonly T[], message: T): T[] {
  const i = list.findIndex((m) => m.id === message.id);
  if (i >= 0 && (isOlder(message, list[i]) || sameVersion(message, list[i]))) return list as T[];
  const next = i >= 0 ? list.map((m, j) => (j === i ? { ...m, ...message } : m)) : [...list, message];
  return next.sort(compareMessages);
}

/**
 * Fusionne une relecture de la conversation avec ce qui est déjà affiché. Relecture complète : un message absent a été
 * supprimé. `partial` : la relecture ne couvre que les derniers messages, les plus anciens déjà affichés sont gardés.
 */
export function mergeMessages<T extends Mergeable>(list: readonly T[], fresh: readonly T[], partial = false): T[] {
  const ids = new Set(fresh.map((m) => m.id));
  const oldest = [...fresh].sort(compareMessages)[0];
  let next = list.filter((m) => ids.has(m.id) || (partial && oldest !== undefined && compareMessages(m, oldest) < 0));
  for (const m of fresh) next = mergeMessage(next, m);
  // Rien n'a changé : la même liste est rendue, l'écran n'est pas redessiné.
  return next.length === list.length && next.every((m, i) => m === list[i]) ? (list as T[]) : next;
}

/**
 * Applique la relecture des derniers messages à la liste affichée (ou reprise du cache). Les plus anciens déjà affichés
 * ne sont gardés que si la relecture les rejoint : sans message commun (beaucoup de nouveautés depuis le cache), ils
 * laisseraient un trou, et `older === 0` veut dire que la relecture est toute la conversation.
 */
export function applyLatest<T extends Mergeable>(
  list: readonly T[],
  page: { messages: readonly T[]; older: number },
): { messages: T[]; older: number } {
  const ids = new Set(page.messages.map((m) => m.id));
  const joins = page.older > 0 && list.some((m) => ids.has(m.id));
  const messages = mergeMessages(list, page.messages, joins);
  const oldest = page.messages[0];
  const kept = joins && oldest ? messages.filter((m) => compareMessages(m, oldest) < 0).length : 0;
  return { messages, older: Math.max(0, page.older - kept) };
}

/** Nombre de messages gardés en cache par discussion, pour la réafficher tout de suite. */
export const CACHED_MESSAGES = 40;

export function chatSnapshotKey(chatId: string): string {
  return `discussion:${chatId}`;
}

export type ChatSnapshot = { chat: Chat; messages: ChatMessage[]; older: number };

/** Ce qu'on garde d'une discussion (null : rien à réafficher). `older` compte aussi les messages écartés ici. */
export function chatSnapshot(chat: Chat, messages: readonly ChatMessage[], older: number): ChatSnapshot | null {
  if (messages.length === 0) return null;
  const kept = messages.slice(-CACHED_MESSAGES);
  return { chat, messages: kept, older: Math.max(0, older) + messages.length - kept.length };
}

/** Nombre de messages gardés sur l'appareil par discussion : ce que l'écran montre à l'ouverture. */
export const STORED_MESSAGES = 20;
/** En caractères, par discussion : au-delà, les messages les plus anciens ne sont pas gardés. */
export const STORED_CHAT_CHARS = 100_000;

/**
 * Ce qu'on écrit sur l'appareil d'une discussion (null : rien). Seuls les champs nommés ici sont gardés : ni contexte,
 * ni session d'une IA, ni consommation. Une réponse pas terminée est écartée (elle paraîtrait figée). La date de mise à
 * jour des messages est vidée : la relecture du serveur les remplace toujours.
 */
export function storedChatSnapshot(value: unknown): ChatSnapshot | null {
  const v = value as ChatSnapshot | null | undefined;
  if (!v?.chat || !Array.isArray(v.messages)) return null;
  const c = v.chat;
  const chat: Chat = {
    id: c.id,
    owner_id: '',
    project_id: c.project_id,
    task_id: c.task_id,
    title: c.title,
    engine_id: c.engine_id,
    profile_id: c.profile_id,
    model: c.model,
    kind: c.kind,
    effort: c.effort,
    system_context: '',
    sessions: {},
    created_at: c.created_at,
    updated_at: c.updated_at,
  };
  // En attente, en cours ou arrêt demandé : la réponse aura changé à la réouverture.
  const finished = v.messages.filter((m) => FINISHED_STATUSES.includes(m.status));
  const messages = finished.slice(-STORED_MESSAGES).map(
    (m): ChatMessage => ({
      id: m.id,
      owner_id: '',
      chat_id: m.chat_id,
      role: m.role,
      kind: m.kind,
      content: m.content,
      status: m.status,
      engine_id: m.engine_id,
      profile_id: m.profile_id,
      model: m.model,
      error: m.error,
      notice: m.notice,
      usage: null,
      attachments: (m.attachments ?? []).map(({ path, name, type, size }) => ({ path, name, type, size })),
      chantier_id: m.chantier_id,
      actions: (m.actions ?? []).map(({ kind, status, message, chantier_id }) => ({ kind, status, message, chantier_id })),
      edited_at: m.edited_at,
      created_at: m.created_at,
      updated_at: '',
    }),
  );
  let older = v.older + finished.length - messages.length;
  let size = JSON.stringify(messages).length;
  while (messages.length > 0 && size > STORED_CHAT_CHARS) {
    size -= JSON.stringify(messages.shift()).length + 1;
    older += 1;
  }
  return messages.length > 0 ? { chat, messages, older } : null;
}

/** Relit une valeur du cache : elle n'est utilisée que si elle a la bonne forme et vient bien de cette discussion. */
export function readChatSnapshot(value: unknown, chatId: string): ChatSnapshot | null {
  const v = value as Partial<ChatSnapshot> | null | undefined;
  if (!v || v.chat?.id !== chatId || !Array.isArray(v.messages) || v.messages.length === 0 || typeof v.older !== 'number') return null;
  const valid = v.messages.every(
    (m) => !!m && typeof m.id === 'string' && typeof m.created_at === 'string' && typeof m.status === 'string' && m.chat_id === chatId,
  );
  return valid ? (v as ChatSnapshot) : null;
}

/** Même version que celle affichée (même date de mise à jour, même état, même longueur) : on garde l'objet, l'écran ne bouge pas. */
function sameVersion(incoming: Mergeable, current: Mergeable): boolean {
  if (!incoming.updated_at || incoming.updated_at !== current.updated_at || incoming.status !== current.status) return false;
  const a = incoming as { content?: string | null; actions?: unknown[] | null };
  const b = current as { content?: string | null; actions?: unknown[] | null };
  return (a.content?.length ?? 0) === (b.content?.length ?? 0) && (a.actions?.length ?? 0) === (b.actions?.length ?? 0);
}

function isOlder(incoming: Mergeable, current: Mergeable): boolean {
  if (current.status && FINISHED_STATUSES.includes(current.status) && incoming.status && !FINISHED_STATUSES.includes(incoming.status)) {
    return true;
  }
  const a = incoming.updated_at ? Date.parse(incoming.updated_at) : NaN;
  const b = current.updated_at ? Date.parse(current.updated_at) : NaN;
  return Number.isFinite(a) && Number.isFinite(b) && a < b;
}

/**
 * Nombre de caractères à afficher à l'image suivante pendant qu'une réponse s'écrit : le texte arrive par paquets
 * (toutes les 250 ms environ) et s'affiche lettre par lettre, en rattrapant le retard en 300 ms environ.
 */
export function revealStep(shown: number, total: number, elapsedMs: number): number {
  if (shown >= total) return total;
  const backlog = total - shown;
  const step = Math.max(1, Math.ceil((backlog * Math.max(0, elapsedMs)) / 300));
  return Math.min(total, shown + step);
}

/**
 * Vitesse (caractères par milliseconde) pour finir d'écrire une réponse terminée : le reste passe en une demi-seconde
 * au plus, et jamais plus lentement que 400 caractères par seconde. Elle se calcule une fois, puis reste constante.
 */
export function finishRate(backlog: number): number {
  return Math.max(0.4, backlog / 500);
}

/**
 * Faut-il continuer à suivre le bas de la discussion après ce défilement ? Remonter, même un peu, arrête le suivi ;
 * il reprend quand on redescend près du bas. `distance` : ce qui reste à faire défiler pour atteindre le bas.
 */
export function followBottom(following: boolean, previousY: number, y: number, distance: number): boolean {
  if (distance <= 2) return true;
  if (y < previousY - 1) return false;
  if (y > previousY && distance < 120) return true;
  return following;
}

/**
 * `followBottom` pour un événement de défilement réel. Deux cas n'apprennent rien sur ce qu'Antoine veut et ne
 * changent donc pas le suivi : l'ouverture pas encore stabilisée (`pinned` : le contenu arrive en plusieurs fois, la
 * liste peut reculer toute seule) et une liste masquée (`viewport` nul : sa position retombe à zéro).
 */
export function followScroll(
  following: boolean,
  pinned: boolean,
  previousY: number,
  y: number,
  distance: number,
  viewport: number,
): boolean {
  if (pinned || viewport <= 0) return following;
  return followBottom(following, previousY, y, distance);
}

/**
 * Que faire quand la hauteur de la discussion change ?
 * `jump` : aller en bas sans animation ; `glide` : y glisser (une ligne de plus) ; `offer` : Antoine lit plus haut et
 * du texte s'ajoute dessous, proposer d'y revenir ; `none` : ne rien faire.
 * Pendant l'ouverture (`pinned`), tout changement de hauteur ramène en bas, sans animation.
 */
export function contentMove(
  pinned: boolean,
  following: boolean,
  previous: number,
  height: number,
  reducedMotion: boolean,
): 'jump' | 'glide' | 'offer' | 'none' {
  if (height <= 0) return 'none';
  if (following && pinned) return height === previous ? 'none' : 'jump';
  if (height <= previous) return 'none';
  if (following) return !reducedMotion && previous > 0 && height - previous < 160 ? 'glide' : 'jump';
  return previous > 0 ? 'offer' : 'none';
}

/** Comme `revealStep`, à vitesse régulière : la fin d'une réponse s'écrit sans accélérer ni freiner. */
export function finishStep(shown: number, total: number, elapsedMs: number, rate: number): number {
  if (shown >= total) return total;
  return Math.min(total, shown + Math.max(1, Math.round(rate * Math.max(0, elapsedMs))));
}
