import { Stack, useLocalSearchParams } from 'expo-router';

import { ChatView } from '@/components/chat-view';

export default function DiscussionScreen() {
  const { id, modele } = useLocalSearchParams<{ id: string; modele?: string }>();
  return (
    <>
      <Stack.Screen options={{ title: 'Discussion' }} />
      <ChatView chatId={id} recommendedModelId={modele} />
    </>
  );
}
