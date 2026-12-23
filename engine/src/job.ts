// Produire une réponse : préparer le message, lancer l'outil officiel, écrire la réponse au fil de l'eau.
import {
  type AttachmentFile,
  attachmentsInstruction,
  chatEffortFor,
  CLAUDE_SWITCH_SETTINGS,
  type ClaudeSwitchSettings,
  type ChatMessage,
  activeClaudeFocus,
  type ClaudeDecision,
  claudeFiveHourPct,
  claudeFocusEnded,
  claudeFullestWindow,
  decideClaudeAccount,
  type EngineProfile,
  focusEndNotice,
  focusResumeNotice,
  focusSwitchNotice,
  isApiTool,
  MASTER_CACHE_WARM_MS,
  MASTER_COLD_CONTEXT_MAX_TOKENS,
  MASTER_CONTEXT_MAX_TOKENS,
  MASTER_MODEL,
  MASTER_SESSION_MAX_TOKENS,
  type QuotaReading,
  resumeNotice,
  safeFileName,
  shortProfileLabel,
  switchNotice,
  switchThreshold,
  isUrgenceSettings,
  limitWords,
  trimHandledAutoMessage,
  truncateMiddle,
  WORKER_COLD_CONTEXT_MAX_TOKENS,
} from '@ia-master/core';

import type { ToolEvent, Usage } from './events.ts';
import type { FocusSource } from './focus.ts';
import { convertOffice, isOfficeFile } from './office.ts';
import { createQuotaSpan, type QuotaWrite, quotaFromLimit } from './quotas.ts';
import { isClaudeLimitError } from './tools/claude.ts';

export type MessagePatch = Partial<Omit<ChatMessage, 'id' | 'owner_id' | 'created_at' | 'updated_at'>>;

export type ChatInfo = {
  id: string;
  project_id: string | null;
  system_context: string;
  sessions: Record<string, string>;
  /** Niveau de réflexion demandé (conversation de pilotage : « high »). Absent sur une base plus ancienne. */
  effort?: string | null;
  /**
   * « free » (discussion libre), « pilot » (ancien pilotage d'une partie), « master » (le Master du projet) ou
   * « worker » (session Claude Code d'un chantier). Absent sur une base plus ancienne.
   */
  kind?: string | null;
  /** Chantier dont c'est la session de travail (kind « worker »). Absent sur une base plus ancienne. */
  task_id?: string | null;
};

/** Une reprise à programmer : relancer cette discussion sur ce compte à cette heure. */
export type NewResume = {
  chat_id: string;
  task_id: string | null;
  profile_id: string;
  /** Date ISO. */
  prevue_a: string;
  raison: string;
};

/** Ce que processJob a fait de la demande. « scheduled » : rien n'a été répondu, la reprise est programmée. */
export type JobOutcome = 'done' | 'error' | 'cancelled' | 'scheduled';

export interface JobStore {
  loadChat(chatId: string): Promise<ChatInfo>;
  /** Messages terminés de la discussion, du plus ancien au plus récent. */
  loadHistory(chatId: string): Promise<ChatMessage[]>;
  updateMessage(id: string, patch: MessagePatch): Promise<void>;
  saveSession(chatId: string, profileId: string, session: string): Promise<void>;
  /** Enregistre la dernière mesure d'une limite d'abonnement (une ligne par compte et par fenêtre). */
  saveQuota(quota: QuotaWrite): Promise<void>;
  /** Contenu d'une pièce jointe rangée dans l'espace privé. */
  downloadAttachment(path: string): Promise<Uint8Array>;
}

export type ToolRequest = {
  profile: EngineProfile;
  model: string | null;
  /** Niveau de réflexion (Claude Code : variable CLAUDE_CODE_EFFORT_LEVEL), ou null. */
  effort?: string | null;
  prompt: string;
  /** Contexte du projet. Claude Code : à chaque lancement ; les autres outils : au début de la conversation seulement. */
  systemContext: string | null;
  resume: string | null;
  /** API sans session (Groq, OpenRouter) : les messages précédents, renvoyés à chaque fois. */
  history?: { role: 'user' | 'assistant'; content: string }[];
  cwd: string;
  /** worker : session de travail d'un chantier (permissions d'écriture, environnement propre). Défaut : discussion. */
  mode?: 'chat' | 'worker';
  /** Outils du navigateur (Master et chantiers seulement : leurs définitions coûtent des jetons à chaque réponse). */
  browser?: boolean;
  signal: AbortSignal;
  onEvent: (e: ToolEvent) => void;
};

/** Lance l'outil ; renvoie une erreur lisible si l'outil a échoué sans évènement « final ». */
export type ToolRunner = (req: ToolRequest) => Promise<{ error?: string }>;

export type JobDeps = {
  store: JobStore;
  profiles: () => EngineProfile[];
  runTool: ToolRunner;
  workspace: (chat: ChatInfo) => string;
  /** Consigne du moteur placée avant le message (chantier : fusion de la branche par défaut). */
  promptPrefix?: string;
  /**
   * Conversation de pilotage : prépare le code du dépôt GitHub (dossier depot/, lecture seule) et renvoie la note
   * à joindre au message, ou null. Un échec ne bloque jamais la réponse.
   */
  pilotCode?: (chat: ChatInfo, profile: EngineProfile, cwd: string) => Promise<string | null>;
  /** Conversation du Master : état automatique des chantiers, joint à chaque message (ils avancent sans lui). */
  masterNote?: (chat: ChatInfo) => Promise<string | null>;
  /**
   * Après une réponse terminée : le Master exécute ses blocs d'action (chantier, corriger, fusionner…).
   * Une erreur ici n'abîme jamais la réponse déjà enregistrée.
   */
  afterReply?: (chat: ChatInfo, job: ChatMessage, text: string) => Promise<void>;
  /**
   * Dernières mesures de quotas : sert à changer de compte AVANT que la limite tombe (10 % restants ou moins).
   * Absent = pas de bascule anticipée (le changement de compte après un refus reste actif).
   */
  quotas?: () => Promise<QuotaReading[]>;
  /** Seuils de bascule (fin de semaine mesurée par le moteur). Absent = réglages par défaut. */
  switchSettings?: () => ClaudeSwitchSettings;
  /** Mode focus (un seul compte Claude jusqu'à 100 % de sa semaine) et sa fin ; absent = pas de focus. Voir focus.ts. */
  focus?: FocusSource['get'];
  endFocus?: FocusSource['end'];
  /** Relève le pourcentage d'un compte Claude juste avant un lancement (cache de 60 s côté moteur). Ne lève pas d'erreur. */
  refreshQuotas?: (profileId: string) => Promise<void>;
  /** Programme une reprise ; renvoie false si elle n'a pas pu l'être (alors on continue comme avant, sans attendre). */
  scheduleResume?: (resume: NewResume) => Promise<boolean>;
  /**
   * Master : dernière note automatique (GitHub, chantiers) envoyée dans chaque session. Une note identique n'est pas
   * renvoyée : elle resterait dans l'historique et serait relue à chaque tour. Absent = toujours envoyée.
   */
  noteMemory?: Map<string, { session: string; note: string }>;
  /** Écrit un fichier (par défaut sur le disque ; remplaçable dans les tests). */
  writeFile?: (path: string, data: Uint8Array) => Promise<void>;
  flushEveryMs?: number;
  /** Intervalle de la vérification du compte pendant une réponse Claude (défaut : une minute). */
  watchEveryMs?: number;
  now?: () => number;
};

