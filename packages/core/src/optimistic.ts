/**
 * Affichage immédiat d'une action simple et réversible (note, préférence), avec retour en arrière si l'enregistrement
 * échoue. Jamais pour une suppression, une fusion, un paiement, une connexion ou la sécurité.
 */

/**
 * Enregistrements d'une même valeur : la dernière choisie s'affiche tout de suite et les envois partent l'un après
 * l'autre, dans l'ordre des appuis. `show(null)` : revenir à la valeur lue sur le serveur.
 */
export function latestWrite<T>(show: (shown: { value: T } | null) => void) {
  let last = 0;
  let waiting = 0;
  let confirmed: { value: T } | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  return {
    /** Vrai tant qu'un enregistrement n'est pas revenu. */
    busy: () => waiting > 0,
    /** La valeur du serveur a changé : la dernière confirmée ne sert plus au retour en arrière. */
    forget: () => {
      confirmed = null;
    },
    /** Rend `{ error }` quand le dernier choix n'a pas pu être enregistré (l'affichage est alors revenu en arrière). */
    write(value: T, save: (value: T) => Promise<unknown>): Promise<{ error: unknown } | null> {
      const mine = ++last;
      waiting++;
      show({ value });
      const result = queue.then(async () => {
        try {
          await save(value);
          confirmed = { value };
          return null;
        } catch (error) {
          // Un choix plus récent attend : c'est lui qui décidera de ce qui reste affiché.
          if (mine !== last) return null;
          show(confirmed);
          return { error };
        } finally {
          waiting--;
        }
      });
      queue = result;
      return result;
    },
  };
}

/** Une ligne affichée avant sa confirmation : `known` sont les identifiants déjà là au moment de l'ajout. */
export type PendingRow = { id: string; body: string; known: string[] };

/** Les ajouts que la liste lue ne contient pas encore : ni doublon à l'arrivée, ni disparition si la relecture échoue. */
export function stillPending<P extends PendingRow>(pending: P[], rows: { id: string; body: string }[]): P[] {
  const used = new Set<string>();
  return pending.filter((p) => {
    const arrived = rows.find((r) => r.body === p.body && !used.has(r.id) && !p.known.includes(r.id));
    if (arrived) used.add(arrived.id);
    return !arrived;
  });
}
