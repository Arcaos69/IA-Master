// « Hello » du matin (mode serveur) : du lundi au vendredi à 06:00, heure de Paris, le moteur dit « hello »
// à chaque compte Claude prêt (Claude Haiku, le moins coûteux). Le but est de démarrer la fenêtre de 5 h
// des comptes avant que la journée commence. Rien n'est écrit dans les discussions : seules les limites
// lues dans la réponse sont enregistrées (quota_readings).
import type { EngineProfile } from '@ia-master/core';

import { dataDir, join, workspaceDir } from './config.ts';
import type { ToolRunner } from './job.ts';
import { type QuotaWrite, quotaFromLimit } from './quotas.ts';

const TIMEZONE = 'Europe/Paris';
const HELLO_MESSAGE = 'hello';
const HELLO_MODEL = 'haiku';
/** Heure d'envoi (06:00) et fin de la plage : au-delà de 06:30, le « hello » du jour est abandonné. */
const START_MINUTES = 6 * 60;
const END_MINUTES = 6 * 60 + 30;
const CHECK_EVERY_MS = 60_000;
const HELLO_TIMEOUT_MS = 2 * 60_000;

const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
const parisFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: TIMEZONE,
  weekday: 'short',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Jour (AAAA-MM-JJ), jour de la semaine (1 = lundi … 7 = dimanche) et minutes depuis minuit, à Paris (heure d'été comprise). */
export function parisTime(now: Date): { day: string; weekday: number; minutes: number } {
  const p: Record<string, string> = {};
  for (const part of parisFormat.formatToParts(now)) p[part.type] = part.value;
  return {
    day: `${p.year}-${p.month}-${p.day}`,
    weekday: WEEKDAYS[p.weekday] ?? 0,
    minutes: Number(p.hour) * 60 + Number(p.minute),
  };
}

/**
 * Faut-il envoyer le « hello » maintenant ? Oui du lundi au vendredi entre 06:00 et 06:30 (heure de Paris),
 * si rien n'a déjà été envoyé ce jour-là (lastSentDay = jour AAAA-MM-JJ du dernier envoi, ou null).
 * Pas de rattrapage : un serveur qui démarre après 06:30 n'envoie rien avant le lendemain.
 */
export function shouldSendHello(now: Date, lastSentDay: string | null): boolean {
  const t = parisTime(now);
  if (t.weekday < 1 || t.weekday > 5) return false;
  if (t.minutes < START_MINUTES || t.minutes > END_MINUTES) return false;
  return lastSentDay !== t.day;
}

// ---------------------------------------------------------------------------
// Date du dernier envoi, gardée sur le disque (survit au redémarrage du serveur)
// ---------------------------------------------------------------------------

export type HelloState = {
  load: () => string | null;
  save: (day: string) => void;
};

/**
 * Fichier d'état à part (et non moteur.json : la session IA Master y est réécrite à chaque
 * renouvellement de jeton, ce qui effacerait un champ ajouté ailleurs).
 */
export function fileHelloState(path: string = join(dataDir(), 'hello.json')): HelloState {
  return {
    load() {
      try {
        const day = JSON.parse(Deno.readTextFileSync(path)).lastSentDay;
        return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
      } catch {
        return null;
      }
    },
    save(day) {
      Deno.mkdirSync(dataDir(), { recursive: true });
      const tmp = `${path}.tmp`;
      Deno.writeTextFileSync(tmp, JSON.stringify({ lastSentDay: day }));
      Deno.renameSync(tmp, path);
    },
  };
}

// ---------------------------------------------------------------------------
// Envoi
// ---------------------------------------------------------------------------

export type HelloDeps = {
  profiles: () => EngineProfile[];
  runTool: ToolRunner;
  saveQuota: (q: QuotaWrite) => Promise<void>;
  log: (msg: string) => void;
  /** Dossier de travail du « hello » (par défaut un espace dédié, sans lien avec un projet). */
  cwd?: string;
  timeoutMs?: number;
};

/** Dit « hello » à chaque compte Claude prêt, l'un après l'autre. Ne lève jamais d'erreur. */
export async function sendHello(deps: HelloDeps): Promise<{ sent: string[]; failed: string[] }> {
  const sent: string[] = [];
  const failed: string[] = [];
  for (const profile of deps.profiles().filter((p) => p.tool === 'claude' && p.ready)) {
    const signal = AbortSignal.timeout(deps.timeoutMs ?? HELLO_TIMEOUT_MS);
    let error: string | undefined;
    let answered = false;
    const saves: Promise<void>[] = [];
    try {
      const r = await deps.runTool({
        profile,
        model: HELLO_MODEL,
        effort: null,
        prompt: HELLO_MESSAGE,
        systemContext: null,
        resume: null,
        cwd: deps.cwd ?? workspaceDir('hello'),
        signal,
        onEvent: (e) => {
          if (e.kind === 'limit') {
            const q = quotaFromLimit(profile, e);
            if (q) saves.push(deps.saveQuota(q).catch((err) => deps.log(`Quota non enregistré : ${err instanceof Error ? err.message : err}`)));
          } else if (e.kind === 'final') {
            if (e.error) error = e.error;
            else answered = true;
          }
        },
      });
      error ??= r.error;
      if (signal.aborted && !answered) error ??= 'pas de réponse en 2 minutes';
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    await Promise.all(saves);
    if (error) {
      failed.push(profile.id);
      deps.log(`✗ Hello à ${profile.label} : ${error.slice(0, 200)}`);
    } else {
      sent.push(profile.id);
      deps.log(`✓ Hello envoyé à ${profile.label}.`);
    }
  }
  return { sent, failed };
}

/**
 * Une vérification : si c'est l'heure, note le jour d'abord (jamais deux envois le même jour, même si le
 * serveur redémarre pendant l'envoi) puis envoie. Renvoie vrai si un envoi a eu lieu.
 */
export async function helloTick(deps: HelloDeps, state: HelloState, now: Date = new Date()): Promise<boolean> {
  if (!shouldSendHello(now, state.load())) return false;
  state.save(parisTime(now).day);
  deps.log('Hello du matin : démarrage des fenêtres de 5 h des comptes Claude.');
  await sendHello(deps);
  return true;
}

/** Vérifie chaque minute (et tout de suite au démarrage : un redémarrage à 06:10 envoie encore le « hello »). */
export function startHello(deps: HelloDeps, state: HelloState = fileHelloState()): { stop: () => void } {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await helloTick(deps, state);
    } catch (e) {
      deps.log(`Hello du matin : ${e instanceof Error ? e.message : e}`);
    } finally {
      busy = false;
    }
  };
  tick();
  const timer = setInterval(tick, CHECK_EVERY_MS);
  return { stop: () => clearInterval(timer) };
}
