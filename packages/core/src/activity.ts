// Activité de la semaine pour l'accueil Atelier : un compte par jour, du plus ancien à aujourd'hui.

export type ActivityDay = {
  /** Clé AAAA-MM-JJ du jour, dans le fuseau demandé. */
  key: string;
  /** Initiale du jour en français (L, M, M, J, V, S, D). */
  letter: string;
  count: number;
  isToday: boolean;
};

const LETTERS = ['D', 'L', 'M', 'M', 'J', 'V', 'S'];

function dayKey(date: Date, timeZone: string): string {
  // en-CA donne AAAA-MM-JJ.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/** Regroupe des horodatages ISO sur les `days` derniers jours (aujourd'hui compris), heure de Paris par défaut. */
export function weekActivity(
  stamps: readonly string[],
  now: Date,
  { days = 7, timeZone = 'Europe/Paris' }: { days?: number; timeZone?: string } = {},
): ActivityDay[] {
  const out: ActivityDay[] = [];
  const index = new Map<string, ActivityDay>();
  for (let i = days - 1; i >= 0; i--) {
    // Midi UTC du jour visé : évite les sauts d'heure d'été.
    const d = new Date(now.getTime() - i * 86_400_000);
    const key = dayKey(d, timeZone);
    if (index.has(key)) continue;
    const [y, m, dd] = key.split('-').map(Number);
    const weekday = new Date(Date.UTC(y, m - 1, dd, 12)).getUTCDay();
    const day = { key, letter: LETTERS[weekday], count: 0, isToday: i === 0 };
    index.set(key, day);
    out.push(day);
  }
  for (const stamp of stamps) {
    const t = new Date(stamp);
    if (Number.isNaN(t.getTime())) continue;
    const day = index.get(dayKey(t, timeZone));
    if (day) day.count++;
  }
  return out;
}

/** Nombre de jours consécutifs avec de l'activité, en partant d'aujourd'hui (ou d'hier si aujourd'hui est vide). */
export function activityStreak(days: readonly ActivityDay[]): number {
  let i = days.length - 1;
  if (i >= 0 && days[i].count === 0) i--;
  let streak = 0;
  for (; i >= 0 && days[i].count > 0; i--) streak++;
  return streak;
}
