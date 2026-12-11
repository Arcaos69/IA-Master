// Notifications web push : quoi envoyer, avec quel texte, vers quelle page, et sans doublon.
// Logique pure (aucun accès réseau ni base) : la fonction Edge « push » l'utilise pour décider,
// l'app pour afficher les réglages. Les tests sont dans notifications.test.ts.
import { chatPath, ENGINE_ONLINE_MS, shortProfileLabel } from './chat.ts';
import type { Chat, Engine, OpenQuestion, QuotaReading } from './database.ts';
import { FREE_AI_CATALOG } from './free-ai.ts';
import { parseQuestion } from './question.ts';
import { formatDuration, viewQuota } from './quotas.ts';

// ---------------------------------------------------------------------------
// Types de notification et réglages
// ---------------------------------------------------------------------------

export const NOTIFICATION_TYPES = ['reply', 'review', 'report', 'merged', 'failed', 'down', 'limit', 'reset'] as const;
/**
 * reply : une IA a fini de répondre. review : le Master ou un chantier a besoin d'Antoine (question, fusion refusée…).
 * report : le rapport d'un chantier est arrivé. merged : une PR a été fusionnée. failed : un chantier a échoué.
 * down : le serveur ou un compte ne répond plus (et revient). limit : limite d'abonnement atteinte.
 * reset : la limite est de nouveau disponible.
 */
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** Un interrupteur par type ; tout est activé par défaut. */
export type NotificationPrefs = Record<NotificationType, boolean>;

export const NOTIFICATION_INFO: Record<NotificationType, { label: string; hint: string }> = {
  reply: { label: 'Réponse d’une IA', hint: 'Quand une IA a fini de répondre dans une discussion.' },
  review: { label: 'À toi de jouer', hint: 'Quand le Master ou un chantier a besoin de toi (question, fusion refusée…).' },
  report: { label: 'Rapport de chantier', hint: 'Quand Claude Code a fini un chantier et que son rapport est arrivé au Master.' },
  merged: { label: 'PR fusionnée', hint: 'Quand le Master a fusionné la PR d’un chantier.' },
  failed: { label: 'Chantier en échec', hint: 'Quand le travail d’un chantier a planté.' },
  down: { label: 'Panne', hint: 'Quand ton serveur ou un compte IA ne répond plus, puis quand il revient.' },
  limit: { label: 'Limite atteinte', hint: 'Quand un abonnement a atteint sa limite (5 heures, semaine…).' },
  reset: { label: 'Limite remise à zéro', hint: 'Quand une limite est de nouveau disponible.' },
};

export function isNotificationType(value: unknown): value is NotificationType {
  return typeof value === 'string' && (NOTIFICATION_TYPES as readonly string[]).includes(value);
}

/** Réglages d'après les lignes enregistrées ; ce qui n'a jamais été réglé reste activé. */
export function resolvePrefs(rows: { type: string; enabled: boolean }[] | null | undefined): NotificationPrefs {
  const prefs = Object.fromEntries(NOTIFICATION_TYPES.map((t) => [t, true])) as NotificationPrefs;
  for (const row of rows ?? []) if (isNotificationType(row.type)) prefs[row.type] = row.enabled !== false;
  return prefs;
}

/** Ce que reçoit l'appareil : le service worker l'affiche tel quel. */
export type PushMessage = {
  /** « test » : envoyé depuis les réglages, jamais filtré par les interrupteurs. */
  type: NotificationType | 'test';
  title: string;
  body: string;
  /** Chemin dans l'app ouvert au clic (« /projets/tache/<id> »…). */
  url: string;
  /** Une notification de même étiquette remplace la précédente au lieu de s'empiler. */
  tag: string;
  /** Antoine est attendu : la notification reste affichée, vibre, et l'icône de l'app est marquée. */
  urgent?: boolean;
};

// ---------------------------------------------------------------------------
// Textes
// ---------------------------------------------------------------------------

