// Réglages : « Mes IA pour le Master et les chantiers ». Liste les IA connectées sur les moteurs de l'utilisateur avec
// chacun de leurs modèles et un conseil. On conseille sans bloquer, sauf pour les chantiers : une IA qui ne peut pas
// modifier les fichiers du projet est visible mais grisée, avec son explication.
import {
  type AiAdvice,
  type AiLevel,
  type AiOption,
  type AiRole,
  AI_ROLE_LABELS,
  aiName,
  aiOptions,
  bestAi,
  profileDetail,
  resolveAi,
  type SavedAi,
  savedChoice,
  shortProfileLabel,
  WORKER_EXCEPTION_NOTE,
} from '@ia-master/core';
import { Link } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { PRESSED, WEB_PRESS } from '@/constants/motion';
import { Accent, Radius, Spacing, Tap } from '@/constants/theme';
import { useEngines } from '@/hooks/use-engines';
import { useOptimisticSave } from '@/hooks/use-optimistic-save';
import { useTheme } from '@/hooks/use-theme';
import { saveAiChoice, useAiChoice } from '@/lib/ai-choices';

/** Couleur du badge d'après le conseil. Le mot du badge dit déjà tout : la couleur n'est qu'un renfort. */
const LEVEL_COLOR: Record<AiLevel, string> = {
  conseille: Accent.success,
  bien: Accent.success,
  correct: Accent.warning,
  deconseille: Accent.danger,
  bientot: Accent.muted,
  impossible: Accent.muted,
};

const ROLE_INTRO: Record<AiRole, string> = {
  master: 'Il discute avec toi, découpe le travail et écrit les prompts des chantiers. Sans choix de ta part : Claude Opus.',
  worker: 'Elles écrivent le code dans ton dépôt. Sans choix de ta part : Claude Sonnet.',
};

export function AiRolesCard() {
  const { targets, loading } = useEngines();
  const saved = useAiChoice();
  const profiles = useMemo(() => targets.map((t) => t.profile), [targets]);

  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="smallBold" role="heading">
        Mes IA pour le Master et les chantiers
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Choisis quelle IA connectée fait ton Master, et laquelle fait tes chantiers. IA Master te conseille, mais te laisse décider.
      </ThemedText>
      {loading || saved.loading ? (
        <>
          <ThemedText type="small" themeColor="textSecondary">
            Recherche de tes IA…
          </ThemedText>
          <Skeleton count={4} height={72} />
        </>
      ) : profiles.length === 0 ? (
        <NoAi />
      ) : (
        <>
          <RoleSection role="master" profiles={profiles} row={saved.data} onSaved={saved.reload} />
          <RoleSection role="worker" profiles={profiles} row={saved.data} onSaved={saved.reload} />
        </>
      )}
      {saved.error && <ThemedText style={styles.danger}>{saved.error}</ThemedText>}
    </ThemedView>
  );
}

/** Aucune IA prête : comment en ajouter. */
function NoAi() {
  return (
    <View style={styles.notice} accessible role="alert">
      <ThemedText type="smallBold">Aucune IA n’est connectée pour l’instant.</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Pour en ajouter : 1. Allume ton serveur IA ou ton moteur (
        <Link href="/reglages/serveur" withAnchor>
          <ThemedText type="linkPrimary">Serveur et comptes</ThemedText>
        </Link>
        ). 2. Connecte Claude avec ton
        abonnement payant, ou ajoute Groq ou OpenRouter avec une clé gratuite (bouton « Ajouter une IA » dans le choix d’IA d’une
        discussion). Elles apparaîtront ici.
      </ThemedText>
    </View>
  );
}

type SectionProps = {
  role: AiRole;
  profiles: Parameters<typeof aiOptions>[1];
  row: Parameters<typeof savedChoice>[0];
  onSaved: () => Promise<void>;
};

