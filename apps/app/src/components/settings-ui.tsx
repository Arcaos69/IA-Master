// Briques communes des rubriques de Réglages : un bloc (titre + une phrase au plus), une ligne de réglage (état à gauche,
// action à droite), un bouton qui déplie et les encadrés d'avis. Ce qui se déplie porte aria-expanded, et le bouton reste
// en place quand le contenu s'ouvre ou se ferme : le clavier garde son focus.
import { useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Touchable } from '@/components/ui/touchable';
import { Accent, Radius, Spacing, Tap } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export function SettingsBlock({ title, intro, children }: { title: string; intro?: ReactNode; children?: ReactNode }) {
  return (
    <ThemedView type="backgroundElement" style={styles.block}>
      <ThemedText type="smallBold" role="heading">
        {title}
      </ThemedText>
      {intro && <Hint>{intro}</Hint>}
      {children}
    </ThemedView>
  );
}

/** Texte secondaire court. */
export function Hint({ children }: { children: ReactNode }) {
  return (
    <ThemedText type="small" themeColor="textSecondary">
      {children}
    </ThemedText>
  );
}

type RowProps = {
  title: ReactNode;
  detail?: ReactNode;
  leading?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
};

/** Une ligne de réglage : nom et état, puis l'action. L'action passe à la ligne quand l'écran est étroit. */
export function SettingsRow({ title, detail, leading, action, children }: RowProps) {
  const theme = useTheme();
  return (
    <View style={[styles.row, { borderTopColor: theme.border }]}>
      <View style={styles.rowHead}>
        <View style={styles.rowText}>
          {leading}
          <View style={styles.rowLabels}>
            <ThemedText type="smallBold">{title}</ThemedText>
            {detail && <Hint>{detail}</Hint>}
          </View>
        </View>
        {action && <View style={styles.actions}>{action}</View>}
      </View>
      {children}
    </View>
  );
}

type ExpandProps = {
  label: string;
  expanded: boolean;
  onPress: () => void;
  /** Nom lu par le lecteur d'écran : il doit contenir le texte visible. */
  'aria-label'?: string;
  variant?: 'link' | 'button';
  ref?: Ref<ComponentRef<typeof View>>;
};

/** Bouton qui ouvre ou ferme un contenu (liste, formulaire, explication). */
export function ExpandButton({ label, expanded, onPress, variant = 'link', ref, 'aria-label': ariaLabel }: ExpandProps) {
  const theme = useTheme();
  return (
    <Touchable
      {...{ ref }}
      role="button"
      aria-expanded={expanded}
      aria-label={ariaLabel ?? label}
      onPress={onPress}
      style={[styles.expand, variant === 'button' && [styles.expandButton, { borderColor: theme.border }]]}>
      <ThemedText type="smallBold" themeColor="accentText">
        {label} {expanded ? '▴' : '▾'}
      </ThemedText>
    </Touchable>
  );
}

/** Contenu à la demande, fermé au départ sauf `defaultOpen`. */
export function Disclosure({
  label = 'En savoir plus',
  about,
  defaultOpen = false,
  children,
}: {
  label?: string;
  /** Sujet, lu par le lecteur d'écran après le texte visible : « En savoir plus : les chantiers ». */
  about?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <View style={styles.disclosure}>
      <ExpandButton label={label} aria-label={about ? `${label} : ${about}` : label} expanded={open} onPress={() => setOpen((v) => !v)} />
      {open && <View style={styles.content}>{children}</View>}
    </View>
  );
}

const TONE = { danger: Accent.danger, warning: Accent.warning, info: Accent.muted } as const;

/** Encadré d'avis. `alert` : annoncé par le lecteur d'écran. */
export function Notice({ tone = 'info', alert, children }: { tone?: keyof typeof TONE; alert?: boolean; children: ReactNode }) {
  return (
    <View style={[styles.notice, { borderColor: TONE[tone] }]} accessible={alert} role={alert ? 'alert' : undefined}>
      {children}
    </View>
  );
}

/** Succès discret et erreur claire, après une action enregistrée tout de suite. */
export function SaveStatus({ done, error }: { done?: string | null; error?: string | null }) {
  return (
    <>
      {done && (
        <ThemedText type="small" style={styles.success} aria-live="polite">
          {done}
        </ThemedText>
      )}
      {error && (
        <ThemedText type="small" style={styles.danger} role="alert">
          {error}
        </ThemedText>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  block: { padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.two },
  row: { gap: Spacing.two, paddingTop: Spacing.two, borderTopWidth: StyleSheet.hairlineWidth },
  rowHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  rowText: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, flexGrow: 1, flexShrink: 1, flexBasis: 170 },
  rowLabels: { flexShrink: 1 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  expand: { ...Tap, alignSelf: 'flex-start' },
  expandButton: { paddingHorizontal: Spacing.three, borderWidth: 1, borderRadius: Radius.medium, alignItems: 'center' },
  disclosure: { gap: Spacing.one },
  content: { gap: Spacing.two },
  notice: { gap: Spacing.two, padding: Spacing.two, borderRadius: Radius.medium, borderWidth: 1, alignItems: 'flex-start' },
  success: { color: Accent.success },
  danger: { color: Accent.danger },
});
