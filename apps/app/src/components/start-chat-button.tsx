import { useRouter } from 'expo-router';
import { useState } from 'react';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Accent } from '@/constants/theme';
import { createChat } from '@/lib/chat';
import { errorMessage } from '@/lib/errors';

/** Ouvre une discussion avec le contexte d'un projet ou d'une tâche (IA conseillée présélectionnée). */
export function StartChatButton({
  label,
  projectId,
  taskId,
  modelId,
  variant = 'primary',
}: {
  label: string;
  projectId?: string;
  taskId?: string;
  modelId?: string;
  variant?: 'primary' | 'secondary' | 'outline';
}) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start() {
    setLoading(true);
    setError(null);
    try {
      const chat = await createChat({ projectId, taskId });
      router.push(modelId ? `/atelier/discussions/${chat.id}?modele=${encodeURIComponent(modelId)}` : `/atelier/discussions/${chat.id}`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <Button variant={variant} label={label} onPress={start} loading={loading} />
      {error && <ThemedText style={{ color: Accent.danger }}>{error}</ThemedText>}
    </>
  );
}
