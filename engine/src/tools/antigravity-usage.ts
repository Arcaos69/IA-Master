// Quotas de l'abonnement Google vus par Antigravity CLI : « agy usage --json ».
// Doc : https://antigravity.google/docs/cli/commands/usage (vérifiée le 09/12/2026) : « une ligne par limite :
// le groupe de modèles, ce qu'il reste (en pourcentage ou en nombre) et l'heure de remise à zéro ».
// Le format JSON exact n'est PAS documenté : ce lecteur est volontairement tolérant. Il cherche des objets
// qui ressemblent à une ligne (un groupe de modèles, une fenêtre de 5 h ou de semaine, un reste ou un
// utilisé, une remise à zéro) et ne renvoie que ce qu'il comprend. S'il ne reconnaît rien : une liste vide.
import { limitResetsAt } from '../events.ts';

/** Une limite de l'abonnement Google : prête à être enregistrée dans quota_readings. */
export type GeminiLimit = {
  /** Clé de la fenêtre : « gemini:<groupe>:5h » ou « gemini:<groupe>:week ». */
  window: string;
  /** Libellé lisible : « Gemini Pro · semaine ». */
  label: string;
  usedPct: number | null;
  resetsAt: string | null;
};

export function antigravityUsageArgs(): string[] {
  return ['usage', '--json'];
}

type Row = Record<string, unknown>;

const isObject = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const norm = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, '');

// ---------------------------------------------------------------------------
// Lecture du JSON : un document, des lignes JSON, ou du JSON entouré de texte.
// ---------------------------------------------------------------------------