/** Vérification du compte pendant une réponse, même sans évènement de l'outil. */
export const WATCH_EVERY_MS = 60_000;
/** À partir de ce pourcentage sur 5 h, la vérification demande aussi un relevé frais (cache de 60 s côté moteur). */
export const WATCH_REFRESH_FROM_PCT = 75;
/** Bascules au plus PENDANT une même demande (A → B → A) : ensuite on met en pause, pas d'aller-retour sans fin. */
export const MAX_MID_SWITCHES = 2;

const MAX_TRANSCRIPT = 60_000;
/** Dossier, relatif au dossier de travail de l'IA, où le moteur dépose les pièces jointes. */
export const ATTACHMENTS_DIR = 'fichiers-joints';

function withAttachmentNames(m: ChatMessage): string {
  const names = (m.attachments ?? []).map((a) => a.name);
  const text = m.content.trim();
  if (names.length === 0) return text;
  return `${text}${text ? ' ' : ''}[fichiers joints : ${names.join(', ')}]`;
}

/** Messages manqués par une session reprise : chacun coupé au-delà de cette taille, l'ensemble aussi. */
const MISSED_MESSAGE_MAX = 8_000;
const MISSED_MAX = 40_000;

/**
 * Chantier reparti sans session : ces messages restent même quand l'historique dépasse MAX_TRANSCRIPT (chacun coupé à
 * cette taille) : la mission, la dernière consigne et le dernier rapport de Claude Code (à la fin de sa réponse).
 */
const MISSION_MAX = 24_000;
const PINNED_MAX = 14_000;

/**
 * Historique tel qu'il est renvoyé à l'IA : les rapports et événements automatiques suivis d'une réponse terminée ont déjà
 * été traités, ils partent allégés. Les autres messages sont inchangés. Une réponse qui finit par l'avis « reprise
 * programmée » (rien dit, ou coupée en route) ne compte pas : le rapport reste à relire avec son diff.
 */
function lighten(history: ChatMessage[]): ChatMessage[] {
  const lastReply = history.findLastIndex(
    (m) => m.role === 'assistant' && m.status === 'done' && !(m.notice && m.content.endsWith(m.notice)),
  );
  return history.map((m, i) =>
    i < lastReply && (m.kind === 'report' || m.kind === 'event') ? { ...m, content: trimHandledAutoMessage(m.content) } : m
  );
}

function transcriptBlock(m: ChatMessage, text = withAttachmentNames(m)): string {
  return `${m.role === 'user' ? 'Antoine' : 'IA'} : ${text}\n\n`;
}

/** Historique d'un chantier : les messages indispensables d'abord, puis les plus récents s'il reste de la place. */
function workerTranscript(earlier: ChatMessage[]): string {
  const blocks: (string | undefined)[] = earlier.map(() => undefined);
  const pin = (i: number, max: number) => {
    if (i >= 0) blocks[i] = transcriptBlock(earlier[i], truncateMiddle(withAttachmentNames(earlier[i]), max));
  };
  const mission = earlier.findIndex((m) => m.role === 'user');
  pin(mission, MISSION_MAX);
  pin(earlier.findLastIndex((m, i) => m.role === 'user' && i !== mission), PINNED_MAX);
  // Une réponse qui n'est que l'avis « reprise programmée » n'est pas un rapport.
  pin(earlier.findLastIndex((m) => m.role === 'assistant' && m.content !== m.notice), PINNED_MAX);
  let length = blocks.reduce((n, b) => n + (b?.length ?? 0), 0);
  for (let i = earlier.length - 1; i >= 0; i--) {
    if (blocks[i] !== undefined) continue;
    const block = transcriptBlock(earlier[i]);
    if (length + block.length > MAX_TRANSCRIPT) break;
    length += block.length;
    blocks[i] = block;
  }
  return blocks.filter(Boolean).join('');
}

/**
 * hasSession : la conversation de l'outil est reprise, seul le dernier message part. `since` (Master) : index dans
 * `history` de la dernière réponse faite dans CETTE session ; les messages venus après (rapports, réponses de l'autre
 * modèle) sont joints, car la session ne les a pas vus. `worker` : session de travail d'un chantier (la mission, la
 * dernière consigne et le dernier rapport ne sont jamais retirés de l'historique).
 */
export function buildPrompt(raw: ChatMessage[], hasSession: boolean, since?: number, worker = false): string {
  const history = lighten(raw);
  const lastUser = [...history].reverse().find((m) => m.role === 'user');
  const message = lastUser?.content ?? '';
  if (hasSession && lastUser && since !== undefined) {
    const missed = history
      .slice(since + 1, history.lastIndexOf(lastUser))
      .filter((m) => m.content.trim() || (m.attachments ?? []).length);
    let transcript = '';
    for (let i = missed.length - 1; i >= 0; i--) {
      const m = missed[i];
      const text = withAttachmentNames(m);
      const cut = text.length > MISSED_MESSAGE_MAX ? `${text.slice(0, MISSED_MESSAGE_MAX)} […] (coupé)` : text;
      const block = transcriptBlock(m, cut);
      if (transcript.length + block.length > MISSED_MAX) break;
      transcript = block + transcript;
    }
    if (!transcript) return message;
    return `Depuis ta dernière réponse, la discussion a continué sans toi (messages automatiques ou réponses faites par un autre modèle) :\n\n${transcript}---\nNouveau message :\n${message}`;
  }
  if (hasSession || !lastUser) return message;
  const earlier = history
    .slice(0, history.lastIndexOf(lastUser))
    .filter((m) => m.content.trim() || (m.attachments ?? []).length);
  if (earlier.length === 0) return message;
  let transcript = '';
  if (worker) {
    transcript = workerTranscript(earlier);
  } else {
    for (let i = earlier.length - 1; i >= 0; i--) {
      const block = transcriptBlock(earlier[i]);
      if (transcript.length + block.length > MAX_TRANSCRIPT) break;
      transcript = block + transcript;
    }
  }
  return `Voici le début de notre discussion, pour contexte :\n\n${transcript}---\nNouveau message d’Antoine :\n${message}`;
}

