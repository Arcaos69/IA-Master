// Les places de chantier côté moteur : la mesure de la machine et la publication du nombre de places ouvertes.
// La décision elle-même est dans @ia-master/core (chantierSlots).
import { BASE_CHANTIERS, type MachineLoad } from '@ia-master/core';

/** Erreur PostgreSQL « check_violation » : la colonne engines.max_chantiers s'arrête encore à 3. */
const CHECK_VIOLATION = '23514';

/**
 * Mémoire disponible (MemAvailable, pas la mémoire « libre »), charge sur une minute et processeurs. null si la mesure
 * n'est pas possible : on en reste alors aux places de base. Sous Windows la charge vaut toujours 0 : pas de mesure.
 */
export function machineLoad(): MachineLoad | null {
  if (Deno.build.os === 'windows') return null;
  try {
    return { availableBytes: Deno.systemMemoryInfo().available, load: Deno.loadavg()[0], cpus: navigator.hardwareConcurrency };
  } catch {
    return null;
  }
}

/**
 * Publie les places ouvertes, seulement quand le nombre change. Un envoi qui échoue est refait à l'appel suivant (la
 * migration peut arriver après le démarrage du moteur) ; tant que la colonne refuse plus de 3, on y écrit 3.
 */
export function createSlotsPublisher(
  write: (slots: number) => PromiseLike<{ error: { code?: string } | null }>,
): (slots: number) => Promise<void> {
  let sent: number | null = null;
  let wanted = 0;
  let chain: Promise<void> = Promise.resolve();
  return (slots) => {
    wanted = slots;
    // Un envoi à la fois : une ancienne valeur ne peut pas arriver après la nouvelle.
    chain = chain
      .then(async () => {
        const value = wanted;
        if (value === sent) return;
        const { error } = await write(value);
        if (!error) sent = value;
        else if (error.code === CHECK_VIOLATION && value > BASE_CHANTIERS && sent !== BASE_CHANTIERS) {
          if (!(await write(BASE_CHANTIERS)).error) sent = BASE_CHANTIERS;
        }
      })
      .catch(() => {});
    return chain;
  };
}
