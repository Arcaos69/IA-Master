/**
 * Attente avant un nouvel essai automatique : 2 s après le premier échec, doublée à chaque échec de suite, 30 s au plus.
 */
export function retryDelay(failures: number): number {
  return Math.min(30_000, 2_000 * 2 ** Math.max(0, failures - 1));
}
