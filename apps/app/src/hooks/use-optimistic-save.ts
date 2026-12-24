import { latestWrite } from '@ia-master/core';
import { useCallback, useState } from 'react';

import { errorMessage } from '@/lib/errors';

/**
 * Valeur d'une préférence affichée dès l'appui, avec retour en arrière et message si l'enregistrement échoue.
 * `server` : la valeur lue (quand elle change, c'est elle qui reprend la main). `action` enregistre puis relit.
 */
export function useOptimisticSave<T>(server: T) {
  const [shown, setShown] = useState<{ value: T } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [writes] = useState(() => latestWrite<T>(setShown));

  const [seen, setSeen] = useState(() => JSON.stringify(server));
  const [saving, setSaving] = useState(0);
  const read = JSON.stringify(server);
  if (seen !== read) {
    setSeen(read);
    if (saving === 0) setShown(null);
  }

  const save = useCallback(
    async (value: T, action: (value: T) => Promise<unknown>) => {
      setError(null);
      setSaving((n) => n + 1);
      if (!writes.busy()) writes.forget();
      const failed = await writes.write(value, action);
      setSaving((n) => n - 1);
      if (failed) setError(errorMessage(failed.error));
      return !failed;
    },
    [writes],
  );

  return { value: shown ? shown.value : server, saving: saving > 0, error, save };
}
