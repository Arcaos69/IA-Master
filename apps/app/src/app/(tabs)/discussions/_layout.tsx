import { Stack } from 'expo-router';
import { Platform } from 'react-native';

export default function DiscussionsLayout() {
  return <Stack screenOptions={{ headerShown: Platform.OS !== 'web', headerBackTitle: 'Discussions' }} />;
}
