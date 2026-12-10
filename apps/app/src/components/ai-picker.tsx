import {
  CLAUDE_SWITCH_SETTINGS,
  claudeFiveHourPct,
  claudeUsageLine,
  profileDetail,
  shortModelLabel,
  shortProfileLabel,
  type ChatTarget,
} from '@ia-master/core';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';

import { OnlineDot } from '@/components/engine-status';
import { ThemedText } from '@/components/themed-text';
import { Chip } from '@/components/ui/chip';
import { Accent, Radius, Spacing } from '@/constants/theme';
import { useQuotas } from '@/hooks/use-quotas';
import { useTheme } from '@/hooks/use-theme';

export const targetKey = (t: ChatTarget) => `${t.engineId}/${t.profile.id}`;

type Choice = { key: string; model: string };

type Props = {
  targets: ChatTarget[];
  choice: Choice | null;
  onChange: (choice: Choice) => void;
  /** Dans une rangée d'outils (zone de saisie) : la liste s'ouvre au-dessus du bouton sans pousser le reste. */
  compact?: boolean;
};

/**
 * Choix de l'IA en un seul bouton compact (« Claude 1 · Opus ▾ »).
 * Le toucher ouvre la liste des comptes puis, pour le compte choisi, ses modèles.
 */
export function AiPicker({ targets, choice, onChange, compact }: Props) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const current = targets.find((t) => targetKey(t) === choice?.key);
  const model = current?.profile.models.find((m) => m.id === choice?.model);
  const summary = current
    ? `${shortProfileLabel(current.profile.label)}${model && model.id ? ` · ${shortModelLabel(model.label)}` : ''}`
    : 'Choisir une IA';

  function pickAccount(t: ChatTarget) {
    const keepModel = t.profile.models.some((m) => m.id === choice?.model);
    const next = { key: targetKey(t), model: keepModel ? choice!.model : (t.profile.models[0]?.id ?? '') };
    onChange(next);
    // Un seul modèle possible : rien d'autre à choisir.
    if (t.profile.models.length <= 1) setOpen(false);
  }

  return (
    <View style={[styles.wrapper, compact && styles.wrapperCompact]}>
      {open && (
        <Animated.View
          entering={FadeIn.duration(150)}
          exiting={FadeOut.duration(100)}
          style={[
            styles.panel,
            compact && styles.panelCompact,
            { backgroundColor: theme.backgroundElement, borderColor: theme.border },
          ]}>
          <ThemedText type="label" themeColor="textSecondary">
            Compte
          </ThemedText>
          <AccountList targets={targets} selectedKey={choice?.key} onPick={pickAccount} />
          {current && current.profile.models.length > 1 && (
            <>
              <ThemedText type="label" themeColor="textSecondary" style={styles.modelsTitle}>
                Modèle
              </ThemedText>
              <View style={styles.models}>
                {current.profile.models.map((m) => (
                  <Chip
                    key={m.id || 'defaut'}
                    label={shortModelLabel(m.label)}
                    selected={choice?.model === m.id}
                    onPress={() => {
                      onChange({ key: targetKey(current), model: m.id });
                      setOpen(false);
                    }}
                  />
                ))}
              </View>
            </>
          )}
        </Animated.View>
      )}
      <Pressable
        role="button"
        aria-expanded={open}
        aria-label={`IA : ${summary}. Changer`}
        onPress={() => setOpen((v) => !v)}
        style={({ pressed }) => [styles.trigger, { borderColor: theme.border }, pressed && styles.pressed]}>
        {current && <OnlineDot online={current.online} />}
        <ThemedText type="smallBold" numberOfLines={1} style={styles.triggerText}>
          {summary}
        </ThemedText>
        <ThemedText type="small" style={{ color: theme.accentText }}>
          {open ? '▴' : '▾'}
        </ThemedText>
      </Pressable>
    </View>
  );
}

type AccountListProps = {
  targets: ChatTarget[];
  selectedKey: string | undefined;
  onPick: (target: ChatTarget) => void;
};

/** Comptes avec leur utilisation Claude. Rendu liste ouverte seulement : le suivi des quotas ne vit que là. */
function AccountList({ targets, selectedKey, onPick }: AccountListProps) {
  const theme = useTheme();
  const { readings, now } = useQuotas();

  return targets.map((t) => {
    const selected = targetKey(t) === selectedKey;
    const detail = profileDetail(t.profile.label);
    const claude = t.profile.tool === 'claude';
    const usage = claude ? claudeUsageLine(readings, t.profile.id, now) : null;
    const nearlyFull = claude && (claudeFiveHourPct(readings, t.profile.id, now) ?? 0) >= CLAUDE_SWITCH_SETTINGS.switchAtUsedPct;
    return (
      <Pressable
        key={targetKey(t)}
        role="radio"
        aria-checked={selected}
        aria-label={shortProfileLabel(t.profile.label)}
        onPress={() => onPick(t)}
        style={({ pressed }) => [
          styles.account,
          selected && { backgroundColor: theme.backgroundSelected },
          pressed && styles.pressed,
        ]}>
        <OnlineDot online={t.online} />
        <View style={styles.accountText}>
          <ThemedText type="smallBold">{shortProfileLabel(t.profile.label)}</ThemedText>
          {(detail || !t.online) && (
            <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
              {t.online ? detail : 'hors ligne : le message partira à son retour'}
            </ThemedText>
          )}
          {usage && (
            <ThemedText
              type="small"
              themeColor="textSecondary"
              numberOfLines={1}
              style={nearlyFull && { color: Accent.warning }}>
              {usage}
            </ThemedText>
          )}
        </View>
        {selected && <View style={styles.tick} />}
      </Pressable>
    );
  });
}

const styles = StyleSheet.create({
  wrapper: { gap: Spacing.two, alignItems: 'flex-start' },
  wrapperCompact: { position: 'relative', flexShrink: 1, minWidth: 0 },
  // Largeur fixe (pas de maxWidth en %, qui se mesurerait sur le petit bouton) : elle tient sur un téléphone.
  panelCompact: { position: 'absolute', bottom: '100%', left: 0, width: 270, marginBottom: Spacing.two, zIndex: 20 },
  panel: {
    alignSelf: 'stretch',
    borderWidth: 1,
    borderRadius: Radius.large,
    padding: Spacing.three,
    gap: Spacing.one,
  },
  account: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    minHeight: 48,
    paddingHorizontal: Spacing.two,
    borderRadius: Radius.medium,
  },
  accountText: { flex: 1, minWidth: 0 },
  tick: { width: 8, height: 8, borderRadius: 2, backgroundColor: Accent.primary },
  modelsTitle: { marginTop: Spacing.two },
  models: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  trigger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    minHeight: 36,
    maxWidth: '100%',
    paddingHorizontal: Spacing.three,
    borderRadius: Radius.medium,
    borderWidth: 1,
  },
  triggerText: { flexShrink: 1 },
  pressed: { opacity: 0.7 },
});
