// Apparence personnalisable des personnages pixel art de l'écran Agents.
// Fonctions pures : la lecture et l'écriture du stockage restent dans l'application (hooks/use-agent-styles.tsx).
// Tout est en palette fermée : on ne peut choisir que parmi des couleurs et des accessoires vérifiés par les tests
// (contraste sur fond clair et sombre, aucun chevauchement avec la couronne ni avec les calques des poses).

export type AgentStyleKey = 'master' | 'opus' | 'sonnet' | 'haiku';
export const AGENT_STYLE_KEYS: readonly AgentStyleKey[] = ['master', 'opus', 'sonnet', 'haiku'];

export const AGENT_STYLE_LABELS: Record<AgentStyleKey, string> = {
  master: 'Master',
  opus: 'Opus',
  sonnet: 'Sonnet',
  haiku: 'Haiku',
};

/** Clé du stockage local (localStorage) : un seul objet JSON { master, opus, sonnet, haiku }. */
export const AGENT_STYLES_STORAGE_KEY = 'ia-master:agents-style';

export type BodyColor = { id: string; label: string; main: string; shade: string };
export type ApronColor = { id: string; label: string; color: string };

/** Couleurs du corps : toutes ressortent à au moins 1,5:1 sur le fond clair ET sombre de la scène. */
export const BODY_COLORS: readonly BodyColor[] = [
  { id: 'orange', label: 'Orange', main: '#F97316', shade: '#EA580C' },
  { id: 'rouge', label: 'Rouge', main: '#EF4444', shade: '#DC2626' },
  { id: 'rose', label: 'Rose', main: '#EC4899', shade: '#DB2777' },
  { id: 'violet', label: 'Violet', main: '#8B5CF6', shade: '#7C3AED' },
  { id: 'bleu', label: 'Bleu', main: '#3B82F6', shade: '#2563EB' },
  { id: 'turquoise', label: 'Turquoise', main: '#14B8A6', shade: '#0D9488' },
  { id: 'vert', label: 'Vert', main: '#22C55E', shade: '#16A34A' },
  { id: 'jaune', label: 'Jaune', main: '#EAB308', shade: '#CA8A04' },
  { id: 'gris', label: 'Gris', main: '#9CA3AF', shade: '#6B7280' },
];

/** Couleurs du tablier : entourées du contour sombre, elles se lisent sur les deux fonds. */
export const APRON_COLORS: readonly ApronColor[] = [
  { id: 'creme', label: 'Crème', color: '#E2D6BE' },
  { id: 'gris', label: 'Gris', color: '#9CA3AF' },
  { id: 'ciel', label: 'Bleu ciel', color: '#93C5FD' },
  { id: 'rose', label: 'Rose pâle', color: '#F9A8D4' },
  { id: 'menthe', label: 'Menthe', color: '#86EFAC' },
  { id: 'jaune', label: 'Jaune pâle', color: '#FDE047' },
  { id: 'lavande', label: 'Lavande', color: '#C4B5FD' },
  { id: 'ardoise', label: 'Ardoise', color: '#475569' },
];

export type AccessoryId = 'none' | 'cap' | 'beanie' | 'bow' | 'headphones' | 'glasses';

export type Accessory = {
  id: AccessoryId;
  label: string;
  /** Couleur principale (c) et couleur de contour/ombre (q) du calque. */
  c: string;
  q: string;
  /** Le Master porte une couronne sur les lignes 0-1 : seuls les accessoires qui n'y touchent pas lui sont proposés. */
  master: boolean;
  /**
   * Calque 16×16 (lignes → texte de 16 caractères). Le calque ne sort jamais de la zone sûre :
   * x=3..12 sur les lignes 0-1 et 4, donc loin des calques des poses (x=0..1 et x=13..15, lignes 13-15)
   * et sans toucher les lignes 5-7, que la pose « failed » redessine.
   */
  rows: Readonly<Record<number, string>>;
};