function RoleSection({ role, profiles, row, onSaved }: SectionProps) {
  // Le choix touché s'affiche tout de suite ; il revient en arrière si l'enregistrement échoue.
  const choiceSave = useOptimisticSave<SavedAi | null>(savedChoice(row, role));
  const { value: saved, error } = choiceSave;
  const resolved = resolveAi(role, profiles, saved);
  const options = aiOptions(role, profiles);
  const best = bestAi(role, profiles);
  const [done, setDone] = useState<string | null>(null);

  async function save(choice: SavedAi | null, message: string) {
    setDone(null);
    const ok = await choiceSave.save(choice, async (value) => {
      await saveAiChoice(role, value);
      await onSaved();
    });
    if (ok) setDone(message);
  }

  const groups = profiles.filter((p) => p.ready).map((p) => ({ profile: p, options: options.filter((o) => o.profile.id === p.id) }));
  const isCurrent = (o: AiOption) => resolved.ok && resolved.profile.id === o.profile.id && resolved.model === o.model;
  const label = AI_ROLE_LABELS[role];

  return (
    <View style={styles.section}>
      <ThemedText type="smallBold" role="heading">
        {label}
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        {ROLE_INTRO[role]}
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Pour Claude, le compte (1 ou 2) est choisi automatiquement selon tes limites ; ton choix fixe le modèle.
      </ThemedText>
      {role === 'worker' && (
        <ThemedText type="small" themeColor="textSecondary">
          {WORKER_EXCEPTION_NOTE}
        </ThemedText>
      )}

      {groups.map((g) => (
        <View key={g.profile.id} style={styles.group}>
          <ThemedText type="label" themeColor="textSecondary">
            {shortProfileLabel(g.profile.label)}
            {profileDetail(g.profile.label) ? ` · ${profileDetail(g.profile.label)}` : ''}
          </ThemedText>
          {g.options.map((o) => (
            <OptionRow
              key={`${o.profile.id}:${o.model}`}
              option={o}
              current={isCurrent(o)}
              onPress={() => save({ tool: o.profile.tool, profileId: o.profile.id, model: o.model }, `${aiName(o.profile, o.model)} enregistré pour ${label.toLowerCase()}.`)}
            />
          ))}
        </View>
      ))}

      {resolved.ok ? (
        <ThemedText type="small" themeColor="textSecondary" aria-live="polite">
          {saved ? 'Choisi' : 'Réglage par défaut'} : {aiName(resolved.profile, resolved.model)}.
        </ThemedText>
      ) : (
        <View style={styles.notice} accessible role="alert">
          <ThemedText type="small">{resolved.message}</ThemedText>
        </View>
      )}
      {resolved.ok && resolved.notice && (
        <View style={styles.warning} accessible role="alert">
          <ThemedText type="small">{resolved.notice}</ThemedText>
        </View>
      )}

      {/* Choix déconseillé : on explique pourquoi et on propose mieux, sans empêcher de garder ce choix. */}
      {resolved.ok && resolved.advice.level === 'deconseille' && (
        <View style={styles.warning} accessible role="alert">
          <ThemedText type="small">{resolved.advice.text}</ThemedText>
          {best && best.advice.rank > resolved.advice.rank && (
            <>
              <ThemedText type="small" themeColor="textSecondary">
                Mieux : {aiName(best.profile, best.model)} ({best.advice.badge.toLowerCase()}). Tu peux garder ton choix si tu préfères.
              </ThemedText>
              <Button
                variant="outline"
                label={`Prendre ${aiName(best.profile, best.model)}`}
                onPress={() => save({ tool: best.profile.tool, profileId: best.profile.id, model: best.model }, `${aiName(best.profile, best.model)} enregistré pour ${label.toLowerCase()}.`)}
              />
            </>
          )}
        </View>
      )}

      {saved && (
        <Button variant="secondary" label="Revenir au réglage par défaut" onPress={() => save(null, 'Réglage par défaut rétabli.')} />
      )}
      {done && (
        <ThemedText type="small" style={styles.success} aria-live="polite">
          {done}
        </ThemedText>
      )}
      {error && <ThemedText style={styles.danger}>{error}</ThemedText>}
    </View>
  );
}

function OptionRow({ option, current, onPress }: { option: AiOption; current: boolean; onPress: () => void }) {
  const theme = useTheme();
  const advice: AiAdvice = option.advice;
  const off = !advice.selectable;
  const name = aiName(option.profile, option.model);
  return (
    <Pressable
      {...WEB_PRESS}
      role="radio"
      aria-checked={current}
      aria-disabled={off}
      aria-label={`${name}. ${advice.badge}. ${advice.text}${current ? ' Choix actuel.' : ''}`}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [
        styles.option,
        { borderColor: current ? Accent.primary : theme.border, backgroundColor: theme.background },
        current && styles.optionCurrent,
        off && styles.off,
        pressed && styles.pressed,
      ]}>
      <View style={styles.optionHead}>
        <ThemedText type="smallBold" style={styles.optionName}>
          {current ? '✓ ' : ''}
          {option.modelLabel && option.profile.tool === 'claude' ? option.modelLabel : name}
        </ThemedText>
        <View style={[styles.badge, { borderColor: LEVEL_COLOR[advice.level] }]}>
          <ThemedText type="label" style={{ color: LEVEL_COLOR[advice.level] }}>
            {advice.badge}
          </ThemedText>
        </View>
      </View>
      <ThemedText type="small" themeColor="textSecondary">
        {advice.text}
      </ThemedText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.two },
  section: { gap: Spacing.two, paddingTop: Spacing.two },
  group: { gap: Spacing.two },
  // Zone touchable d'au moins 44 px ; le texte passe à la ligne sur un écran de 360 px.
  option: { ...Tap, gap: Spacing.one, padding: Spacing.two, borderRadius: Radius.medium, borderWidth: 1, justifyContent: 'flex-start' },
  optionCurrent: { borderWidth: 2 },
  optionHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two },
  optionName: { flexShrink: 1, flexGrow: 1, flexBasis: 140 },
  badge: { borderWidth: 1, borderRadius: Radius.small, paddingHorizontal: Spacing.two, paddingVertical: Spacing.half },
  off: { opacity: 0.5 },
  pressed: PRESSED.soft,
  notice: { gap: Spacing.one, padding: Spacing.two, borderRadius: Radius.medium, borderWidth: 1, borderColor: Accent.muted },
  warning: { gap: Spacing.two, padding: Spacing.two, borderRadius: Radius.medium, borderWidth: 1, borderColor: Accent.warning, alignItems: 'flex-start' },
  danger: { color: Accent.danger },
  success: { color: Accent.success },
});
