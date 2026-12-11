import { Image } from 'expo-image';

import { useTheme } from '@/hooks/use-theme';

/** L'icône d'IA Master avec son fond arrondi. Le liseré la détache du fond en thème sombre. */
export function BrandIcon({ size }: { size: number }) {
  const theme = useTheme();
  return (
    <Image
      source={require('@/assets/images/logo.svg')}
      // Même arrondi que le dessin (116 pour 512).
      style={{ width: size, height: size, borderRadius: (size * 116) / 512, borderWidth: 1, borderColor: theme.border }}
      accessibilityLabel="Logo IA Master"
    />
  );
}
