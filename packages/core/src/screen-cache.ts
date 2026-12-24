/**
 * Dernières données affichées : en mémoire pour qu'un écran rouvert s'affiche tout de suite et, pour les clés de
 * `SCREEN_CACHE_RULES`, sur l'appareil pour que ce soit encore vrai après une fermeture complète de l'app.
 */

import { storedChatSnapshot } from './chat.ts';

/** Le stockage de l'appareil (`localStorage`, fourni par expo-sqlite sur téléphone). */
export type ScreenCacheStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export type ScreenCacheRule = {
  /** Clé exacte, ou début de clé quand elle finit par « : ». */
  key: string;
  /** Au-delà, la donnée gardée sur l'appareil n'est plus montrée (elle tromperait). */
  maxAgeMs?: number;
  /** Ce qui a le droit d'être écrit sur l'appareil. */
  keep?: (value: unknown) => unknown;
  /**
   * Part à part : au plus `entries` données (les plus récentes) et `chars` caractères, comptés hors du plafond général.
   * Elles ne chassent donc pas les autres, et partent les premières si le stockage est plein.
   */
  share?: { entries: number; chars: number };
};

/** Une discussion sans son contexte pour l'IA ni ses identifiants de session : les écrans n'en ont pas besoin. */
function bareChat(chat: unknown): unknown {
  return chat && typeof chat === 'object' ? { ...chat, system_context: '', sessions: {} } : chat;
}

/**
 * Liste fermée de ce qui est gardé sur l'appareil : jamais de jeton, de secret, d'URL signée ni de pièce jointe. Une
 * clé absente d'ici reste en mémoire seulement ; c'est le cas de « engines », pour qu'un moteur ne soit jamais dit en
 * ligne ou hors ligne d'après une ancienne lecture.
 */
export const SCREEN_CACHE_RULES: readonly ScreenCacheRule[] = [
  { key: 'projects' },
  { key: 'project:' },
  { key: 'tasks:' },
  { key: 'notes:' },
  { key: 'chats', keep: (v) => (Array.isArray(v) ? v.map(bareChat) : null) },
  { key: 'master:', keep: bareChat },
  {
    key: 'chantier:',
    keep: (v) => (v && typeof v === 'object' ? { ...v, chat: bareChat((v as { chat?: unknown }).chat) } : null),
  },
  { key: 'historique:' },
  { key: 'review' },
  { key: 'active-chantiers', maxAgeMs: 5 * 60_000 },
  { key: 'activity' },
  { key: 'ci:', maxAgeMs: 60 * 60_000 },
  { key: 'quotas' },
  { key: 'resumes' },
  { key: 'usage' },
  { key: 'ai-choice' },
  // Les derniers messages des discussions récemment ouvertes.
  { key: 'discussion:', keep: storedChatSnapshot, share: { entries: 8, chars: 400_000 } },
];

/** À augmenter dès que la forme d'une donnée gardée change : l'ancien contenu est alors jeté. */
export const SCREEN_CACHE_FORMAT = 2;
export const SCREEN_CACHE_STORAGE_KEY = 'ia-master.ecrans';
/** En caractères. Le stockage du navigateur en offre environ 5 millions, partagés avec la session. */
const MAX_CHARS = 1_000_000;
const WRITE_DELAY_MS = 1_000;

export type ScreenCacheOptions = {
  storage?: ScreenCacheStorage | null;
  rules?: readonly ScreenCacheRule[];
  maxChars?: number;
  now?: () => number;
};

type Entry = { value: unknown; at: number };