function jsonValues(output: string): unknown[] {
  const text = output.trim();
  if (!text) return [];
  try {
    return [JSON.parse(text)];
  } catch {
    // pas un seul document : on essaie ligne par ligne, puis le premier bloc entre accolades.
  }
  const lines: unknown[] = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('{') && !t.startsWith('[')) continue;
    try {
      lines.push(JSON.parse(t));
    } catch {
      // ligne ignorée
    }
  }
  if (lines.length > 0) return lines;
  const start = text.search(/[{[]/);
  const end = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
  if (start < 0 || end <= start) return [];
  try {
    return [JSON.parse(text.slice(start, end + 1))];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Fenêtres : 5 heures, semaine, jour.
// ---------------------------------------------------------------------------

type Period = { slug: string; label: string };

function periodOf(raw: string): Period | null {
  const t = raw.toLowerCase().replace(/[_-]+/g, ' ');
  if (/(?<![\d.])(5|five)\s*(h|hr|hrs|hour|hours|heure|heures)\b/.test(t) || /\bfivehour/.test(raw.toLowerCase())) {
    return { slug: '5h', label: '5 heures' };
  }
  if (/\b(week|weekly|weeks|semaine|hebdo\w*)\b/.test(t) || /\b(7\s*(d|day|days|j|jour|jours)|seven\s*day)\b/.test(t)) {
    return { slug: 'week', label: 'semaine' };
  }
  if (/\b(daily|day|24\s*h|24\s*hours|jour|journalier|quotidien)\b/.test(t)) return { slug: 'day', label: 'jour' };
  return null;
}

const GROUP_KEYS = ['group', 'modelgroup', 'modelgroupname', 'groupname', 'models', 'model', 'modelname', 'modelid', 'family', 'name', 'displayname', 'title', 'label'];
const PERIOD_KEYS = ['window', 'period', 'limittype', 'limitwindow', 'limit', 'type', 'interval', 'kind', 'duration', 'scope', 'timeframe', 'cadence', 'resettype'];

/** Valeur texte d'une des clés demandées (dans l'ordre de la liste), ou undefined. */
function textOf(o: Row, keys: string[]): string | undefined {
  const byKey = new Map(Object.entries(o).map(([k, v]) => [norm(k), v]));
  for (const key of keys) {
    const v = byKey.get(key);
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (Array.isArray(v)) {
      const names = v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim());
      if (names.length > 0) return names.join(', ');
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Part utilisée : pourcentage, fraction, ou comptes (utilisé / reste / total).
// ---------------------------------------------------------------------------

const USED_PERCENT = ['usedpercent', 'usedpercentage', 'percentused', 'percentageused', 'usedpct', 'pctused', 'usagepercent', 'usagepercentage'];
const USED_FRACTION = ['utilization', 'usedfraction', 'usedratio', 'usageratio', 'usagefraction'];
const REMAINING_PERCENT = ['remainingpercent', 'remainingpercentage', 'percentremaining', 'percentageremaining', 'remainingpct', 'pctremaining', 'percentleft', 'leftpercent'];
const REMAINING_FRACTION = ['remainingfraction', 'remainingratio', 'fractionremaining', 'fractionleft'];
const COUNT_USED = ['used', 'usedcount', 'consumed', 'requestsused', 'count'];
const COUNT_REMAINING = ['remaining', 'remainingcount', 'left', 'requestsremaining', 'available'];
const COUNT_TOTAL = ['limit', 'total', 'max', 'maxrequests', 'quota', 'cap', 'allowance', 'limitcount', 'requestlimit'];

/** Un nombre, ou un texte « 62 » / « 62 % » ; withPercentSign dit si le texte portait « % ». */
function numberOf(v: unknown): { n: number; percentSign: boolean } | null {
  if (typeof v === 'number' && Number.isFinite(v)) return { n: v, percentSign: false };
  if (typeof v === 'string') {
    const m = v.trim().match(/^(-?\d+(?:[.,]\d+)?)\s*(%?)$/);
    if (m) return { n: Number(m[1].replace(',', '.')), percentSign: m[2] === '%' };
  }
  return null;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

function usedPercent(o: Row): number | null {
  const byKey = new Map(Object.entries(o).map(([k, v]) => [norm(k), v]));
  const first = (keys: string[]) => {
    for (const k of keys) {
      const v = numberOf(byKey.get(k));
      if (v) return v;
    }
    return null;
  };
  const inRange = (n: number, max: number) => (n >= 0 && n <= max ? n : null);

  let v = first(USED_PERCENT);
  if (v) {
    const n = inRange(v.n, 100);
    if (n !== null) return round1(n);
  }
  v = first(USED_FRACTION);
  if (v) {
    const n = inRange(v.n, 1);
    if (n !== null) return round1(n * 100);
  }
  v = first(REMAINING_PERCENT);
  if (v) {
    const n = inRange(v.n, 100);
    if (n !== null) return round1(100 - n);
  }
  v = first(REMAINING_FRACTION);
  if (v) {
    const n = inRange(v.n, 1);
    if (n !== null) return round1(100 - n * 100);
  }
  // « remaining: "88%" », « used: "12%" », ou un nombre nu avec « unit: "percent" » : un pourcentage.
  const remaining = first(COUNT_REMAINING);
  const used = first(COUNT_USED);
  const unit = String(byKey.get('unit') ?? byKey.get('units') ?? '').toLowerCase();
  const isPercent = (x: { n: number; percentSign: boolean } | null) => !!x && (x.percentSign || /percent|%/.test(unit));
  if (used && isPercent(used)) {
    const n = inRange(used.n, 100);
    if (n !== null) return round1(n);
  }
  if (remaining && isPercent(remaining)) {
    const n = inRange(remaining.n, 100);
    if (n !== null) return round1(100 - n);
  }
  // Comptes : il faut deux des trois (utilisé, reste, total), sinon on ne devine pas.
  const total = first(COUNT_TOTAL);
  const count = (x: { n: number; percentSign: boolean } | null) => (x && !x.percentSign && x.n >= 0 ? x.n : null);
  const u = count(used);
  const r = count(remaining);
  const t = count(total);
  let ratio: number | null = null;
  if (u !== null && t !== null && t > 0) ratio = u / t;
  else if (r !== null && t !== null && t > 0) ratio = 1 - r / t;
  else if (u !== null && r !== null && u + r > 0) ratio = u / (u + r);
  return ratio === null ? null : round1(Math.min(Math.max(ratio, 0), 1) * 100);
}

// ---------------------------------------------------------------------------
// Remise à zéro : instant (ISO, UNIX) ou durée restante (« dans 3 h 12 min », secondes).
// ---------------------------------------------------------------------------

const DURATION_UNITS: [RegExp, number][] = [
  [/^(d|day|days|j|jour|jours)$/, 86_400],
  [/^(h|hr|hrs|hour|hours|heure|heures)$/, 3_600],
  [/^(m|min|mins|minute|minutes)$/, 60],
  [/^(s|sec|secs|second|seconds)$/, 1],
];

/** « 3h 12m », « 1 hour 5 minutes », « dans 2 jours » → secondes ; null si aucune durée. */
function durationSeconds(text: string): number | null {
  let total = 0;
  let found = false;
  for (const m of text.toLowerCase().matchAll(/(\d+(?:[.,]\d+)?)\s*([a-zé]+)/g)) {
    const unit = DURATION_UNITS.find(([re]) => re.test(m[2]));
    if (!unit) continue;
    total += Number(m[1].replace(',', '.')) * unit[1];
    found = true;
  }
  return found ? total : null;
}

function resetValue(key: string, v: unknown, now: Date): string | null {
  const relative = /(resetsin|resetin|resetafter|resetsafter|untilreset|timetoreset|secondstoreset|timeleft|resettimeleft)/.test(key);
  let n: number | undefined;
  if (typeof v === 'number' && Number.isFinite(v)) n = v;
  else if (typeof v === 'string') {
    const t = v.trim();
    if (!t) return null;
    if (/^\d+(\.\d+)?$/.test(t)) n = Number(t);
    else {
      const date = (text: string) => {
        const ms = Date.parse(text);
        return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
      };
      if (/^\d{4}-\d{2}-\d{2}/.test(t)) return date(t);
      const seconds = durationSeconds(t);
      if (seconds !== null) return new Date(now.getTime() + seconds * 1000).toISOString();
      return /\b\d{4}\b/.test(t) ? date(t) : null;
    }
  }
  if (n === undefined || n < 0) return null;
  if (relative) {
    const unit = /milli|ms/.test(key) ? 0.001 : /hour/.test(key) ? 3600 : /min/.test(key) ? 60 : 1;
    return new Date(now.getTime() + n * unit * 1000).toISOString();
  }
  // Instant UNIX (secondes ou millisecondes) : un petit nombre n'en est pas un.
  return n >= 1e9 ? limitResetsAt(n) : null;
}

function resetsAt(o: Row, now: Date): string | null {
  for (const [k, v] of Object.entries(o)) {
    const key = norm(k);
    if (!key.includes('reset')) continue;
    const iso = resetValue(key, v, now);
    if (iso) return iso;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Assemblage
// ---------------------------------------------------------------------------

type Candidate = { row: Row; group: string | undefined; periodHint: string | undefined };

/** Parcourt le JSON et note chaque objet qui pourrait être une ligne, avec le groupe hérité de son parent. */
function candidates(v: unknown, group: string | undefined, periodHint: string | undefined, out: Candidate[], depth = 0): void {
  if (depth > 6 || !v || typeof v !== 'object') return;
  if (Array.isArray(v)) {
    for (const item of v) candidates(item, group, undefined, out, depth + 1);
    return;
  }
  const row = v as Row;
  const own = textOf(row, GROUP_KEYS);
  const inherited = own ?? group;
  out.push({ row, group: inherited, periodHint });
  for (const [key, child] of Object.entries(row)) {
    if (!child || typeof child !== 'object') continue;
    // Un sous-objet nommé d'après une fenêtre (« five_hour »: { … }) : sa clé donne la période.
    candidates(child, inherited, isObject(child) && periodOf(key) ? key : undefined, out, depth + 1);
  }
}

function slug(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function toLimit(c: Candidate, now: Date): GeminiLimit | null {
  const usedPct = usedPercent(c.row);
  const resets = resetsAt(c.row, now);
  if (usedPct === null && resets === null) return null;

  const byKey = new Map(Object.entries(c.row).map(([k, v]) => [norm(k), v]));
  const periodTexts = [
    ...PERIOD_KEYS.map((k) => byKey.get(k)).filter((v): v is string => typeof v === 'string'),
    ...(c.periodHint ? [c.periodHint] : []),
    ...(c.group ? [c.group] : []),
  ];
  let period: Period | null = null;
  for (const text of periodTexts) {
    period = periodOf(text);
    if (period) break;
  }
  const group = c.group?.trim() || undefined;
  if (!group && !period) return null;

  const groupSlug = group ? slug(group) : '';
  const window = ['gemini', groupSlug, period?.slug].filter(Boolean).join(':');
  const label = [group, period?.label].filter(Boolean).join(' · ');
  return { window, label, usedPct, resetsAt: resets };
}

/** Lit la sortie de « agy usage --json ». Ne renvoie que des limites reconnues, sans doublon. */
export function parseAntigravityUsage(output: string, now: Date = new Date()): GeminiLimit[] {
  const found: Candidate[] = [];
  for (const value of jsonValues(output)) candidates(value, undefined, undefined, found);
  const limits: GeminiLimit[] = [];
  for (const c of found) {
    const limit = toLimit(c, now);
    if (limit && !limits.some((l) => l.window === limit.window)) limits.push(limit);
  }
  return limits;
}
