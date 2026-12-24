import {
  AGENT_STYLE_KEYS,
  AGENT_STYLE_LABELS,
  APRON_COLORS,
  BODY_COLORS,
  DEFAULT_AGENT_STYLES,
  accessoriesFor,
  resolveAgentLook,
  sameStyle,
  type AgentStyleKey,
} from '@ia-master/core';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { PixelAgent } from '@/components/pixel-agent';
import { ExpandButton, SettingsBlock } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Spacing, Touch } from '@/constants/theme';
import { useAgentStyles } from '@/hooks/use-agent-styles';
import { useTheme } from '@/hooks/use-theme';

const LETTERS: Record<AgentStyleKey, 'O' | 'S' | 'H' | null> = { master: null, opus: 'O', sonnet: 'S', haiku: 'H' };

type SwatchProps = { label: string; color: string; selected: boolean; onPress: () => void };

/** Pastille de couleur : zone touchable de 44 px autour d'un carré de 32 px. */
function Swatch({ label, color, selected, onPress }: SwatchProps) {
  const theme = useTheme();
  return (
    <Pressable
      role="radio"
      accessibilityRole="radio"
      aria-checked={selected}
      accessibilityState={{ selected, checked: selected }}
      aria-label={label}
      onPress={onPress}
      style={({ pressed }) => [styles.touch, pressed && styles.pressed]}>
      <View
        style={[
          styles.swatch,
          { backgroundColor: color, borderColor: selected ? theme.text : theme.border, borderWidth: selected ? 3 : 1 },
        ]}
      />
    </Pressable>
  );
}

/** Réglages › Apparence des agents : couleur du corps, du tablier et accessoire de chaque personnage, appliqués tout de suite. */
export function AgentAppearanceCard() {
  const { styles: choices, setStyle, resetStyle } = useAgentStyles();
  const theme = useTheme();
  // Un seul personnage ouvert à la fois.
  const [open, setOpen] = useState<AgentStyleKey | null>(null);

  return (
    <SettingsBlock title="Apparence des agents" intro="Le changement se voit tout de suite sur l’écran Agents.">
      {AGENT_STYLE_KEYS.map((key) => {
        const style = choices[key];
        const master = key === 'master';
        const original = sameStyle(style, DEFAULT_AGENT_STYLES[key]);
        const shownAccessory = resolveAgentLook(style, master).accessory.id;
        const name = AGENT_STYLE_LABELS[key];
        return (
          <View key={key} style={[styles.agent, { borderColor: theme.border }]}>
            <View style={styles.head}>
              <View style={[styles.preview, { backgroundColor: theme.background, borderColor: theme.border }]} aria-label={`Aperçu : ${name}`}>
                <PixelAgent px={5} pose={master ? 'idle' : 'working'} master={master} digit={master ? null : '1'} letter={LETTERS[key]} style={style} />
              </View>
              <View>
                <ThemedText type="smallBold">{name}</ThemedText>
                <ExpandButton
                  label={open === key ? 'Fermer' : 'Personnaliser'}
                  aria-label={open === key ? `Fermer les choix : ${name}` : `Personnaliser : ${name}`}
                  expanded={open === key}
                  onPress={() => setOpen((current) => (current === key ? null : key))}
                />
              </View>
            </View>

            {open === key && (
              <>
                <ThemedText type="small" themeColor="textSecondary">
                  Couleur du corps
                </ThemedText>
                <View role="radiogroup" aria-label={`Couleur du corps : ${name}`} style={styles.row}>
                  {BODY_COLORS.map((c) => (
                    <Swatch key={c.id} label={c.label} color={c.main} selected={style.body === c.id} onPress={() => setStyle(key, { body: c.id })} />
                  ))}
                </View>

                <ThemedText type="small" themeColor="textSecondary">
                  Couleur du tablier
                </ThemedText>
                <View role="radiogroup" aria-label={`Couleur du tablier : ${name}`} style={styles.row}>
                  {APRON_COLORS.map((c) => (
                    <Swatch key={c.id} label={c.label} color={c.color} selected={style.apron === c.id} onPress={() => setStyle(key, { apron: c.id })} />
                  ))}
                </View>

                <ThemedText type="small" themeColor="textSecondary">
                  Accessoire
                </ThemedText>
                <View role="radiogroup" aria-label={`Accessoire : ${name}`} style={styles.row}>
                  {accessoriesFor(key).map((a) => (
                    <Chip key={a.id} label={a.label} selected={shownAccessory === a.id} onPress={() => setStyle(key, { accessory: a.id })} />
                  ))}
                </View>

                {!original && <Button variant="secondary" label="Revenir au style d’origine" onPress={() => resetStyle(key)} />}
              </>
            )}
          </View>
        );
      })}
    </SettingsBlock>
  );
}

const styles = StyleSheet.create({
  agent: { borderTopWidth: 1, paddingTop: Spacing.three, gap: Spacing.one },
  head: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  // Le personnage fait 80 px (90 pour le Master) : on lui garde une place fixe.
  preview: { width: 100, height: 100, borderRadius: 50, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
  touch: { minWidth: Touch, minHeight: Touch, alignItems: 'center', justifyContent: 'center' },
  swatch: { width: 32, height: 32, borderRadius: 16 },
  pressed: { opacity: 0.7 },
});
