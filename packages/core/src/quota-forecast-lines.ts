// Phrases de la projection des limites (écran « Agents »), en mots simples. Pur : aucune IA, aucun réseau.
import { clockText, formatBound, formatEstimateAt } from './estimate.ts';
import type { ForecastAccountResult, ForecastEvent, QuotaForecast } from './quota-forecast.ts';
import { formatDuration } from './quotas.ts';

export type ForecastLines = {
  /** « Tout passe dans tes limites », « Passe avec une bascule sur Claude 2 vers 15 h 10 »… */
  verdict: string;
  /** Une ligne par compte : « Claude 1 · 5 h : 12 % → 68 % · 7 j : 42 % → 51 % ». */
  accounts: string[];
  /** « estimation grossière, peu de mesures » ou null. */
  rough: string | null;
  /** Le tout en une phrase pour les lecteurs d'écran. */
  label: string;
};

const pct = (n: number) => `${Math.round(n)} %`;

export function accountLine(a: ForecastAccountResult): string {
  const parts = [a.label];
  if (a.five) parts.push(`5 h : ${pct(a.five.from)} → ${pct(a.five.to)}`);
  if (a.week) parts.push(`7 j : ${pct(a.week.from)} → ${pct(a.week.to)}`);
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
  const accounts = f.accounts.map(accountLine);
  const rough = f.rough ? 'estimation grossière, peu de mesures' : null;
  const label = ['Limites Claude à la fin des chantiers', verdict, ...accounts, ...(rough ? [rough] : [])].join(' ; ');
  return { verdict, accounts, rough, label };
}
