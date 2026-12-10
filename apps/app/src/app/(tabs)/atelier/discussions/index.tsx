import { Link, Stack, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { EngineStatusCard } from '@/components/engine-status';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { ConfirmDelete } from '@/components/ui/confirm-delete';
import { Accent, Spacing, Radius } from '@/constants/theme';
import { useAsync } from '@/hooks/use-async';
import { chatHref, createChat, deleteChat, listChats } from '@/lib/chat';
import { errorMessage } from '@/lib/errors';

export default function DiscussionsScreen() {
  const router = useRouter();
  const chats = useAsync(useCallback(() => listChats(), []));
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      chats.reload();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  async function startNew() {
    setCreating(true);
    setError(null);
    try {
      const chat = await createChat();
      router.push(`/atelier/discussions/${chat.id}`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setCreating(false);
    }
  }

  return (
    <Screen title="Discussions">
      <Stack.Screen options={{ title: 'Discussions' }} />
      <EngineStatusCard compact />
      <View style={styles.actions}>
        <Button label="Nouvelle discussion" onPress={startNew} loading={creating} />
      </View>
      {(chats.error || error) && <ThemedText style={styles.error}>{chats.error ?? error}</ThemedText>}
      {chats.data?.length === 0 && (
        <ThemedText type="small" themeColor="textSecondary">
          Aucune discussion pour l’instant. Tu peux aussi en lancer une depuis un projet ou une tâche.
        </ThemedText>
      )}
      {chats.data?.map((chat) => (
        <ThemedView key={chat.id} type="backgroundElement" style={styles.card}>
          <Link href={chatHref(chat)} asChild>
            {/* Style fixe : « Link asChild » perd un style donné sous forme de fonction, et la carte débordait. */}
            <Pressable style={styles.cardText}>
              <ThemedText type="smallBold" numberOfLines={2}>
                {chat.title}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {chat.projectName ? `${chat.projectName} · ` : ''}
                {new Date(chat.updated_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}
              </ThemedText>
            </Pressable>
          </Link>
          <ConfirmDelete
            aria-label={`Supprimer la discussion « ${chat.title} »`}
            onConfirm={async () => {
              try {
                await deleteChat(chat.id);
                chats.reload();
              } catch (e) {
                setError(errorMessage(e));
              }
            }}
          />
        </ThemedView>
      ))}
    </Screen>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', justifyContent: 'flex-end' },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingLeft: Spacing.three,
    paddingRight: Spacing.two,
    borderRadius: Radius.large,
  },
  cardText: { flex: 1, minWidth: 0, gap: Spacing.one, paddingVertical: Spacing.three },
  error: { color: Accent.danger },
});
