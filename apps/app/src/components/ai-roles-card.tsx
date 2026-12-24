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
  sortAiGroups,
  WORKER_EXCEPTION_NOTE,
} from '@ia-master/core';
import { Link } from 'expo-router';
import { useMemo, useRef, useState, type ComponentRef } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Disclosure, ExpandButton, Hint, Notice, SaveStatus, SettingsBlock, SettingsRow } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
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

const ROLE_ABOUT: Record<AiRole, string> = {
  master: 'Le Master discute avec toi, découpe le travail et écrit les prompts des chantiers. Par défaut : Claude Opus.',
  worker: 'Les chantiers écrivent le code dans ton dépôt. Par défaut : Claude Sonnet.',
};

const ROLE_OF: Record<AiRole, string> = { master: 'du Master', worker: 'des chantiers' };

export function AiRolesCard() {
  const { targets, loading } = useEngines();
  const saved = useAiChoice();
  const profiles = useMemo(() => targets.map((t) => t.profile), [targets]);
  // Une seule liste ouverte à la fois.
  const [open, setOpen] = useState<AiRole | null>(null);
  const section = (role: AiRole) => (
    <RoleSection
      role={role}
      profiles={profiles}
      row={saved.data}
      onSaved={saved.reload}
      open={open === role}
      onOpen={(value) => setOpen(value ? role : null)}
    />
  );

  return (
    <SettingsBlock title="Mes IA pour le Master et les chantiers" intro="Choisis qui fait quoi : c’est enregistré tout de suite.">
      {loading || saved.loading ? (
        <>
          <Hint>Recherche de tes IA…</Hint>
          <Skeleton count={2} height={72} />
        </>
      ) : profiles.length === 0 ? (
        <NoAi />
      ) : (
        <>
          {section('master')}
          {section('worker')}
          <Disclosure about="les IA du Master et des chantiers">
            <Hint>{ROLE_ABOUT.master}</Hint>
            <Hint>{ROLE_ABOUT.worker}</Hint>
            <Hint>Pour Claude, le compte (1 ou 2) est choisi automatiquement selon tes limites ; ton choix fixe le modèle.</Hint>
            <Hint>IA Master te conseille, mais te laisse décider. {WORKER_EXCEPTION_NOTE}</Hint>
          </Disclosure>
        </>
      )}
      <SaveStatus error={saved.error} />
    </SettingsBlock>
  );
}

/** Aucune IA prête : comment en ajouter. */
function NoAi() {
  return (
    <Notice alert>
      <ThemedText type="smallBold">Aucune IA n’est connectée pour l’instant.</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Allume ton serveur IA ou ton moteur (
        <Link href="/reglages/serveur" withAnchor>
          <ThemedText type="linkPrimary">Serveur et comptes</ThemedText>
        </Link>
        ), puis connecte Claude avec ton abonnement payant, ou ajoute Groq ou OpenRouter avec une clé gratuite (« Ajouter une
        IA » dans le choix d’IA d’une discussion).
      </ThemedText>
    </Notice>
  );
}

type SectionProps = {
  role: AiRole;
  profiles: Parameters<typeof aiOptions>[1];
  row: Parameters<typeof savedChoice>[0];
  onSaved: () => Promise<void>;
  open: boolean;
  onOpen: (open: boolean) => void;
};