export const ACCESSORIES: readonly Accessory[] = [
  { id: 'none', label: 'Aucun', c: '#000000', q: '#000000', master: true, rows: {} },
  {
    id: 'cap',
    label: 'Casquette',
    c: '#DC2626',
    q: '#991B1B',
    master: false,
    rows: { 0: '.....qqqqqq.....', 1: '...qqccccccq....' },
  },
  {
    id: 'beanie',
    label: 'Bonnet',
    c: '#2563EB',
    q: '#1E40AF',
    master: false,
    rows: { 0: '......qccq......', 1: '....qccccccq....' },
  },
  {
    id: 'bow',
    label: 'Nœud',
    c: '#EC4899',
    q: '#BE185D',
    master: false,
    rows: { 0: '.....qq.qq......', 1: '.....qcqcq......' },
  },
  {
    id: 'headphones',
    label: 'Casque',
    c: '#8B5CF6',
    q: '#6D28D9',
    master: false,
    rows: { 0: '.....cccccc.....', 1: '....c......c....', 4: '...qc......cq...' },
  },
  {
    id: 'glasses',
    label: 'Lunettes',
    c: '#BAE6FD',
    q: '#0A0908',
    master: true,
    rows: { 4: '...KccKKKKccK...' },
  },
];

/** La couronne du Master (lignes 0-1), partagée avec le dessin pour que les tests voient les mêmes pixels. */
export const CROWN_ROWS: Readonly<Record<number, string>> = {
  0: '....g..gg..g....',
  1: '....gggggggg....',
};

/** Zone où un accessoire peut dessiner : jamais en dehors, c'est ce qui garantit l'absence de chevauchement. */
export const ACCESSORY_SAFE_ZONE = { xMin: 3, xMax: 12, rows: [0, 1, 4] as readonly number[] };

export type AgentStyle = { body: string; apron: string; accessory: AccessoryId };
export type AgentStyles = Record<AgentStyleKey, AgentStyle>;

/** L'apparence d'origine : corps orange et tablier crème ; le Master est gris. */
export const DEFAULT_WORKER_STYLE: AgentStyle = { body: 'orange', apron: 'creme', accessory: 'none' };
export const DEFAULT_MASTER_STYLE: AgentStyle = { body: 'gris', apron: 'gris', accessory: 'none' };

export const DEFAULT_AGENT_STYLES: AgentStyles = {
  master: DEFAULT_MASTER_STYLE,
  opus: DEFAULT_WORKER_STYLE,
  sonnet: DEFAULT_WORKER_STYLE,
  haiku: DEFAULT_WORKER_STYLE,
};

export function accessoryOf(id: string): Accessory | undefined {
  return ACCESSORIES.find((a) => a.id === id);
}

/** Les accessoires proposés : tous pour un ouvrier, seulement les compatibles avec la couronne pour le Master. */
export function accessoriesFor(key: AgentStyleKey): readonly Accessory[] {
  return key === 'master' ? ACCESSORIES.filter((a) => a.master) : ACCESSORIES;
}

/** Le style d'un ouvrier d'après la lettre de son modèle (O, S, H). Sans modèle connu : le style par défaut. */
export function workerStyleKey(letter: string | null | undefined): AgentStyleKey | null {
  return letter === 'O' ? 'opus' : letter === 'S' ? 'sonnet' : letter === 'H' ? 'haiku' : null;
}

export function styleForLetter(styles: AgentStyles, letter: string | null | undefined): AgentStyle {
  const key = workerStyleKey(letter);
  return key ? styles[key] : DEFAULT_WORKER_STYLE;
}

export function sameStyle(a: AgentStyle, b: AgentStyle): boolean {
  return a.body === b.body && a.apron === b.apron && a.accessory === b.accessory;
}

