// Autorisation du micro sur téléphone. Sur Android, toute demande (même déjà accordée) ouvre l'écran d'autorisation et
// met l'activité en pause : AppState passe à « background ». On ne demande donc que s'il le faut, et on le signale.
import { AppState } from 'react-native';

type PermissionModule = {
  getPermissionsAsync: () => Promise<{ granted: boolean }>;
  requestPermissionsAsync: () => Promise<{ granted: boolean }>;
};

/** `background` : l'appli n'est plus à l'écran après la demande, le micro ne doit pas s'ouvrir. */
export type MicAccess = 'granted' | 'denied' | 'background';

/** Temps laissé au retour au premier plan pour être signalé après la réponse (le micro reste fermé). */
const RESUME_GRACE_MS = 400;

let promptOpen = false;
const listeners = new Set<(appActive: boolean) => void>();

export function isMicPromptOpen(): boolean {
  return promptOpen;
}

/** Appelé à la fin d'une demande d'autorisation, avec l'état de l'appli à ce moment. */
export function onMicPromptSettled(listener: (appActive: boolean) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function askMicAccess(speech: PermissionModule): Promise<MicAccess> {
  try {
    if ((await speech.getPermissionsAsync()).granted) return 'granted';
  } catch {
    // lecture impossible : on passe par la demande
  }
  let granted = false;
  promptOpen = true;
  try {
    granted = (await speech.requestPermissionsAsync()).granted;
  } catch {
    granted = false;
  }
  if (AppState.currentState !== 'active') await new Promise((resolve) => setTimeout(resolve, RESUME_GRACE_MS));
  const active = AppState.currentState === 'active';
  promptOpen = false;
  listeners.forEach((listener) => listener(active));
  if (!active) return 'background';
  return granted ? 'granted' : 'denied';
}
