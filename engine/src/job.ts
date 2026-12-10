// Produire une réponse : préparer le message, lancer l'outil officiel, écrire la réponse au fil de l'eau.
import {
  attachmentsInstruction,
  CLAUDE_SWITCH_SETTINGS,
  type ChatMessage,
  type ClaudeDecision,
  claudeFiveHourPct,
  decideClaudeAccount,
  type EngineProfile,
  MASTER_SESSION_MAX_TOKENS,
  masterEffortFor,
  type QuotaReading,
  resumeNotice,
  safeFileName,
  shortProfileLabel,
  switchNotice,
} from '@ia-master/core';

import type { ToolEvent, Usage } from './events.ts';
import { type QuotaWrite, quotaFromLimit } from './quotas.ts';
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
  /** Contexte du projet ; seulement au début d'une conversation de l'outil. */
  systemContext: string | null;
  resume: string | null;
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
  /** Relève le pourcentage d'un compte Claude juste avant un lancement (cache de 60 s côté moteur). Ne lève pas d'erreur. */
  refreshQuotas?: (profileId: string) => Promise<void>;
  /** Programme une reprise ; renvoie false si elle n'a pas pu l'être (alors on continue comme avant, sans attendre). */
  scheduleResume?: (resume: NewResume) => Promise<boolean>;
  /** Écrit un fichier (par défaut sur le disque ; remplaçable dans les tests). */
  writeFile?: (path: string, data: Uint8Array) => Promise<void>;
  flushEveryMs?: number;
  now?: () => number;
};

const MAX_TRANSCRIPT = 60_000;
/** Dossier, relatif au dossier de travail de l'IA, où le moteur dépose les pièces jointes. */
export const ATTACHMENTS_DIR = 'fichiers-joints';

function withAttachmentNames(m: ChatMessage): string {
  const names = (m.attachments ?? []).map((a) => a.name);
  const text = m.content.trim();
  if (names.length === 0) return text;
  return `${text}${text ? ' ' : ''}[fichiers joints : ${names.join(', ')}]`;
}

