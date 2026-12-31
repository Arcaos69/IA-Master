// Enregistrements de la dictée Android, dans le cache du téléphone : lecture, assemblage et effacement.
import { assembleWav } from '@ia-master/core';
import { File, Paths } from 'expo-file-system';

/** Préfixe des fichiers demandés à la reconnaissance. */
export const RECORDING_PREFIX = 'ia-voix-';
/** Nos WAV, et les PCM temporaires du module de reconnaissance. */
const LEFTOVER = /^(ia-voix-.*\.wav|temp_[0-9a-f-]{36}\.pcm)$/i;

function remove(file: File) {
  try {
    if (file.exists) file.delete();
  } catch {
    // Déjà effacé ou verrouillé : le prochain balayage s'en charge.
  }
}

/** Les morceaux d'une phrase, dans l'ordre, en un seul WAV. null : illisible ou rien à envoyer. */
export async function readRecording(uris: readonly string[]): Promise<Uint8Array<ArrayBuffer> | null> {
  try {
    const parts: Uint8Array[] = [];
    for (const uri of uris) parts.push(await new File(uri).bytes());
    return assembleWav(parts);
  } catch {
    return null;
  }
}

export function discardRecordings(names: readonly string[], uris: readonly (string | null)[] = []) {
  try {
    names.forEach((name) => remove(new File(Paths.cache, name)));
    uris.forEach((uri) => uri && remove(new File(uri)));
  } catch {
    // Module de fichiers absent : rien à effacer.
  }
}

/** Restes d'une application fermée ou d'une écoute coupée net. */
export function sweepRecordings() {
  try {
    for (const entry of Paths.cache.list()) {
      if (entry instanceof File && LEFTOVER.test(entry.name)) remove(entry);
    }
  } catch {
    // Cache illisible : sans conséquence.
  }
}