export function isDefaultStyles(styles: AgentStyles): boolean {
  return AGENT_STYLE_KEYS.every((k) => sameStyle(styles[k], DEFAULT_AGENT_STYLES[k]));
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Un style lu quelque part : toute valeur inconnue ou interdite (accessoire hors Master) retombe sur le défaut. */
export function parseAgentStyle(raw: unknown, key: AgentStyleKey): AgentStyle {
  const base = DEFAULT_AGENT_STYLES[key];
  if (!isRecord(raw)) return { ...base };
  const body = typeof raw.body === 'string' && BODY_COLORS.some((c) => c.id === raw.body) ? raw.body : base.body;
  const apron = typeof raw.apron === 'string' && APRON_COLORS.some((c) => c.id === raw.apron) ? raw.apron : base.apron;
  const allowed = typeof raw.accessory === 'string' ? accessoriesFor(key).find((a) => a.id === raw.accessory) : undefined;
  return { body, apron, accessory: allowed ? allowed.id : base.accessory };
}

/** Valeur du stockage (texte JSON, ou déjà un objet) → les 4 styles. JSON abîmé ou absent : tout par défaut. */
export function parseAgentStyles(raw: unknown): AgentStyles {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      value = null;
    }
  }
  const obj = isRecord(value) ? value : {};
  return {
    master: parseAgentStyle(obj.master, 'master'),
    opus: parseAgentStyle(obj.opus, 'opus'),
    sonnet: parseAgentStyle(obj.sonnet, 'sonnet'),
    haiku: parseAgentStyle(obj.haiku, 'haiku'),
  };
}

export function serializeAgentStyles(styles: AgentStyles): string {
  return JSON.stringify(styles);
}

// --- Contraste ---------------------------------------------------------------------------------------------------

/** Fonds de la scène (copie de STAGE_PALETTES.*.bg dans agents-stage.tsx), pour les tests de contraste. */
export const AGENT_STAGE_BACKGROUNDS = { light: '#F4EFE4', dark: '#16140F' } as const;
/** Contour sombre des personnages (lettre K du dessin). */
export const AGENT_OUTLINE = '#0A0908';

const DARK_INK = '#292524';
const LIGHT_INK = '#FFFFFF';
/** Tabliers de secours quand le corps et le tablier choisis sont presque de la même couleur. */
const FALLBACK_APRONS = ['#E2D6BE', '#475569'] as const;

/** Corps/tablier en dessous de ce rapport : le tablier est remplacé (la tête se fondrait dans le tablier). */
export const MIN_BODY_APRON_RATIO = 1.3;
/** Chiffre du compte (couleur du corps) sur le tablier : en dessous, il passe à l'encre. L'orange sur crème fait 1,95. */
export const MIN_DIGIT_RATIO = 1.8;
/** Lettre du modèle : toujours au moins ce rapport sur le tablier. */
export const MIN_INK_RATIO = 4.5;

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

/** Rapport de contraste WCAG entre deux couleurs « #RRGGBB » (de 1 à 21). */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export type AgentLook = {
  body: string;
  shade: string;
  /** Tablier réellement dessiné (peut différer du choix si trop proche du corps). */
  apron: string;
  /** Couleur de la lettre du modèle (k) : encre sombre ou blanche selon le tablier. */
  ink: string;
  /** Couleur du chiffre du compte (n) : celle du corps, ou l'encre si le corps se lit mal sur le tablier. */
  digit: string;
  accessory: Accessory;
};

/** Le rendu final d'un style : applique les règles de contraste et écarte un accessoire interdit au Master. */
export function resolveAgentLook(style: AgentStyle, master = false): AgentLook {
  const body = BODY_COLORS.find((c) => c.id === style.body) ?? BODY_COLORS[0];
  const chosen = APRON_COLORS.find((c) => c.id === style.apron) ?? APRON_COLORS[0];
  const accessory =
    ACCESSORIES.find((a) => a.id === style.accessory && (!master || a.master)) ?? ACCESSORIES[0];

  let apron = chosen.color;
  const original = master ? DEFAULT_MASTER_STYLE : DEFAULT_WORKER_STYLE;
  const isOriginalPair = original.body === style.body && original.apron === style.apron;
  if (!isOriginalPair && contrastRatio(body.main, apron) < MIN_BODY_APRON_RATIO) {
    apron = FALLBACK_APRONS.reduce((best, c) => (contrastRatio(body.main, c) > contrastRatio(body.main, best) ? c : best));
  }

  const ink =
    contrastRatio(DARK_INK, apron) >= MIN_INK_RATIO || contrastRatio(DARK_INK, apron) >= contrastRatio(LIGHT_INK, apron)
      ? DARK_INK
      : LIGHT_INK;
  const digit = contrastRatio(body.main, apron) >= MIN_DIGIT_RATIO ? body.main : ink;
  return { body: body.main, shade: body.shade, apron, ink, digit, accessory };
}