export function buildPrompt(history: ChatMessage[], hasSession: boolean): string {
  const lastUser = [...history].reverse().find((m) => m.role === 'user');
  const message = lastUser?.content ?? '';
  if (hasSession || !lastUser) return message;
  const earlier = history
    .slice(0, history.lastIndexOf(lastUser))
    .filter((m) => m.content.trim() || (m.attachments ?? []).length);
  if (earlier.length === 0) return message;
  let transcript = '';
  for (let i = earlier.length - 1; i >= 0; i--) {
    const m = earlier[i];
    const block = `${m.role === 'user' ? 'Antoine' : 'IA'} : ${withAttachmentNames(m)}\n\n`;
    if (transcript.length + block.length > MAX_TRANSCRIPT) break;
    transcript = block + transcript;
  }
  return `Voici le début de notre discussion, pour contexte :\n\n${transcript}---\nNouveau message d’Antoine :\n${message}`;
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
        ? `${profile.label} n’est pas prêt sur ton PC : ${profile.detail ?? 'vérifie le moteur.'}`
        : 'Cette IA n’est pas disponible sur ton PC. Choisis-en une autre.',
    });
    return 'error';
  }

  const chat = await store.loadChat(job.chat_id);
  const history = (await store.loadHistory(job.chat_id)).filter((m) => m.id !== job.id && m.created_at <= job.created_at);
  // Master : Opus effort élevé pour les messages d'Antoine, Sonnet effort moyen pour ses réactions automatiques.
  const effort = chat.kind === 'master' ? masterEffortFor(job.model) : (chat.effort ?? null);
  const cwd = deps.workspace(chat);

  // Pièces jointes du dernier message : déposées dans le dossier de travail pour que l'IA les ouvre.
  let instruction = '';
  const lastUser = [...history].reverse().find((m) => m.role === 'user');
  const attachments = lastUser?.attachments ?? [];
  if (attachments.length) {
    const write =
      deps.writeFile ??
      (async (path: string, data: Uint8Array) => {
        await Deno.mkdir(path.slice(0, path.lastIndexOf('/')), { recursive: true });
        await Deno.writeFile(path, data);
      });
    const files: { localPath: string; name: string; type: string }[] = [];
    for (const [i, a] of attachments.entries()) {
      const localPath = `${ATTACHMENTS_DIR}/${lastUser!.id.slice(0, 8)}-${i + 1}-${safeFileName(a.name)}`;
      try {
        await write(`${cwd}/${localPath}`, await store.downloadAttachment(a.path));
      } catch (e) {
        await store.updateMessage(job.id, {
          status: 'error',
          error: `Impossible de récupérer « ${a.name} » : ${e instanceof Error ? e.message : e}`,
        });
        return 'error';
      }
      files.push({ localPath, name: a.name, type: a.type });
    }
    instruction = attachmentsInstruction(files);
  }

  // Pilotage : le code du dépôt (si GitHub est connecté) et l'activité récente, mis à jour avant chaque réponse.
  let codeNote = '';
  if (deps.pilotCode && (chat.kind === 'pilot' || chat.kind === 'master')) {
    try {
      codeNote = (await deps.pilotCode(chat, profile, cwd)) ?? '';
    } catch {
      // Le code du dépôt est un plus : sans lui, le pilote répond quand même.
    }
  }
  let stateNote = '';
  if (deps.masterNote && chat.kind === 'master') {
    try {
      stateNote = (await deps.masterNote(chat)) ?? '';
    } catch {
      // Sans l'état, le Master répond quand même (il le relira au prochain message).
    }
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

  const flush = (force = false) => {
    if (content === flushed) return;
    if (!force && now() - lastFlush < flushEvery) return;
    lastFlush = now();
    flushed = content;
    const snapshot = content;
    flushing = flushing.then(() => store.updateMessage(job.id, { content: snapshot })).catch(() => {});
  };

  // --- Bascule anticipée entre comptes Claude -------------------------------------------------------------------------

  /** Dernière limite « rejected » vue pendant la tentative en cours (sert à décider d'une reprise programmée). */
  let lastRejected: QuotaWrite | null = null;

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
  ): Promise<{ decision: ClaudeDecision; usedPct: number | null } | null> => {
    if (!deps.quotas || who.tool !== 'claude') return null;
    try {
      if (refresh) await deps.refreshQuotas?.(who.id);
      let readings = await deps.quotas();
      if (live) {
        readings = readings.filter((r) => !(r.profile_id === live.profile_id && r.window === live.window));
        readings.push(asReading(live));
      }
      const ids = deps.profiles().filter((p) => p.tool === 'claude' && p.ready).map((p) => p.id);
      return {
        decision: decideClaudeAccount(readings, ids, who.id, now(), CLAUDE_SWITCH_SETTINGS),
        usedPct: claudeFiveHourPct(readings, who.id, now()),
      };
    } catch {
      return null;
    }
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
        raison: `${shortProfileLabel(from.label)} presque au bout${pct} : reprise sur ${shortProfileLabel(target.label)} à la remise à zéro`,
      });
    } catch {
      return false;
    }
  };

  /** Termine la demande sans réponse : la reprise est programmée, le message le dit. */
  const finishScheduled = async (target: EngineProfile, at: Date): Promise<JobOutcome> => {
    await flushing;
    const text = resumeNotice(shortProfileLabel(target.label), at);
    await store.updateMessage(job.id, {
      status: 'done',
      content: content ? `${content}\n\n${text}` : text,
      notice: text,
      error: null,
      usage: null,
    });
    return 'scheduled';
  };

  /** Compte qui répond, avec sa conversation à reprendre (null : repartir de l'historique). */
  let current = profile;
  // Session du Master devenue trop grosse : on repart de l'historique.
  let resumeId: string | null = masterSessionTooBig(chat, history) ? null : (chat.sessions[profile.id] ?? null);
  /** Information de bascule faite avant de lancer (null : aucun changement de compte jusqu'ici). */
  let answeredBy: { profile: EngineProfile; notice: string } | null = null;

  // Avant de lancer : relève du pourcentage (cache de 60 s), puis changement de compte ou reprise programmée si besoin.
  {
    const decided = await decideFor(profile, null, true);
    const first = decided?.decision;
    if (decided && first?.action === 'basculer') {
      const other = readyProfile(first.vers);
      if (other) {
        const notice = switchNotice(shortProfileLabel(profile.label), shortProfileLabel(other.label), decided.usedPct);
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
      if (target && (await scheduleFor(profile, first, decided.usedPct))) return await finishScheduled(target, first.a);
    }
  }

  /**
   * Décisions prises PENDANT la réponse (une mesure arrive) : la session du compte actuel est alors arrêtée proprement.
   * Un objet (et non des variables) : elles sont écrites depuis des fonctions appelées plus tard.
   */
  const mid: { to: EngineProfile | null; notice: string; scheduled: { target: EngineProfile; at: Date } | null; once: boolean } = {
    to: null,
    notice: '',
    scheduled: null,
    once: false,
  };

  const attempt = async (who: EngineProfile, resume: string | null, o: { watch?: boolean; extra?: string } = {}) => {
    content = '';
    newBlock = false;
    finalText = null;
    finalError = undefined;
    usage = undefined;
    limitRejected = false;
    lastRejected = null;
    let sessionId = resume;
    // Arrêt interne : il ne veut pas dire « Antoine a annulé » (signal), seulement « on change de compte ».
    const inner = new AbortController();
    const relay = () => inner.abort();
    if (signal.aborted) inner.abort();
    else signal.addEventListener('abort', relay, { once: true });
    let running = true;
    let deciding: Promise<void> = Promise.resolve();
    let checking = false;
    let lastCheckAt = Number.NEGATIVE_INFINITY;
    const watchLimit = (q: QuotaWrite) => {
      if (!o.watch || mid.once || checking || q.window !== 'five_hour') return;
      const known = q.used_pct !== null;
      if (q.used_pct !== null && q.used_pct < CLAUDE_SWITCH_SETTINGS.switchAtUsedPct) return;
      // Évènement sans pourcentage (le cas habituel) : on relit les mesures de la base, où le relevé de 5 minutes met le
      // vrai pourcentage. Au plus une lecture par minute ; on ne s'arrête de surveiller que lorsqu'on a agi.
      if (!known && now() - lastCheckAt < 60_000) return;
      lastCheckAt = now();
      checking = true;
      deciding = decideFor(who, known ? q : null, !known)
        .then(async (decided) => {
          if (!decided || !running || inner.signal.aborted) return;
          const d = decided.decision;
          if (d.action === 'basculer') {
            const to = readyProfile(d.vers);
            if (!to) return;
            mid.to = to;
            mid.notice = switchNotice(shortProfileLabel(who.label), shortProfileLabel(to.label), decided.usedPct);
          } else if (d.action === 'programmer') {
            const target = readyProfile(d.compte);
            if (!target || !(await scheduleFor(who, d, decided.usedPct)) || !running) return;
            mid.scheduled = { target, at: d.a };
          } else {
            return;
          }
          mid.once = true;
          inner.abort();
        })
        .finally(() => {
          checking = false;
        });
    };
    let r: { error?: string };
    try {
      r = await deps.runTool({
        profile: who,
        model: job.model,
        effort,
        prompt: [deps.promptPrefix, buildPrompt(history, Boolean(resume)), instruction, codeNote, stateNote, o.extra]
          .filter(Boolean)
          .join('\n\n'),
        systemContext: resume ? null : chat.system_context || null,
        resume,
        cwd,
        mode: chat.kind === 'worker' ? 'worker' : 'chat',
        browser: chat.kind === 'master' || chat.kind === 'worker',
        signal: inner.signal,
        onEvent: (e) => {
          if (e.kind === 'session') {
            if (e.id !== sessionId) {
              sessionId = e.id;
              store.saveSession(chat.id, who.id, e.id).catch(() => {});
            }
          } else if (e.kind === 'break') {
            newBlock = content.length > 0;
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
              store.saveQuota(quota).catch(() => {});
              watchLimit(quota);
            }
            // Le crédit supplémentaire (« overage ») refusé ne bloque pas l'abonnement lui-même.
            if (e.status === 'rejected' && e.window !== 'overage') {
              limitRejected = true;
              if (quota) lastRejected = quota;
            }
          } else {
            finalText = e.text;
            finalError = e.error;
            usage = e.usage;
          }
        },
      });
    } finally {
      running = false;
      signal.removeEventListener('abort', relay);
    }
    await deciding;
    if (!finalError && finalText === null && r.error) finalError = r.error;
  };

  /**
   * La limite du compte Claude est atteinte : même demande, une seule fois, sur un autre compte Claude prêt.
   * Sans session (l'historique part en transcript) mais avec le même modèle et le même effort.
   * Renvoie le compte qui a répondu, ou null (pas d'autre compte, ou il a échoué aussi) : l'erreur d'origine est alors gardée.
   */
  const failover = async (): Promise<{ profile: EngineProfile; notice: string } | null> => {
    const other = pickFallbackProfile(deps.profiles(), current);
    if (!other) return null;
    const first = { content, error: finalError, usage };
    const notice = failoverNotice(current, other);
    await flushing;
    try {
      await store.updateMessage(job.id, { profile_id: other.id, notice, content: '', error: null });
    } catch {
      return null;
    }
    try {
      await attempt(other, null);
    } catch (e) {
      finalError = e instanceof Error ? e.message : String(e);
    }
    if (signal.aborted) return { profile: other, notice };
    if (!finalError) return { profile: other, notice };
    // L'autre compte n'a pas répondu non plus : retour à l'état d'origine.
    await flushing;
    content = first.content;
    finalText = null;
    finalError = first.error;
    usage = first.usage;
    await store
      .updateMessage(job.id, { profile_id: current.id, notice: answeredBy?.notice ?? null, content: first.content })
      .catch(() => {});
    return null;
  };

  try {
    await attempt(current, resumeId, { watch: true });
    if (mid.scheduled && !signal.aborted) {
      // Le compte était presque au bout et sa limite revient bientôt : la session est arrêtée, la reprise est programmée.
      return await finishScheduled(mid.scheduled.target, mid.scheduled.at);
    }
    if (mid.to && !signal.aborted) {
      // Une mesure est arrivée pendant la réponse : on continue sur l'autre compte, avec l'historique et une consigne.
      const from = current;
      const to = mid.to;
      const partial = content;
      await flushing;
      await store.updateMessage(job.id, { profile_id: to.id, notice: mid.notice, content: '', error: null });
      current = to;
      answeredBy = { profile: to, notice: mid.notice };
      await attempt(to, null, { extra: continueInstruction(shortProfileLabel(from.label), shortProfileLabel(to.label), partial) });
    } else if (finalError === 'SESSION_INTROUVABLE' && !signal.aborted) {
      // Conversation inconnue de l'outil (autre PC, données effacées) : on repart avec l'historique.
      await attempt(current, null);
    }
    if (finalError && !signal.aborted && (limitRejected || isClaudeLimitError(finalError))) {
      const rejected = lastRejected;
      const switched = await failover();
      if (switched) {
        answeredBy = switched;
      } else if (finalError) {
        // Pas d'autre compte libre : si la limite revient bientôt, on reprend toute seule plutôt que d'échouer.
        const decided = await decideFor(current, rejected, false);
        const d = decided?.decision;
        const target = d?.action === 'programmer' ? readyProfile(d.compte) : null;
        if (d?.action === 'programmer' && target && (await scheduleFor(current, d, decided?.usedPct ?? null))) {
          return await finishScheduled(target, d.a);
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
  if (finalError) {
    await store.updateMessage(job.id, {
      status: 'error',
      content,
      error: finalError === 'SESSION_INTROUVABLE' ? 'La conversation n’a pas pu reprendre.' : finalError,
      usage: usage ?? null,
    });
    return 'error';
  }
  const text = finalReply(content, finalText as string | null);
  await store.updateMessage(job.id, {
    status: 'done',
    content: text || '(réponse vide)',
    error: null,
    usage: usage ?? null,
    ...(answeredBy ? { profile_id: answeredBy.profile.id, notice: answeredBy.notice } : {}),
  });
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
 * La session du Master a trop grossi : la dernière réponse a relu plus de MASTER_SESSION_MAX_TOKENS jetons (tout
 * l'historique et les fichiers déjà ouverts, à chaque message). On repart sans session : le contexte du projet et la fin
 * de la discussion suffisent, et chaque message coûte de nouveau peu.
 */
export function masterSessionTooBig(chat: Pick<ChatInfo, 'kind'>, history: readonly ChatMessage[]): boolean {
  if (chat.kind !== 'master') return false;
  const last = [...history].reverse().find((m) => m.role === 'assistant' && m.status === 'done' && m.usage);
  return (last?.usage?.input_tokens ?? 0) > MASTER_SESSION_MAX_TOKENS;
}