function truncate(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`;
}

/** Début d'un texte écrit en Markdown, lisible dans une notification : sans titres, listes, gras ni liens. */
export function plainSnippet(text: string, max = 140): string {
  const plain = text
    .replace(/```[A-Za-z0-9_-]*/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/(\*\*|__|\*|`|~~)/g, '');
  return truncate(plain, max);
}

export function taskPath(taskId: string): `/${string}` {
  return `/projets/tache/${taskId}`;
}

/** Une IA a répondu : titre de la discussion et début de la réponse ; le clic ouvre la discussion. */
export function replyMessage(chat: Pick<Chat, 'id' | 'kind' | 'task_id' | 'title'>, content: string): PushMessage {
  return {
    type: 'reply',
    title: truncate(chat.title, 80) || 'Nouvelle réponse',
    body: plainSnippet(content) || 'La réponse est prête.',
    url: chatPath(chat),
    tag: `reply-${chat.id}`,
  };
}

/**
 * Un chantier attend Antoine : `attention` dit pourquoi (fusion refusée…). Sans motif, c'est une ancienne partie passée
 * à « À relire » à la main.
 */
export function reviewMessage(
  task: { id: string; title: string },
  projectName: string | null,
  attention = '',
): PushMessage {
  const why = truncate(attention, 140);
  return {
    type: 'review',
    title: why ? `À toi de jouer : ${truncate(task.title, 70)}` : `À relire : ${truncate(task.title, 70)}`,
    body: why
      ? why
      : projectName
        ? `Projet « ${truncate(projectName, 60)} » : cette partie est prête à être relue.`
        : 'Cette partie est prête à être relue.',
    url: taskPath(task.id),
    tag: `review-${task.id}`,
  };
}

/** Le Master pose une question à Antoine (bloc « question ») : la question, puis ses choix sur une ligne. */
export function questionMessage(text: string, projectName: string | null, projectId: string): PushMessage {
  const { question, choices } = parseQuestion(text);
  const body = plainSnippet(question) || 'Il attend ta réponse.';
  const line = choices.length ? truncate(`Choix : ${choices.map((c) => c.label).join(' · ')}`, 90) : '';
  return {
    type: 'review',
    title: projectName ? `Réponds au Master : ${truncate(projectName, 60)}` : 'Réponds au Master',
    body: line ? `${body}\n${line}` : body,
    url: `/projets/${projectId}`,
    tag: `question-${projectId}`,
    urgent: true,
  };
}

/** Le rapport d'un chantier est arrivé dans la conversation du Master. */
export function reportMessage(task: { id: string; title: string }, projectName: string | null): PushMessage {
  return {
    type: 'report',
    title: `Rapport reçu : ${truncate(task.title, 70)}`,
    body: projectName
      ? `Projet « ${truncate(projectName, 60)} » : le Master relit le travail de Claude Code.`
      : 'Le Master relit le travail de Claude Code.',
    url: taskPath(task.id),
    tag: `report-${task.id}`,
  };
}

/** La PR d'un chantier a été fusionnée. */
export function mergedMessage(
  task: { id: string; title: string; pr_number: number | null },
  projectName: string | null,
): PushMessage {
  return {
    type: 'merged',
    title: `PR fusionnée : ${truncate(task.title, 70)}`,
    body: `${task.pr_number ? `La PR n° ${task.pr_number}` : 'La PR'} est fusionnée${projectName ? ` dans « ${truncate(projectName, 60)} »` : ''}.`,
    url: taskPath(task.id),
    tag: `merged-${task.id}`,
  };
}

/** Le travail d'un chantier a échoué. */
export function failedMessage(task: { id: string; title: string }, reason: string): PushMessage {
  return {
    type: 'failed',
    title: `Chantier en échec : ${truncate(task.title, 70)}`,
    body: truncate(reason, 140) || 'Le travail de Claude Code a planté.',
    url: taskPath(task.id),
    tag: `failed-${task.id}`,
  };
}

/** Notification d'essai, envoyée depuis les réglages. */
export function testMessage(): PushMessage {
  return {
    type: 'test',
    title: 'Notification de test',
    body: 'Tout fonctionne : tu recevras les alertes d’IA Master sur cet appareil.',
    url: '/reglages',
    tag: 'test',
  };
}

/** Nom court d'un compte pour une notification : « Claude 1 », « Gemini ». */
export function accountName(profileId: string, engines: Pick<Engine, 'profiles'>[]): string {
  for (const engine of engines) {
    const profile = engine.profiles?.find((p) => p.id === profileId);
    if (profile) return shortProfileLabel(profile.label);
  }
  const claude = /^claude-(\d+)$/.exec(profileId);
  if (claude) return `Claude ${claude[1]}`;
  if (profileId === 'antigravity') return 'Gemini';
  return FREE_AI_CATALOG.find((a) => a.id === profileId)?.name ?? profileId;
}

/** « 14 h 32 », à l'heure de Paris. */
function clock(ms: number): string {
  return new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' })
    .format(ms)
    .replace(':', ' h ');
}

export function limitMessage(reading: QuotaReading, account: string, now = Date.now()): PushMessage {
  const { resetsInMs } = viewQuota(reading, now);
  let when = 'On ne sait pas encore quand elle sera remise à zéro.';
  if (resetsInMs !== null) {
    when = `Remise à zéro dans ${formatDuration(resetsInMs)}`;
    when += resetsInMs < 24 * 3600_000 ? ` (vers ${clock(now + resetsInMs)}).` : '.';
  }
  return {
    type: 'limit',
    title: `Limite atteinte : ${account}`,
    body: `${reading.label}. ${when}`,
    url: '/quotas',
    tag: `limit-${reading.profile_id}-${reading.window}`,
  };
}

export function resetMessage(reading: QuotaReading, account: string): PushMessage {
  return {
    type: 'reset',
    title: `Limite remise à zéro : ${account}`,
    body: `${reading.label} : tu peux de nouveau l’utiliser.`,
    url: '/quotas',
    tag: `limit-${reading.profile_id}-${reading.window}`,
  };
}

// ---------------------------------------------------------------------------
// Pannes et limites : mémoire d'état pour n'envoyer chaque alerte qu'une fois
// ---------------------------------------------------------------------------

/** Sans nouvelles depuis ce délai, un serveur est considéré en panne (il signale sa présence toutes les 30 s). */
export const ENGINE_DOWN_MS = 5 * 60_000;

/**
 * Un changement d'état à mémoriser. Il n'est valable que si personne d'autre ne l'a déjà fait
 * (« from » doit être l'état encore en base) : c'est ce qui évite les doublons quand deux
 * vérifications se chevauchent. La notification n'est envoyée que par celui qui a pris la main.
 */
export type StateChange = {
  /** « engine:<id> », « profile:<id moteur>:<id compte> », « limit:<id compte>:<fenêtre> » ou « question:<id message> ». */
  key: string;
  /** État attendu en base (null : rien n'est encore mémorisé). */
  from: string | null;
  /** Nouvel état (null : on oublie). */
  to: string | null;
  message: PushMessage | null;
};

type Signal = 'good' | 'bad' | 'unknown';

/**
 * Machine d'état d'une panne : up → suspect → down → up.
 * Il faut deux vérifications d'affilée (environ une minute) pour déclarer une panne : un redémarrage
 * rapide du serveur ne réveille personne. « off » : compte jamais vu prêt, jamais d'alerte pour lui.
 * Renvoie null s'il n'y a rien à changer.
 */
function stepHealth(
  prev: string | undefined,
  signal: Signal,
  firstBad: 'down' | 'off',
): { to: string; alert: 'down' | 'back' | null } | null {
  let to: string;
  let alert: 'down' | 'back' | null = null;
  if (prev === undefined) {
    to = signal === 'bad' ? firstBad : 'up';
  } else if (prev === 'up') {
    to = signal === 'bad' ? 'suspect' : 'up';
  } else if (prev === 'suspect') {
    to = signal === 'bad' ? 'down' : signal === 'good' ? 'up' : 'suspect';
    if (to === 'down') alert = 'down';
  } else if (prev === 'off') {
    to = signal === 'good' ? 'up' : 'off';
  } else {
    to = signal === 'good' ? 'up' : 'down';
    if (to === 'up') alert = 'back';
  }
  return to === prev ? null : { to, alert };
}

/** Présence d'un moteur : à jour (< 90 s), muet (> 5 min, ou arrêté proprement) ou entre les deux. */
export function engineSignal(engine: Pick<Engine, 'last_seen_at'>, now: number): Signal {
  const seen = Date.parse(engine.last_seen_at);
  const age = Number.isFinite(seen) && seen > 0 ? now - seen : Infinity;
  if (age < ENGINE_ONLINE_MS) return 'good';
  return age > ENGINE_DOWN_MS ? 'bad' : 'unknown';
}

export type AlertInput = {
  engines: Engine[];
  readings: QuotaReading[];
  /** Mémoire actuelle : clé → état. */
  states: Record<string, string>;
  now?: number;
};

/**
 * Décide des alertes « panne », « de retour », « limite atteinte » et « remise à zéro », d'après l'état
 * du moment et ce qui a déjà été signalé. Appelée chaque minute ; ne renvoie que ce qui a changé.
 * - Serveur (engines.kind = « server ») : en panne après 5 min sans nouvelles ; de retour dès qu'il répond.
 * - Compte (profil ready = false) : seulement quand son moteur répond, pour ne pas doubler l'alerte du serveur.
 * - Limite : atteinte quand la mesure est « pleine » (même lecture que l'écran Quotas) ; remise à zéro
 *   quand elle ne l'est plus (heure de remise à zéro passée, ou nouvelle mesure sous la limite).
 */
export function planAlerts({ engines, readings, states, now = Date.now() }: AlertInput): StateChange[] {
  const changes: StateChange[] = [];
  const valid = new Set<string>();

  for (const engine of engines) {
    const signal = engineSignal(engine, now);

    if (engine.kind === 'server') {
      const key = `engine:${engine.id}`;
      valid.add(key);
      const step = stepHealth(states[key], signal, 'down');
      if (step) {
        changes.push({
          key,
          from: states[key] ?? null,
          to: step.to,
          message:
            step.alert === 'down'
              ? {
                  type: 'down',
                  title: `Serveur hors ligne : ${engine.name}`,
                  body: 'Il ne répond plus depuis 5 minutes : les discussions n’avanceront pas tant qu’il est coupé.',
                  url: '/reglages',
                  tag: key,
                }
              : step.alert === 'back'
                ? {
                    type: 'down',
                    title: `Serveur de retour : ${engine.name}`,
                    body: 'Il répond de nouveau, tu peux reprendre tes discussions.',
                    url: '/reglages',
                    tag: key,
                  }
                : null,
        });
      }
    }

    for (const profile of engine.profiles ?? []) {
      const key = `profile:${engine.id}:${profile.id}`;
      valid.add(key);
      // Un moteur muet ne dit plus rien de ses comptes : on garde ce qu'on savait.
      if (signal !== 'good') continue;
      const step = stepHealth(states[key], profile.ready ? 'good' : 'bad', 'off');
      if (!step) continue;
      const name = accountName(profile.id, [engine]);
      changes.push({
        key,
        from: states[key] ?? null,
        to: step.to,
        message:
          step.alert === 'down'
            ? {
                type: 'down',
                title: `Compte déconnecté : ${name}`,
                body: `${profile.detail ?? 'Le compte ne répond plus.'} À reconnecter dans Réglages.`,
                url: '/reglages',
                tag: key,
              }
            : step.alert === 'back'
              ? {
                  type: 'down',
                  title: `Compte de retour : ${name}`,
                  body: 'Il est de nouveau connecté.',
                  url: '/reglages',
                  tag: key,
                }
              : null,
      });
    }
  }

  for (const reading of readings) {
    const key = `limit:${reading.profile_id}:${reading.window}`;
    valid.add(key);
    const full = viewQuota(reading, now).state === 'full';
    const prev = states[key];
    const account = accountName(reading.profile_id, engines);
    if (full && prev === undefined) {
      changes.push({ key, from: null, to: 'full', message: limitMessage(reading, account, now) });
    } else if (!full && prev === 'full') {
      changes.push({ key, from: 'full', to: null, message: resetMessage(reading, account) });
    }
  }

  // Mémoire d'éléments disparus (moteur retiré, compte supprimé, mesure effacée) : on l'oublie sans rien dire.
  for (const [key, state] of Object.entries(states)) {
    const ours = key.startsWith('engine:') || key.startsWith('profile:') || key.startsWith('limit:');
    if (ours && !valid.has(key)) changes.push({ key, from: state, to: null, message: null });
  }
  return changes;
}

// ---------------------------------------------------------------------------
// Rappels d'une question du Master restée sans réponse
// ---------------------------------------------------------------------------

/** Premier puis dernier rappel, après la question. Ensuite, plus rien. */
export const REMINDER_DELAYS_MS = [30 * 60_000, 3 * 3600_000] as const;
/** Au-delà, une question n'est plus rappelée (pas de rafale pour de vieilles questions à la mise en ligne). */
export const REMINDER_MAX_AGE_MS = 24 * 3600_000;

/** Entre 22 h et 8 h, heure de Paris : aucun rappel. */
export function isParisNight(now: number): boolean {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Paris' }).format(now),
  );
  return hour >= 22 || hour < 8;
}

export type ReminderInput = {
  /** Les questions qui attendent (vue open_questions). */
  questions: Pick<OpenQuestion, 'message_id' | 'project_id' | 'project_name' | 'question' | 'asked_at'>[];
  /** Mémoire actuelle : clé → état (le nombre de rappels déjà comptés). */
  states: Record<string, string>;
  now?: number;
};

/**
 * Rappels à envoyer maintenant, et mémoire à oublier (question qui n'attend plus). Si les deux rappels sont en retard
 * (nuit, serveur coupé), un seul part et il compte pour les deux.
 */
export function planReminders({ questions, states, now = Date.now() }: ReminderInput): StateChange[] {
  const changes: StateChange[] = [];
  const waiting = new Set<string>();
  const night = isParisNight(now);

  for (const q of questions) {
    const key = `question:${q.message_id}`;
    waiting.add(key);
    const age = now - Date.parse(q.asked_at);
    if (night || !(age <= REMINDER_MAX_AGE_MS)) continue;
    const due = REMINDER_DELAYS_MS.filter((delay) => age >= delay).length;
    if (due <= Number(states[key] ?? 0)) continue;
    changes.push({
      key,
      from: states[key] ?? null,
      to: String(due),
      message: questionMessage(q.question, q.project_name, q.project_id),
    });
  }

  for (const [key, state] of Object.entries(states)) {
    if (key.startsWith('question:') && !waiting.has(key)) changes.push({ key, from: state, to: null, message: null });
  }
  return changes;
}

// ---------------------------------------------------------------------------
// Appareil : l'abonnement push se fait dans le navigateur
// ---------------------------------------------------------------------------

export type PushSupport = 'ok' | 'ios-install' | 'unsupported';

/**
 * Le navigateur peut-il recevoir des notifications ? Sur iPhone et iPad (iOS 16.4 et plus), le push web ne
 * fonctionne que si l'app a été ajoutée à l'écran d'accueil : dans Safari, l'API n'existe même pas.
 */
export function pushSupport(env: {
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
  /** Ouvert depuis l'icône de l'écran d'accueil (mode « standalone »). */
  standalone: boolean;
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotification: boolean;
}): PushSupport {
  const ios =
    /iPhone|iPad|iPod/.test(env.userAgent) || (env.platform === 'MacIntel' && (env.maxTouchPoints ?? 0) > 1);
  if (ios && !env.standalone) return 'ios-install';
  return env.hasServiceWorker && env.hasPushManager && env.hasNotification ? 'ok' : 'unsupported';
}

/** Clé publique VAPID (base64 « URL ») → octets, pour pushManager.subscribe(). */
export function applicationServerKeyBytes(key: string): Uint8Array<ArrayBuffer> {
  const base64 = key.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(key.length / 4) * 4, '=');
  const raw = atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
