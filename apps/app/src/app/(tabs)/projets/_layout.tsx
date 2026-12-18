import { Stack, router, useNavigation } from 'expo-router';
import { useEffect } from 'react';
import { Platform } from 'react-native';

export default function ProjetsLayout() {
  const navigation = useNavigation();

  // Toucher « Projets » ramène toujours à la liste : la pile garde sinon son dernier écran
  // (conversation, tâche…), poussé aussi depuis d'autres onglets. `tabPress` est émis sur le web
  // et en natif, onglet déjà actif ou non, et seulement pour un appui sur la barre : les liens qui
  // ouvrent directement une conversation (`router.push('/projets/…')`) ne passent pas par là.
  useEffect(() => {
    return navigation.addListener('tabPress' as never, () => {
      const stack = navigation.getState()?.routes.find((r) => r.name === 'projets')?.state;
      // Pas d'état = la pile n'a jamais été ouverte ; index 0 = déjà sur la liste.
      if (!stack || (stack.index ?? 0) === 0) return;
      router.dismissTo('/projets');
    });
  }, [navigation]);

  // Sur le web, la barre d'onglets flottante et les titres dans la page remplacent l'en-tête natif.
  return <Stack screenOptions={{ headerShown: Platform.OS !== 'web', headerBackTitle: 'Projets' }} />;
}
