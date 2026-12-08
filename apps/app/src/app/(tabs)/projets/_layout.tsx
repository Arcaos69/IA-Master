import { Stack } from 'expo-router';
import { Platform } from 'react-native';

export default function ProjetsLayout() {
  // Sur le web, la barre d'onglets flottante et les titres dans la page remplacent l'en-tête natif.
  return <Stack screenOptions={{ headerShown: Platform.OS !== 'web', headerBackTitle: 'Projets' }} />;
}
