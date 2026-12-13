// Notifications de l'application PC : décider, d'après les changements reçus en temps réel, quand une ligne mérite
// une notification. Logique pure (pas de réseau) ; les textes viennent de notifications.ts. Tests : desktop-notifications.test.ts.
//
// Le temps réel ne donne pas l'ancienne valeur d'une ligne modifiée : on garde donc en mémoire ce qu'on a vu
// (état des chantiers, statut des réponses en cours) et on compare. Une ligne jamais vue ne notifie pas.

/** Ce que l'app PC sait annoncer seule (pannes et limites ne passent que par la fonction « push » du serveur). */
export type DesktopEventKind = 'reply' | 'review' | 'report' | 'merged' | 'failed';

export type DesktopTaskRow = { id: string; status?: string; run_state?: string; updated_at?: string };
export type DesktopMessageRow = {
  id: string;
  role?: string;
  status?: string;
  kind?: string;
  chantier_id?: string | null;
  updated_at?: string;
};

export type DesktopChange =
  | { table: 'tasks'; eventType: 'INSERT' | 'UPDATE' | 'DELETE'; row: DesktopTaskRow }
  | { table: 'chat_messages'; eventType: 'INSERT' | 'UPDATE' | 'DELETE'; row: DesktopMessageRow };

/** Mémoire des états déjà vus ; modifiée par detectDesktopEvent. */
export type DesktopSeen = {
  tasks: Record<string, { status?: string; run_state?: string }>;
  /** Statut des réponses d'IA suivies (en cours au démarrage ou vues depuis). */
  messages: Record<string, string>;
};

export type DesktopHit = {
  kind: DesktopEventKind;
  /** Tâche (review, merged, failed, report) ou message (reply) concerné. */
  id: string;
  /** Identifiant de dédoublonnage : un même événement reçu deux fois ne notifie qu'une fois. */
  key: string;
};

export function emptyDesktopSeen(): DesktopSeen {
  return { tasks: {}, messages: {} };
}

/**
 * Examine un changement et dit s'il mérite une notification. Met à jour la mémoire.
 * - reply : une réponse d'IA suivie passe à « terminée ».
 * - report : un message « rapport » vient d'être inséré (rapport de chantier arrivé).
 * - failed / review : une partie passe à « À relire » (échec du travail, ou à relire / fusion refusée).
 * - merged : le chantier passe à « fusionné ».
 */
export function detectDesktopEvent(seen: DesktopSeen, change: DesktopChange): DesktopHit | null {
  const stamp = change.row.updated_at ?? '';
  if (change.table === 'tasks') {
    const row = change.row;
    if (change.eventType === 'DELETE') {
      delete seen.tasks[row.id];
      return null;
    }
    const prev = seen.tasks[row.id];
    seen.tasks[row.id] = { status: row.status, run_state: row.run_state };
    if (!prev) return null;
    if (row.run_state === 'merged' && prev.run_state !== 'merged') {
      return { kind: 'merged', id: row.id, key: `merged:${row.id}:${stamp}` };
    }
    if (row.status === 'review' && prev.status !== 'review') {
      const kind = row.run_state === 'failed' ? 'failed' : 'review';
      return { kind, id: row.id, key: `${kind}:${row.id}:${stamp}` };
    }
    return null;
  }

  const row = change.row;
  if (change.eventType === 'DELETE') {
    delete seen.messages[row.id];
    return null;
  }
  if (change.eventType === 'INSERT' && row.kind === 'report' && row.chantier_id) {
    return { kind: 'report', id: row.chantier_id, key: `report:${row.id}` };
  }
  if (row.role !== 'assistant' || !row.status) return null;
  const prev = seen.messages[row.id];
  seen.messages[row.id] = row.status;
  if (row.status === 'done' && prev !== undefined && prev !== 'done') {
    return { kind: 'reply', id: row.id, key: `reply:${row.id}` };
  }
  return null;
}

/** Plus de statut à suivre pour une réponse terminée : la mémoire ne grossit pas indéfiniment. */
export function pruneDesktopSeen(seen: DesktopSeen, max = 500): void {
  const ids = Object.keys(seen.messages);
  if (ids.length <= max) return;
  for (const id of ids) if (seen.messages[id] === 'done') delete seen.messages[id];
}

/**
 * Faut-il afficher la notification ? Seulement si l'interrupteur de l'appareil et celui du type sont ouverts,
 * et si Antoine ne regarde pas déjà la fenêtre.
 */
export function shouldShowDesktopNotification(input: {
  deviceEnabled: boolean;
  typeEnabled: boolean;
  windowFocused: boolean;
  windowHidden: boolean;
}): boolean {
  if (!input.deviceEnabled || !input.typeEnabled) return false;
  return !input.windowFocused || input.windowHidden;
}