/** Messages précédant la dernière demande, pour les API sans session. */
export function apiHistory(history: ChatMessage[]): NonNullable<ToolRequest['history']> {
  const last = history.findLastIndex((m) => m.role === 'user');
  // Rapports et événements déjà traités allégés (comme pour Claude) : un gros diff ne doit pas chasser le reste de la discussion.
  return lighten(history)
    .slice(0, Math.max(0, last))
    .filter((m) => m.content.trim() || (m.attachments ?? []).length)
    .map((m) => ({ role: m.role, content: withAttachmentNames(m) }));
}

/** Autre compte Claude prêt pour reprendre la demande quand la limite du compte choisi est atteinte (jamais Gemini). */
export function pickFallbackProfile(profiles: EngineProfile[], current: EngineProfile): EngineProfile | null {
  if (current.tool !== 'claude') return null;
  return profiles.find((p) => p.tool === 'claude' && p.ready && p.id !== current.id) ?? null;
}

export function failoverNotice(from: EngineProfile, to: EngineProfile): string {
  return `Limite atteinte sur ${shortProfileLabel(from.label)} : réponse faite avec ${shortProfileLabel(to.label)}.`;
}

/** Consigne ajoutée quand un autre compte reprend une réponse commencée : continuer, pas recommencer. */
export function continueInstruction(from: string, to: string, partial: string): string {
  const started = partial.trim();
  return [
    `[Note automatique d’IA Master, ce n’est pas un message d’Antoine] ${from} arrivait au bout de sa limite d’utilisation : tu reprends cette demande sur ${to}.`,
    'Continue là où l’autre compte s’est arrêté, sans tout recommencer. Le dossier de travail et les modifications non enregistrées sont gardés tels quels : regarde ce qui est déjà fait avant d’agir.',
    started ? `Début de la réponse déjà donnée par l’autre compte :\n${started.length > 4000 ? `[…]${started.slice(-4000)}` : started}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export async function processJob(job: ChatMessage, deps: JobDeps, signal: AbortSignal): Promise<JobOutcome> {
  const { store } = deps;
  const now = deps.now ?? (() => Date.now());
  const profile = deps.profiles().find((p) => p.id === job.profile_id);
  if (!profile || !profile.ready) {
    await store.updateMessage(job.id, {
      status: 'error',
      error: profile
        ? `${profile.label} n’est pas prêt sur le moteur : ${profile.detail ?? 'vérifie le moteur.'}`
        : 'Cette IA n’est pas disponible sur le moteur. Choisis-en une autre.',
    });
    return 'error';
  }

  const chat = await store.loadChat(job.chat_id);
  const api = isApiTool(profile.tool);
  // Les chantiers et l'ancien pilotage restent sur Claude : jamais une IA gratuite à leur place (elle ne peut pas modifier
  // les fichiers). Le Master, lui, peut être fait par n'importe quelle IA prête : c'est le choix de l'utilisateur.
  if (api && (chat.kind === 'worker' || chat.kind === 'pilot')) {
    await store.updateMessage(job.id, { status: 'error', error: `${profile.label} ne sert qu’aux discussions libres et au Master : choisis un compte Claude.` });
    return 'error';
  }
  const history = (await store.loadHistory(job.chat_id)).filter((m) => m.id !== job.id && m.created_at <= job.created_at);
  // Niveau de réflexion : celui choisi à la main, sinon moyen (Master et pilotage). Il n'existe que chez Claude : les
  // autres IA qui font le Master n'en reçoivent jamais.
  const effort = chat.kind === 'master' && profile.tool !== 'claude' ? null : chatEffortFor(chat, job.model);
  const cwd = deps.workspace(chat);

  const lastUser = [...history].reverse().find((m) => m.role === 'user');
  const attachments = lastUser?.attachments ?? [];
  if (attachments.length && api) {
    await store.updateMessage(job.id, { status: 'error', error: `${profile.label} ne lit pas les fichiers joints : choisis Claude ou Gemini.` });
    return 'error';
  }

  let content = '';
  let newBlock = false;
  let finalText: string | null = null;
  let finalError: string | undefined;
  let usage: Usage | undefined;
  /** Une limite d'abonnement « rejected » a été signalée par l'outil pendant la tentative en cours. */
  let limitRejected = false;
  let lastFlush = 0;
  let flushed = '';
  let flushing: Promise<void> = Promise.resolve();
  const flushEvery = deps.flushEveryMs ?? 250;

  /** Envoi différé de la fin d'un paquet de texte (voir flush). */
  let trailing: ReturnType<typeof setTimeout> | undefined;
  const stopTrailing = () => {
    if (trailing !== undefined) clearTimeout(trailing);
    trailing = undefined;
  };

  /**
   * Enregistre le texte écrit jusqu'ici (au plus toutes les `flushEvery` ms). Un morceau arrivé trop tôt n'est pas perdu :
   * il part dès que le délai est écoulé. Sans cela, quand l'IA s'arrête d'écrire pour travailler (lire des fichiers,
   * chercher), la fin de sa phrase restait en attente jusqu'au texte suivant, parfois plusieurs minutes, et l'écran restait
   * figé au milieu d'un mot (« Je vérifie qu ▌ »).
   */
  const flush = (force = false) => {
    if (content === flushed) return;
    const wait = flushEvery - (now() - lastFlush);
    if (!force && wait > 0) {
      trailing ??= setTimeout(() => {
        trailing = undefined;
        flush(true);
      }, wait);
      return;
    }
    stopTrailing();
    lastFlush = now();
    flushed = content;
    const snapshot = content;
    flushing = flushing.then(() => store.updateMessage(job.id, { content: snapshot })).catch(() => {});
  };

  // --- Bascule anticipée entre comptes Claude -------------------------------------------------------------------------

  const settingsNow = (): ClaudeSwitchSettings => deps.switchSettings?.() ?? CLAUDE_SWITCH_SETTINGS;

  /** Mode Urgence en cours (lu à chaque fois : il peut finir pendant la réponse). */
  const urgent = () => isUrgenceSettings(settingsNow());
  /** Comptes qui ont refusé pendant cette demande : en mode Urgence, on n'y retourne pas, même si la base ne le sait pas encore. */
  const refused = new Map<string, QuotaWrite>();

  /** Dernière limite « rejected » vue pendant la tentative en cours (sert à décider d'une reprise programmée). */
  let lastRejected: QuotaWrite | null = null;

  /** Hausse des jauges pendant cette réponse : mesures déjà lues, aucun appel de plus. */
  const span = createQuotaSpan(now);
  /** Le premier lancement a eu lieu : les relevés lus ensuite ne sont plus « avant le départ ». */
  let launched = false;
  /** `usage` du message avec la hausse des jauges du compte qui répond (aucune mesure : inchangé). */
  const usageWithQuota = (u: Usage | undefined): Usage | null => {
    const quota = span.result((answeredBy?.profile ?? profile).id);
    return quota ? { ...u, quota } : (u ?? null);
  };

  const asReading = (q: QuotaWrite): QuotaReading => ({
    id: 'live',
    owner_id: '',
    engine_id: '',
    ...q,
    source: 'officiel',
    measured_at: new Date(now()).toISOString(),
  });

  /**
   * Que faire du compte `who` d'après les mesures ? `live` = une mesure qui vient d'arriver (plus fraîche que la base).
   * Null si on ne peut pas décider (Gemini, pas de mesures branchées, erreur de lecture) : on continue comme avant.
   */
  const decideFor = async (
    who: EngineProfile,
    live: QuotaWrite | null,
    refresh: boolean,
  ): Promise<{
    decision: ClaudeDecision;
    usedPct: number | null;
    window: string | null;
    focusEnded: boolean;
    /** La même règle, sans possibilité de changer de compte (nombre de bascules atteint). */
    stay: () => ClaudeDecision;
  } | null> => {
    if (!deps.quotas || who.tool !== 'claude') return null;
    try {
      if (refresh) await deps.refreshQuotas?.(who.id);
      let readings = await deps.quotas();
      if (!launched) span.baseline(readings);
      if (urgent()) {
        for (const r of refused.values()) {
          readings = [...readings.filter((x) => !(x.profile_id === r.profile_id && x.window === r.window)), asReading(r)];
        }
      }
      if (live) {
        readings = readings.filter((r) => !(r.profile_id === live.profile_id && r.window === live.window));
        readings.push(asReading(live));
      }
      const ids = deps.profiles().filter((p) => p.tool === 'claude' && p.ready).map((p) => p.id);
      const fullest = claudeFullestWindow(readings, who.id, now(), settingsNow());
      const focus = (await deps.focus?.()) ?? null;
      // La semaine du compte du focus est pleine : le focus est terminé, la bascule normale reprend (et la base est remise à zéro).
      const focusEnded = claudeFocusEnded(focus, readings, ids, now());
      if (focusEnded) void deps.endFocus?.();
      return {
        decision: decideClaudeAccount(readings, ids, who.id, now(), settingsNow(), focus),
        usedPct: fullest?.usedPct ?? null,
        window: fullest?.name ?? null,
        focusEnded,
        stay: () => decideClaudeAccount(readings, [who.id], who.id, now(), settingsNow(), focus),
      };
    } catch {
      return null;
    }
  };

  type Decided = NonNullable<Awaited<ReturnType<typeof decideFor>>>;

  /** Avis d'un changement de compte : celui du focus (retour sur son compte, ou fin) ou la bascule habituelle. */
  const switchText = (from: EngineProfile, to: EngineProfile, decided: Decided): string => {
    if (decided.decision.action === 'basculer' && decided.decision.focus) return focusSwitchNotice(shortProfileLabel(to.label));
    if (decided.focusEnded) return focusEndNotice(shortProfileLabel(from.label), shortProfileLabel(to.label));
    return switchNotice(shortProfileLabel(from.label), shortProfileLabel(to.label), decided.usedPct, decided.window);
  };

  const readyProfile = (id: string) => deps.profiles().find((p) => p.id === id && p.tool === 'claude' && p.ready) ?? null;

  /** Note la reprise dans la base ; false si elle n'a pas pu l'être (pas de moteur de reprises, doublon, base en panne). */
  const scheduleFor = async (from: EngineProfile, d: Extract<ClaudeDecision, { action: 'programmer' }>, usedPct: number | null): Promise<boolean> => {
    const target = readyProfile(d.compte);
    if (!deps.scheduleResume || !target) return false;
    const pct = usedPct === null ? '' : ` (${Math.round(usedPct)} %)`;
    try {
      return await deps.scheduleResume({
        chat_id: chat.id,
        task_id: chat.task_id ?? null,
        profile_id: target.id,
        prevue_a: d.a.toISOString(),
        raison: d.focus
          ? `Mode focus : ${shortProfileLabel(from.label)} a rempli sa fenêtre de 5 h, reprise sur ${shortProfileLabel(target.label)} à la remise à zéro`
          : `${shortProfileLabel(from.label)} ${limitWords(usedPct)}${pct} : reprise sur ${shortProfileLabel(target.label)} à la remise à zéro`,
      });
    } catch {
      return false;
    }
  };

  /** Termine la demande sans réponse : la reprise est programmée, le message le dit. */
  const finishScheduled = async (target: EngineProfile, at: Date, focus = false): Promise<JobOutcome> => {
    await flushing;
    const text = focus ? focusResumeNotice(shortProfileLabel(target.label), at) : resumeNotice(shortProfileLabel(target.label), at);
    await store.updateMessage(job.id, {
      status: 'done',
      content: content ? `${content}\n\n${text}` : text,
      notice: text,
      error: null,
      usage: null,
    });
    return 'scheduled';
  };

  // --- Préparation, en parallèle : aucune de ces étapes n'utilise le résultat d'une autre ------------------------------

  /** Pièces jointes du dernier message : déposées dans le dossier de travail pour que l'IA les ouvre. */
  const prepareAttachments = async (): Promise<{ instruction: string; error?: string }> => {
    if (!attachments.length) return { instruction: '' };
    const write =
      deps.writeFile ??
      (async (path: string, data: Uint8Array) => {
        await Deno.mkdir(path.slice(0, path.lastIndexOf('/')), { recursive: true });
        await Deno.writeFile(path, data);
      });
    const files: AttachmentFile[] = [];
    for (const [i, a] of attachments.entries()) {
      const localPath = `${ATTACHMENTS_DIR}/${lastUser!.id.slice(0, 8)}-${i + 1}-${safeFileName(a.name)}`;
      let bytes: Uint8Array;
      try {
        bytes = await store.downloadAttachment(a.path);
        await write(`${cwd}/${localPath}`, bytes);
      } catch (e) {
        return { instruction: '', error: `Impossible de récupérer « ${a.name} » : ${e instanceof Error ? e.message : e}` };
      }
      const file: AttachmentFile = { localPath, name: a.name, type: a.type };
      // Word, Excel, PowerPoint : l'IA ne lit pas ces archives, on lui donne une version texte à côté de l'original.
      // Si la conversion échoue (fichier abîmé, protégé), la réponse continue : l'IA reçoit l'original et le dit à Antoine.
      if (isOfficeFile(a.name, a.type)) {
        const converted = await convertOffice(bytes, a.name, a.type);
        if (converted.ok) {
          try {
            await write(`${cwd}/${localPath}.md`, new TextEncoder().encode(converted.text || '(document vide)'));
            file.textPath = `${localPath}.md`;
          } catch {
            // Écriture impossible : même consigne que pour une conversion échouée.
          }
        }
      }
      files.push(file);
    }
    return { instruction: attachmentsInstruction(files) };
  };

  /** Pilotage et Master : le code du dépôt (si GitHub est connecté) et l'activité récente, avant chaque réponse. */
  const prepareCodeNote = async (): Promise<string> => {
    if (!deps.pilotCode || (chat.kind !== 'pilot' && chat.kind !== 'master')) return '';
    try {
      return (await deps.pilotCode(chat, profile, cwd)) ?? '';
    } catch {
      // Le code du dépôt est un plus : sans lui, le pilote répond quand même.
      return '';
    }
  };

  const prepareStateNote = async (): Promise<string> => {
    if (!deps.masterNote || chat.kind !== 'master') return '';
    try {
      return (await deps.masterNote(chat)) ?? '';
    } catch {
      // Sans l'état, le Master répond quand même (il le relira au prochain message).
      return '';
    }
  };

  // Le compte : relève du pourcentage (cache de 60 s) puis décision, voir plus bas.
  const [prepared, codeNote, stateNote, decided] = await Promise.all([
    prepareAttachments(),
    prepareCodeNote(),
    prepareStateNote(),
    decideFor(profile, null, true),
  ]);
  if (prepared.error) {
    await store.updateMessage(job.id, { status: 'error', error: prepared.error });
    return 'error';
  }
  const instruction = prepared.instruction;

  /** Compte qui répond, avec sa conversation à reprendre (null : repartir de l'historique). */
  let current = profile;
  const key = sessionKey(chat, profile.id, job.model);
  // Session du Master ou d'un chantier devenue trop coûteuse à reprendre : on repart de l'historique.
  let resumeId: string | null = sessionTooCostly(chat, history, key, now()) ? null : (chat.sessions[key] ?? null);
  /** Dernière réponse faite dans cette session : les messages venus après sont joints au prompt (Master). */
  const sinceIndex = chat.kind === 'master' ? lastReplyIndex(chat, history, key) : -1;
  // Note automatique identique à celle déjà envoyée dans cette session : on ne la renvoie pas.
  const noteSlot = `${chat.id}|${key}`;
  const fullNote = normalizeNote([codeNote, stateNote].filter(Boolean).join('\n'));
  const noteUnchanged = (resume: string | null) => {
    const seen = deps.noteMemory?.get(noteSlot);
    return Boolean(resume && fullNote && seen && seen.session === resume && seen.note === fullNote);
  };
  /** Session de la dernière tentative (pour retenir la note envoyée). */
  let lastSession: string | null = null;
  /** Information de bascule faite avant de lancer (null : aucun changement de compte jusqu'ici). */
  let answeredBy: { profile: EngineProfile; notice: string } | null = null;

  // Avant de lancer : changement de compte ou reprise programmée si besoin.
  {
    const first = decided?.decision;
    if (decided && first?.action === 'basculer') {
      const other = readyProfile(first.vers);
      if (other) {
        const notice = switchText(profile, other, decided);
        try {
          await store.updateMessage(job.id, { profile_id: other.id, notice });
          current = other;
          resumeId = null;
          answeredBy = { profile: other, notice };
        } catch {
          // Message illisible pour la base : on reste sur le compte choisi.
        }
      }
    } else if (decided && first?.action === 'programmer') {
      const target = readyProfile(first.compte);
      if (target && (await scheduleFor(profile, first, decided.usedPct))) return await finishScheduled(target, first.a, first.focus === true);
    }
  }

  /**
   * Décision prise PENDANT une tentative (évènement de l'outil ou vérification périodique) : la session du compte actuel
   * est alors arrêtée proprement. Un objet (et non des variables) : elles sont écrites depuis des fonctions appelées plus tard.
   */
  const mid: { to: EngineProfile | null; notice: string; scheduled: { target: EngineProfile; at: Date; focus: boolean } | null } = {
    to: null,
    notice: '',
    scheduled: null,
  };
  /** Bascules faites pendant cette demande (bornées par MAX_MID_SWITCHES). */
  let switches = 0;
  /** Texte écrit par les tentatives précédentes (autres comptes) : gardé si le travail se met en pause. */
  let carried = '';
  const joinText = (...parts: string[]) => parts.filter((p) => p.trim()).join('\n\n');
  /** La réponse est complète : plus de bascule ni de pause. */
  const answered = () => finalText !== null && !finalError;

  /** Date de la dernière mesure comptée, par compte et par fenêtre (hausse des jauges). */
  const observedAt = new Map<string, number>();
  const startedAt = now();
  const observe = (q: QuotaWrite, at: number) => {
    observedAt.set(`${q.profile_id}|${q.window}`, at);
    span.observe(q);
  };
  /** Mesures de la base arrivées pendant la réponse (relevé périodique) : comptées elles aussi dans la consommation. */
  const observeStored = (readings: QuotaReading[], id: string) => {
    for (const r of readings) {
      if (r.profile_id !== id || r.tool !== 'claude') continue;
      const at = Date.parse(r.measured_at);
      if (at > (observedAt.get(`${id}|${r.window}`) ?? startedAt)) observe(r, at);
    }
  };

  const attempt = async (who: EngineProfile, resume: string | null, extra?: string) => {
    launched = true;
    mid.to = null;
    mid.notice = '';
    mid.scheduled = null;
    content = '';
    newBlock = false;
    finalText = null;
    finalError = undefined;
    usage = undefined;
    limitRejected = false;
    lastRejected = null;
    let sessionId = resume;
    let context: number | undefined;
    let compactions = 0;
    const notes = noteUnchanged(resume) ? [NOTE_UNCHANGED] : [codeNote, stateNote];
    // Arrêt interne : il ne veut pas dire « Antoine a annulé » (signal), seulement « on change de compte ».
    const inner = new AbortController();
    const relay = () => inner.abort();
    if (signal.aborted) inner.abort();
    else signal.addEventListener('abort', relay, { once: true });
    let running = true;
    /** Reprise en cours d'écriture : la seule chose qu'on attend à la fin de la tentative. */
    let scheduling: Promise<unknown> = Promise.resolve();
    let checking = false;
    let lastCheckAt = Number.NEGATIVE_INFINITY;
    /** Trop tard pour agir : tentative finie, réponse complète, annulation d'Antoine ou décision déjà prise. */
    const over = () => !running || inner.signal.aborted || answered();
    const act = async (decided: Decided | null) => {
      if (!decided || over()) return;
      let d = decided.decision;
      // Borne atteinte : plus de changement de compte, pause sur celui-ci (ou on continue si aucune remise à zéro connue).
      if (d.action === 'basculer' && switches >= MAX_MID_SWITCHES) d = decided.stay();
      if (d.action === 'basculer') {
        const to = readyProfile(d.vers);
        if (!to || to.id === who.id) return;
        mid.to = to;
        mid.notice = switchText(who, to, decided);
      } else if (d.action === 'programmer') {
        const target = readyProfile(d.compte);
        if (!target) return;
        const writing = scheduleFor(who, d, decided.usedPct);
        scheduling = writing;
        if (!(await writing) || over()) return;
        mid.scheduled = { target, at: d.a, focus: d.focus === true };
      } else {
        return;
      }
      inner.abort();
    };
    const check = (decide: () => Promise<void>) => {
      checking = true;
      // Une vérification ratée ne doit jamais abîmer la réponse : on continue et on réessaiera.
      void decide()
        .catch(() => {})
        .finally(() => {
          checking = false;
        });
    };
    const watchLimit = (q: QuotaWrite) => {
      if (checking || over() || (q.window !== 'five_hour' && q.window !== 'seven_day')) return;
      const known = q.used_pct !== null;
      if (q.used_pct !== null) {
        // Seuil de cette fenêtre : 90 % sur 5 h, 95 % sur la semaine (99 % si elle se remet à zéro dans 24 h).
        const reset = q.resets_at ? Date.parse(q.resets_at) - now() : NaN;
        const limit = switchThreshold(q.window, Number.isFinite(reset) ? reset : null, settingsNow());
        if (limit === null || q.used_pct < limit) return;
      }
      // Évènement sans pourcentage (le cas habituel) : on relit les mesures de la base, où le relevé de 5 minutes met le
      // vrai pourcentage. Au plus une lecture par minute ; on ne s'arrête de surveiller que lorsqu'on a agi.
      if (!known && now() - lastCheckAt < 60_000) return;
      lastCheckAt = now();
      check(async () => await act(await decideFor(who, known ? q : null, !known)));
    };
    // Vérification périodique, indépendante des évènements : le relevé de 5 minutes est enregistré dans la base.
    const tick = () => {
      const quotas = deps.quotas;
      if (!quotas || checking || over()) return;
      check(async () => {
        const readings = await quotas();
        if (over()) return;
        observeStored(readings, who.id);
        const pct = claudeFiveHourPct(readings, who.id, now());
        await act(await decideFor(who, null, pct !== null && pct >= WATCH_REFRESH_FROM_PCT));
      });
    };
    const timer = deps.quotas && who.tool === 'claude' ? setInterval(tick, deps.watchEveryMs ?? WATCH_EVERY_MS) : undefined;
    let r: { error?: string };
    try {
      r = await deps.runTool({
        profile: who,
        model: job.model,
        effort,
        prompt: [
          deps.promptPrefix,
          // API sans session : les messages précédents partent à part (history), seul le dernier ici.
          buildPrompt(
            history,
            api || Boolean(resume),
            resume && who.id === profile.id && sinceIndex >= 0 ? sinceIndex : undefined,
            chat.kind === 'worker',
          ),
          instruction,
          ...notes,
          extra,
        ]
          .filter(Boolean)
          .join('\n\n'),
        // Claude Code : toujours, même à la reprise. Il garde le prompt système du premier appel et ne relit celui-ci
        // qu'après un résumé automatique : sans lui, le Master perdrait son rôle et un chantier ses règles.
        // Antigravity : le contexte est recollé dans le message, donc seulement au début de la conversation.
        systemContext: resume && who.tool !== 'claude' ? null : chat.system_context || null,
        resume,
        history: api ? apiHistory(history) : undefined,
        cwd,
        mode: chat.kind === 'worker' ? 'worker' : 'chat',
        browser: chat.kind === 'master' || chat.kind === 'worker',
        signal: inner.signal,
        onEvent: (e) => {
          if (e.kind === 'session') {
            if (e.id !== sessionId) {
              sessionId = e.id;
              store.saveSession(chat.id, sessionKey(chat, who.id, job.model), e.id).catch(() => {});
            }
          } else if (e.kind === 'context') {
            context = e.tokens;
          } else if (e.kind === 'compaction') {
            compactions++;
          } else if (e.kind === 'break') {
            newBlock = content.length > 0;
            // L'IA passe au travail (outil, réflexion) : tout ce qu'elle a écrit s'affiche tout de suite.
            flush(true);
          } else if (e.kind === 'delta') {
            // Plusieurs blocs de texte (le Master écrit, lit un fichier, puis reprend) : une ligne vide entre eux.
            if (newBlock && e.text) {
              if (!content.endsWith('\n\n')) content += content.endsWith('\n') ? '\n' : '\n\n';
              newBlock = false;
            }
            content += e.text;
            flush();
          } else if (e.kind === 'limit') {
            const quota = quotaFromLimit(who, e);
            if (quota) {
              observe(quota, now());
              store.saveQuota(quota).catch(() => {});
              watchLimit(quota);
            }
            // Le crédit supplémentaire (« overage ») refusé ne bloque pas l'abonnement lui-même.
            if (e.status === 'rejected' && e.window !== 'overage') {
              limitRejected = true;
              if (quota) {
                lastRejected = quota;
                refused.set(who.id, quota);
              }
            }
          } else {
            finalText = e.text;
            finalError = e.error;
            usage = e.usage && context ? { ...e.usage, context_tokens: context } : e.usage;
            if (compactions) usage = { ...usage, compactions };
          }
        },
      });
    } finally {
      running = false;
      clearInterval(timer);
      // Les envois de fin de tentative (bascule, réponse finale) écrivent eux-mêmes le texte : plus d'envoi différé.
      stopTrailing();
      signal.removeEventListener('abort', relay);
      lastSession = who.id === profile.id ? sessionId : null;
    }
    // Pas la vérification entière : un relevé lent ne doit pas retarder la réponse.
    await scheduling;
    if (!finalError && finalText === null && r.error) finalError = r.error;
  };

  /** Une tentative, puis les changements de compte décidés pendant qu'elle tournait. */
  const work = async (who: EngineProfile, resume: string | null, extra?: string) => {
    await attempt(who, resume, extra);
    let from = who;
    while (mid.to && !signal.aborted && !answered()) {
      // Une mesure a montré le compte presque au bout : on continue sur l'autre, avec l'historique et une consigne.
      const to: EngineProfile = mid.to;
      const notice = mid.notice;
      carried = joinText(carried, content);
      await flushing;
      await store.updateMessage(job.id, { profile_id: to.id, notice, content: '', error: null });
      switches++;
      current = to;
      answeredBy = { profile: to, notice };
      await attempt(to, null, continueInstruction(shortProfileLabel(from.label), shortProfileLabel(to.label), carried));
      from = to;
    }
  };

  /** Une pause décidée pendant la tentative : la demande se termine avec tout le texte déjà écrit. */
  const pause = async (target: EngineProfile, at: Date, focus: boolean): Promise<JobOutcome> => {
    content = joinText(carried, content);
    return await finishScheduled(target, at, focus);
  };
  const paused = () => (mid.scheduled && !signal.aborted && !answered() ? mid.scheduled : null);

  /** Le focus retient la demande sur le compte actuel : jamais de compte de secours. */
  const focusHolds = async (rejected: QuotaWrite | null): Promise<boolean> => {
    if (!deps.focus) return false;
    try {
      let readings = (await deps.quotas?.()) ?? [];
      if (rejected) {
        readings = [...readings.filter((r) => !(r.profile_id === rejected.profile_id && r.window === rejected.window)), asReading(rejected)];
      }
      const ids = deps.profiles().filter((p) => p.tool === 'claude' && p.ready).map((p) => p.id);
      return activeClaudeFocus(await deps.focus(), readings, ids, now())?.profileId === current.id;
    } catch {
      return false;
    }
  };

  /**
   * La limite du compte Claude est atteinte : même demande, une seule fois, sur un autre compte Claude prêt.
   * Sans session (l'historique part en transcript) mais avec le même modèle et le même effort.
   * Vrai : le compte de secours a pris la demande (réponse, pause décidée pendant qu'il travaillait, ou annulation).
   * Faux (pas d'autre compte, ou il a échoué aussi) : l'erreur d'origine est alors gardée.
   */
  const failover = async (rejected: QuotaWrite | null): Promise<boolean> => {
    // Mode Urgence : seulement vers un compte prêt et non bloqué ; s'ils le sont tous, c'est une reprise, pas un essai.
    const urgence = urgent();
    let other = pickFallbackProfile(deps.profiles(), current);
    if (urgence) {
      const d = (await decideFor(current, rejected, false))?.decision;
      other = d?.action === 'basculer' ? readyProfile(d.vers) : null;
    }
    if (!other) return false;
    const first = { content, error: finalError, usage, profile: current, answeredBy, carried };
    const notice = failoverNotice(current, other);
    await flushing;
    try {
      await store.updateMessage(job.id, { profile_id: other.id, notice, content: '', error: null });
    } catch {
      return false;
    }
    current = other;
    answeredBy = { profile: other, notice };
    carried = joinText(carried, first.content);
    try {
      // Mode Urgence : la coupure arrive en plein travail, l'autre compte continue au lieu de recommencer.
      await work(other, null, urgence ? continueInstruction(shortProfileLabel(first.profile.label), shortProfileLabel(other.label), carried) : undefined);
    } catch (e) {
      finalError = e instanceof Error ? e.message : String(e);
    }
    if (paused() || signal.aborted || !finalError) return true;
    // L'autre compte n'a pas répondu non plus : retour à l'état d'origine (en mode Urgence, son texte est gardé aussi).
    await flushing;
    content = urgence ? joinText(first.content, content) : first.content;
    carried = first.carried;
    current = first.profile;
    answeredBy = first.answeredBy;
    finalText = null;
    finalError = first.error;
    usage = first.usage;
    await store
      .updateMessage(job.id, { profile_id: current.id, notice: answeredBy?.notice ?? null, content })
      .catch(() => {});
    return false;
  };

  const assumedRefusal = async (who: EngineProfile): Promise<QuotaWrite | null> => {
    if (who.tool !== 'claude' || !deps.quotas) return null;
    try {
      await deps.refreshQuotas?.(who.id);
      const own = (await deps.quotas()).filter((r) => r.profile_id === who.id && r.tool === 'claude' && (r.window === 'five_hour' || r.window === 'seven_day'));
      const fullest = own.sort((a, b) => Number(b.used_pct ?? 0) - Number(a.used_pct ?? 0))[0];
      return fullest
        ? { profile_id: who.id, tool: 'claude', window: fullest.window, label: fullest.label, used_pct: fullest.used_pct, status: 'rejected', resets_at: fullest.resets_at }
        : null;
    } catch {
      return null;
    }
  };

  try {
    await work(current, resumeId);
    if (!paused() && finalError === 'SESSION_INTROUVABLE' && !signal.aborted) {
      // Conversation inconnue de l'outil (autre PC, données effacées) : on repart avec l'historique.
      await work(current, null);
    }
    // Le compte était presque au bout : la session est arrêtée, la reprise est programmée.
    const stop = paused();
    if (stop) return await pause(stop.target, stop.at, stop.focus);
    if (finalError && !signal.aborted && (limitRejected || isClaudeLimitError(finalError))) {
      // Mode Urgence : une limite annoncée sans évènement de refus (mesure en retard, sous 100 %) vaut refus de la jauge la
      // plus remplie, pour programmer une reprise au lieu de déclarer un échec.
      const rejected = lastRejected ?? (urgent() ? await assumedRefusal(current) : null);
      if (rejected && urgent()) refused.set(current.id, rejected);
      // Mode focus : une fenêtre de 5 h pleine ne fait pas changer de compte, la reprise est programmée sur le même.
      if (deps.focus) {
        const fd = await decideFor(current, rejected, false);
        const dd = fd?.decision;
        const ft = dd?.action === 'programmer' && dd.focus ? readyProfile(dd.compte) : null;
        if (dd?.action === 'programmer' && ft && (await scheduleFor(current, dd, fd?.usedPct ?? null))) {
          return await pause(ft, dd.a, true);
        }
      }
      const switched = !(await focusHolds(rejected)) && (await failover(rejected));
      const later = paused();
      if (later) return await pause(later.target, later.at, later.focus);
      if (!switched && finalError) {
        // Pas d'autre compte libre : si la limite revient bientôt, on reprend toute seule plutôt que d'échouer.
        const decided = await decideFor(current, rejected, false);
        const d = decided?.decision;
        const target = d?.action === 'programmer' ? readyProfile(d.compte) : null;
        if (d?.action === 'programmer' && target && (await scheduleFor(current, d, decided?.usedPct ?? null))) {
          return await pause(target, d.a, false);
        }
      }
    }
  } catch (e) {
    finalError = e instanceof Error ? e.message : String(e);
  }

  await flushing;
  if (signal.aborted) {
    await store.updateMessage(job.id, { status: 'cancelled', content: content || '' });
    return 'cancelled';
  }
  // Mode Urgence : après une bascule, le début écrit par l'autre compte reste dans la réponse.
  const before = urgent() ? carried : '';
  if (finalError) {
    await store.updateMessage(job.id, {
      status: 'error',
      content: joinText(before, content),
      error: finalError === 'SESSION_INTROUVABLE' ? 'La conversation n’a pas pu reprendre.' : finalError,
      usage: usageWithQuota(usage),
    });
    return 'error';
  }
  const text = joinText(before, finalReply(content, finalText as string | null));
  await store.updateMessage(job.id, {
    status: 'done',
    content: text || '(réponse vide)',
    error: null,
    usage: usageWithQuota(usage),
    ...(answeredBy ? { profile_id: answeredBy.profile.id, notice: answeredBy.notice } : {}),
  });
  if (deps.noteMemory && fullNote && lastSession) deps.noteMemory.set(noteSlot, { session: lastSession, note: fullNote });
  if (deps.afterReply && chat.kind === 'master' && text) {
    try {
      await deps.afterReply(chat, job, text);
    } catch {
      // Les actions ont leur propre compte rendu (message.actions) : la réponse reste enregistrée quoi qu'il arrive.
    }
  }
  return 'done';
}

/**
 * Texte final d'une réponse. Claude Code ne renvoie dans « result » que le DERNIER bloc de texte : quand l'IA a écrit,
 * utilisé un outil (lecture du dépôt…), puis repris, le début disparaissait de la réponse enregistrée (« message coupé »).
 * On garde donc le texte reçu au fil de l'eau s'il contient la réponse finale ; sinon (outil qui ne diffuse pas, ou texte
 * différent), la réponse finale de l'outil.
 */
export function finalReply(streamed: string, final: string | null): string {
  const f = (final ?? '').trim();
  if (!streamed.trim()) return final ?? '';
  if (!f || streamed.includes(f)) return streamed;
  return final ?? '';
}

/**
 * Clé de la session de l'outil dans chats.sessions. Le Master a une session par modèle : Opus (messages d'Antoine)
 * garde la clé historique (le compte), Sonnet (réactions automatiques) la sienne. Chaque modèle a son propre cache :
 * partager la session obligeait l'autre modèle à réécrire tout le contexte dans son cache à chaque changement.
 */
export function sessionKey(chat: Pick<ChatInfo, 'kind'>, profileId: string, model: string | null | undefined): string {
  return chat.kind === 'master' && model && model !== MASTER_MODEL ? `${profileId}:${model}` : profileId;
}

/** Index (dans history) de la dernière réponse terminée faite avec cette clé de session, ou -1. */
export function lastReplyIndex(chat: Pick<ChatInfo, 'kind'>, history: readonly ChatMessage[], key: string): number {
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m.role === 'assistant' && m.status === 'done' && m.profile_id && sessionKey(chat, m.profile_id, m.model) === key) return i;
  }
  return -1;
}

/**
 * Faut-il repartir sans session, avec le contexte et la fin de la discussion ? Jamais pour une discussion libre.
 * Master : quand le contexte de la dernière réponse de cette session dépasse MASTER_CONTEXT_MAX_TOKENS, ou
 * MASTER_COLD_CONTEXT_MAX_TOKENS si le cache a expiré depuis (reprendre réécrirait tout le contexte au prix fort).
 * Chantier : seulement cache expiré ET contexte au-delà de WORKER_COLD_CONTEXT_MAX_TOKENS (à chaud, le résumé
 * automatique s'occupe de la taille).
 */
export function sessionTooCostly(
  chat: Pick<ChatInfo, 'kind'>,
  history: readonly ChatMessage[],
  key?: string,
  nowMs = Date.now(),
): boolean {
  if (chat.kind !== 'master' && chat.kind !== 'worker') return false;
  const index = key === undefined
    ? history.findLastIndex((m) => m.role === 'assistant' && m.status === 'done' && m.usage)
    : lastReplyIndex(chat, history, key);
  const last = index >= 0 ? history[index] : undefined;
  if (!last) return false;
  const at = Date.parse(last.updated_at || last.created_at);
  const cold = Number.isFinite(at) && nowMs - at > MASTER_CACHE_WARM_MS;
  if (chat.kind === 'worker') {
    // Une pause programmée n'enregistre pas de mesure : on prend la dernière connue de cette session.
    const measured = history
      .slice(0, index + 1)
      .findLast((m) => m.usage?.context_tokens !== undefined && m.profile_id && sessionKey(chat, m.profile_id, m.model) === (key ?? m.profile_id));
    return cold && (measured?.usage?.context_tokens ?? 0) > WORKER_COLD_CONTEXT_MAX_TOKENS;
  }
  const usage = last.usage;
  if (!usage) return false;
  const context = usage.context_tokens;
  if (context === undefined) return (usage.input_tokens ?? 0) > MASTER_SESSION_MAX_TOKENS;
  if (context > MASTER_CONTEXT_MAX_TOKENS) return true;
  return cold && context > MASTER_COLD_CONTEXT_MAX_TOKENS;
}

/** Remplace la note automatique quand elle n'a pas changé depuis le message précédent de la session. */
export const NOTE_UNCHANGED =
  '[Note automatique d’IA Master, ce n’est pas un message d’Antoine] Rien de neuf sur GitHub ni sur les chantiers ' +
  'depuis la note précédente : elle est toujours valable.';

/** Note sans ses durées relatives (« il y a 3 min ») : elles changent à chaque message sans rien apprendre de neuf. */
export function normalizeNote(note: string): string {
  return note.replace(/à l’instant|il y a \d+ (?:min|h|j)|le \d{4}-\d{2}-\d{2}|date inconnue/g, '…').trim();
}
