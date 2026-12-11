import { useEffect } from 'react';

import { Fonts } from '@/constants/theme';

import type { OpeningScreenProps } from './splash';

/**
 * Web : l'écran d'ouverture est déjà dans la page (app/+html.tsx). On se contente de l'effacer en fondu quand l'app est
 * prête. Rien n'est rendu par React : l'hydratation n'est pas concernée.
 */
export function OpeningScreen({ ready }: OpeningScreenProps) {
  useEffect(() => {
    if (!ready) return;
    const hide = () => document.getElementById('ia-ouverture')?.classList.add('ia-fini');
    // Sur le web, useFonts répond « prêt » dès que les polices sont déclarées : on attend aussi leurs fichiers.
    Promise.all(Object.values(Fonts).map((family) => document.fonts.load(`1em ${family}`))).then(hide, hide);
  }, [ready]);
  return null;
}
