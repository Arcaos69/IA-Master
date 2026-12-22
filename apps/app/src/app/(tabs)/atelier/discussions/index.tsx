import { Link, Stack, useRouter } from 'expo-router';
import { memo, useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { EngineStatusCard } from '@/components/engine-status';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { ConfirmDelete } from '@/components/ui/confirm-delete';
import { Skeleton } from '@/components/ui/skeleton';
import { Touchable } from '@/components/ui/touchable';
import { Accent, Spacing, Radius } from '@/constants/theme';
import { useAsync } from '@/hooks/use-async';
import { useRefreshOnReturn } from '@/hooks/use-refresh';
import { chatHref, createChat, deleteChat, listChats, type ChatSummary } from '@/lib/chat';
import { errorMessage } from '@/lib/errors';

export default function DiscussionsScreen() {
  const router = useRouter();
  const chats = useAsync(useCallback(() => listChats(), []), 'chats');
  const reload = chats.reload;
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useRefreshOnReturn(reload);

  const remove = useCallback(
    async (id: string) => {
      try {
        await deleteChat(id);
        reload();
      } catch (e) {
        setError(errorMessage(e));
      }
    },
    [reload],
  );
  const renderChat = useCallback(({ item }: { item: ChatSummary }) => <DiscussionRow chat={item} onDelete={remove} />, [remove]);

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
    <Screen title="Discussions" list={{ data: chats.data ?? [], keyExtractor: (chat) => chat.id, renderItem: renderChat }}>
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
      {!chats.data && !chats.error && <Skeleton count={5} height={72} />}
    </Screen>
  );
}

const DiscussionRow = memo(function DiscussionRow({ chat, onDelete }: { chat: ChatSummary; onDelete: (id: string) => Promise<void> }) {
  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <Link href={chatHref(chat)} asChild>
        {/* « Link asChild » perd un style donné sous forme de fonction (la carte débordait) : d'où Touchable. */}
        <Touchable style={styles.cardText}>
          <ThemedText type="smallBold" numberOfLines={2}>
            {chat.title}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {chat.projectName ? `${chat.projectName} · ` : ''}
            {new Date(chat.updated_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}
          </ThemedText>
        </Touchable>
      </Link>
      <ConfirmDelete aria-label={`Supprimer la discussion « ${chat.title} »`} onConfirm={() => onDelete(chat.id)} />
    </ThemedView>
  );
});

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', justifyContent: 'flex-end' },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingLeft: Spacing.three,
    paddingRight: Spacing.two,
    borderRadius: Radius.large,
    marginTop: Spacing.four,
  },
  cardText: { flex: 1, minWidth: 0, gap: Spacing.one, paddingVertical: Spacing.three },
  error: { color: Accent.danger },
});
