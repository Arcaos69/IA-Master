// Phrases de la projection des limites (écran « Agents »), en mots simples. Pur : aucune IA, aucun réseau.
import { clockText, formatBound, formatEstimateAt } from './estimate.ts';
import type { ForecastAccountResult, ForecastEvent, ForecastGauge, QuotaForecast } from './quota-forecast.ts';
import { formatDuration } from './quotas.ts';

export type ForecastLines = {
  /** « Tout passe dans tes limites », « Passe avec une bascule sur Claude 2 vers 15 h 10 »… */
  verdict: string;
  /** Une ligne par compte : « Claude 1 · 5 h : 12 % → 68 % (+56) · 7 j : 42 % → 51 % (+9) ». */
  accounts: string[];
  /** « estimation grossière, peu de mesures » ou null. */
  rough: string | null;
  /** Le tout en une phrase pour les lecteurs d'écran. */
  label: string;
};

const pct = (n: number) => `${Math.round(n)} %`;

/** « 7 % → 15 % (+8) » ; avec une remise à zéro avant la fin, son heure est dite : la jauge finale repart de zéro. */
function gaugeText(g: ForecastGauge, now: number): string {
  const added = Math.round(g.added);
  const plus = added > 0 ? ` (+${added})` : '';
  if (g.resetAt === null) return `${pct(g.from)} → ${pct(g.to)}${plus}`;
  const sameDay = new Date(g.resetAt).toDateString() === new Date(now).toDateString();
  const when = sameDay ? `à ${clockText(g.resetAt)}` : formatBound(g.resetAt, now);
  return `${pct(g.from)}, remise à zéro ${when}, puis ${pct(g.to)} à la fin${plus}`;
}

export function accountLine(a: ForecastAccountResult, now: number): string {
  const parts = [a.label];
  if (a.five) parts.push(`5 h : ${gaugeText(a.five, now)}`);
  if (a.week) parts.push(`7 j : ${gaugeText(a.week, now)}`);
  return parts.join(' · ');
}

type Wait = Extract<ForecastEvent, { type: 'attente' }>;

export function forecastLines(f: QuotaForecast, now: number): ForecastLines {
  const waits = f.events.filter((e): e is Wait => e.type === 'attente');
  const firstSwitch = f.events.find((e) => e.type === 'bascule');
  let verdict = 'Tout passe dans tes limites';
  if (f.verdict === 'bloque_semaine') {
    const w = waits.find((e) => e.window === 'seven_day') ?? waits[0];
    verdict = `Limite de la semaine atteinte ${formatEstimateAt(w.from, now)} : pause jusqu’à ${formatBound(w.to, now)}. Pour continuer, choisis une autre IA dans Réglages`;
  } else if (f.verdict === 'attente') {
    const w = waits[0];
    const end = new Date(w.to).toDateString() === new Date(w.from).toDateString() ? clockText(w.to) : formatBound(w.to, now);
    verdict = `Pause prévue : remise à zéro attendue de ${clockText(w.from)} à ${end} (+${formatDuration(f.delayMs)})`;
  } else if (f.verdict === 'bascule' && firstSwitch && firstSwitch.type === 'bascule') {
    verdict = `Passe avec une bascule sur ${firstSwitch.toLabel} ${formatEstimateAt(firstSwitch.at, now)}`;
  }
  const accounts = f.accounts.map((a) => accountLine(a, now));
  const rough = f.rough ? 'estimation grossière, peu de mesures' : null;
  const label = ['Limites Claude à la fin des chantiers', verdict, ...accounts, ...(rough ? [rough] : [])].join(' ; ');
  return { verdict, accounts, rough, label };
}