function RoleSection({ role, profiles, row, onSaved, open, onOpen }: SectionProps) {
  const changeButton = useRef<ComponentRef<typeof View>>(null);
  // Le choix touché s'affiche tout de suite ; il revient en arrière si l'enregistrement échoue.
  const choiceSave = useOptimisticSave<SavedAi | null>(savedChoice(row, role));
  const { value: saved, error } = choiceSave;
  const resolved = resolveAi(role, profiles, saved);
  const options = aiOptions(role, profiles);
  const best = bestAi(role, profiles);
  const [done, setDone] = useState<string | null>(null);

  async function save(choice: SavedAi | null, message: string) {
    setDone(null);
    // La liste (ou l'avis) qui portait le bouton touché disparaît : le focus revient sur « Changer ».
    onOpen(false);
    changeButton.current?.focus?.();
    const ok = await choiceSave.save(choice, async (value) => {
      await saveAiChoice(role, value);
      await onSaved();
    });
    if (ok) setDone(message);
  }

  const groups = sortAiGroups(options);
  const isCurrent = (o: AiOption) => resolved.ok && resolved.profile.id === o.profile.id && resolved.model === o.model;
  const label = AI_ROLE_LABELS[role];
  const current = resolved.ok ? `${aiName(resolved.profile, resolved.model)}${saved ? '' : ' · par défaut'}` : 'Aucune IA prête';

  return (
    <SettingsRow
      title={label}
      detail={<ThemedText type="small" themeColor="textSecondary" aria-live="polite">{current}</ThemedText>}
      action={
        <ExpandButton
          ref={changeButton}
          variant="button"
          label={open ? 'Fermer' : 'Changer'}
          aria-label={`${open ? 'Fermer la liste' : 'Changer l’IA'} ${ROLE_OF[role]}`}
          expanded={open}
          onPress={() => onOpen(!open)}
        />
      }>
      {!resolved.ok && (
        <Notice alert>
          <ThemedText type="small">{resolved.message}</ThemedText>
        </Notice>
      )}
      {resolved.ok && resolved.notice && (
        <Notice tone="warning" alert>
          <ThemedText type="small">{resolved.notice}</ThemedText>
        </Notice>
      )}

      {/* Choix déconseillé : on explique pourquoi et on propose mieux, sans empêcher de garder ce choix. */}
      {resolved.ok && resolved.advice.level === 'deconseille' && (
        <Notice tone="warning" alert>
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
        </Notice>
      )}
      <SaveStatus done={done} error={error} />

      {open && (
        <View style={styles.list}>
          {saved && (
            <Button variant="secondary" label="Revenir au réglage par défaut" onPress={() => save(null, 'Réglage par défaut rétabli.')} />
          )}
          <View role="radiogroup" aria-label={`IA ${ROLE_OF[role]}`} style={styles.list}>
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
                    onPress={() =>
                      save({ tool: o.profile.tool, profileId: o.profile.id, model: o.model }, `${aiName(o.profile, o.model)} enregistré pour ${label.toLowerCase()}.`)
                    }
                  />
                ))}
              </View>
            ))}
          </View>
        </View>
      )}
    </SettingsRow>
  );
}

function OptionRow({ option, current, onPress }: { option: AiOption; current: boolean; onPress: () => void }) {
  const theme = useTheme();
  const advice: AiAdvice = option.advice;
  const off = !advice.selectable;
  const name = aiName(option.profile, option.model);
  // L'explication longue seulement quand elle sert : choix actuel, déconseillé ou impossible.
  const explain = current || off || advice.level === 'deconseille';
  return (
    <Pressable
      {...WEB_PRESS}
      role="radio"
      aria-checked={current}
      aria-disabled={off}
      aria-label={`${name}. ${advice.badge}.${explain ? ` ${advice.text}` : ''}${current ? ' Choix actuel.' : ''}`}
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
      {explain && <Hint>{advice.text}</Hint>}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  list: { gap: Spacing.two },
  group: { gap: Spacing.two },
  // Zone touchable d'au moins 44 px ; le texte passe à la ligne sur un écran de 360 px.
  option: { ...Tap, gap: Spacing.one, padding: Spacing.two, borderRadius: Radius.medium, borderWidth: 1, justifyContent: 'flex-start' },
  optionCurrent: { borderWidth: 2 },
  optionHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two },
  optionName: { flexShrink: 1, flexGrow: 1, flexBasis: 140 },
  badge: { borderWidth: 1, borderRadius: Radius.small, paddingHorizontal: Spacing.two, paddingVertical: Spacing.half },
  off: { opacity: 0.5 },
  pressed: PRESSED.soft,
});
