import type { CiState } from '@ia-master/core';
import { View } from 'react-native';

import { Accent } from '@/constants/theme';

/** Couleur et texte de l'état des tests (CI) : la pastille se lit aussi sans couleur, grâce au libellé. */
export const CI_LOOK: Record<CiState, { color: string | null; label: string }> = {
  success: { color: Accent.success, label: 'Tests réussis' },
  failure: { color: Accent.danger, label: 'Tests en échec' },
  pending: { color: Accent.warning, label: 'Tests en cours' },
  none: { color: null, label: 'Pas de tests automatiques' },
};

/** Pastille ronde de l'état des tests ; un simple contour quand il n'y en a pas. */
export function CiPill({ state, size = 10, label }: { state: CiState; size?: number; label?: string }) {
  const { color } = CI_LOOK[state];
  return (
    <View
      role={label ? 'img' : undefined}
      aria-label={label}
      style={[
        { width: size, height: size, borderRadius: size / 2 },
        color ? { backgroundColor: color } : { borderWidth: 1.5, borderColor: Accent.muted },
      ]}
    />
  );
}