export function createScreenCache(options: ScreenCacheOptions = {}) {
  const { storage = null, rules = SCREEN_CACHE_RULES, maxChars = MAX_CHARS, now = Date.now } = options;
  const entries = new Map<string, Entry>();
  let owner: string | null = null;
  // Avance à chaque changement de compte : une lecture lancée avant n'écrit plus rien.
  let epoch = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Dernière donnée « à part » reçue, telle qu'elle serait écrite.
  let lastShared: { key: string; json: string } | null = null;

  const ruleOf = (key: string) => rules.find((r) => (r.key.endsWith(':') ? key.startsWith(r.key) : key === r.key));

  const forget = () => {
    try {
      storage?.removeItem(SCREEN_CACHE_STORAGE_KEY);
    } catch {
      // Stockage inaccessible : rien à effacer de plus.
    }
  };

  const cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  /** Écrit tout de suite ce qui attendait. Les plus anciennes données partent d'abord si la place manque. */
  const flush = () => {
    if (timer === null) return;
    cancel();
    if (!storage || owner === null) return;
    let parts: string[] = [];
    let size = 0;
    // Plafond général atteint : plus aucune donnée générale, pour que les plus anciennes partent d'abord.
    let full = false;
    const used = new Map<ScreenCacheRule, { entries: number; chars: number }>();
    // Les parts à part en dernier : quand le stockage est plein, c'est la fin de la liste qui part.
    const sorted = [...entries].sort(
      (a, b) => Number(!!ruleOf(a[0])?.share) - Number(!!ruleOf(b[0])?.share) || b[1].at - a[1].at,
    );
    for (const [key, { value, at }] of sorted) {
      const rule = ruleOf(key);
      if (!rule) continue;
      const taken = used.get(rule) ?? { entries: 0, chars: 0 };
      if (rule.share ? taken.entries >= rule.share.entries : full) continue;
      try {
        const kept = rule.keep ? rule.keep(value) : value;
        if (kept === null || kept === undefined) continue;
        const part = JSON.stringify([key, at, kept]);
        if (rule.share) {
          if (taken.chars + part.length > rule.share.chars) continue;
          used.set(rule, { entries: taken.entries + 1, chars: taken.chars + part.length });
        } else {
          // Une donnée énorme ne chasse pas toutes les autres.
          if (part.length > maxChars / 2) continue;
          if (size + part.length > maxChars) {
            full = true;
            continue;
          }
          size += part.length;
        }
        parts.push(part);
      } catch {
        // Donnée impossible à écrire : elle reste en mémoire.
      }
    }
    const head = `{"format":${SCREEN_CACHE_FORMAT},"owner":${JSON.stringify(owner)},"entries":[`;
    while (parts.length > 0) {
      try {
        storage.setItem(SCREEN_CACHE_STORAGE_KEY, `${head}${parts.join(',')}]}`);
        return;
      } catch {
        // Stockage plein : on réessaie avec la moitié la plus récente.
        parts = parts.slice(0, Math.floor(parts.length / 2));
      }
    }
    forget();
  };

  /** Relit ce que ce compte avait laissé. Autre compte, ancien format ou contenu abîmé : effacé. */
  const restore = (account: string) => {
    try {
      const raw = storage?.getItem(SCREEN_CACHE_STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved?.format !== SCREEN_CACHE_FORMAT || saved.owner !== account || !Array.isArray(saved.entries)) {
        forget();
        return;
      }
      for (const item of saved.entries) {
        if (!Array.isArray(item)) continue;
        const [key, at, value] = item;
        if (typeof key !== 'string' || typeof at !== 'number' || value === null || value === undefined) continue;
        const rule = ruleOf(key);
        if (!rule || (rule.maxAgeMs !== undefined && now() - at > rule.maxAgeMs)) continue;
        entries.set(key, { value, at });
      }
    } catch {
      forget();
    }
  };

  return {
    get<T>(key: string): T | null {
      return (entries.get(key)?.value as T | undefined) ?? null;
    },
    /** À prendre au départ d'une lecture, à rendre à `set` à son arrivée. */
    ticket(): number {
      return epoch;
    },
    set(key: string, value: unknown, ticket: number): void {
      if (ticket !== epoch || owner === null) return;
      entries.set(key, { value, at: now() });
      const rule = ruleOf(key);
      if (!storage || !rule) return;
      // Une réponse qui s'écrit change la discussion affichée, pas ce qui en est gardé : rien à réécrire.
      if (rule.share) {
        const json = JSON.stringify(rule.keep ? rule.keep(value) : value) ?? '';
        if (lastShared?.key === key && lastShared.json === json) return;
        lastShared = { key, json };
      }
      // Écritures groupées, hors du moment où l'écran se dessine.
      if (timer === null) timer = setTimeout(flush, WRITE_DELAY_MS);
    },
    /** Compte connecté (null : personne). Tout ce qui appartenait à un autre compte est effacé. */
    setOwner(next: string | null): void {
      // Personne au lancement (session expirée ou retirée) : ce qui restait sur l'appareil part aussi.
      if (next === null) forget();
      if (next === owner) return;
      cancel();
      owner = next;
      epoch += 1;
      lastShared = null;
      entries.clear();
      if (next !== null) restore(next);
    },
    flush,
  };
}
