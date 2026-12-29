import {
  adviseClaudeAccount,
  claudeAccountNote,
  claudeFullestWindow,
  claudeUsageLine,
  effectiveSwitchSettings,
  effortLabelFr,
  effortShortFr,
  focusFromChoice,
  profileDetail,
  shortModelLabel,
  shortProfileLabel,
  urgenceFromChoice,
  type ChatEffort,
  type ChatTarget,
  type ClaudeSwitchSettings,
  type QuotaReading,
} from '@ia-master/core';
import { Link } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';

import { OnlineDot } from '@/components/engine-status';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Accent, Radius, Spacing, Tap, Touch } from '@/constants/theme';
import { useQuotas } from '@/hooks/use-quotas';
import { useAiChoice } from '@/lib/ai-choices';
import { useTheme } from '@/hooks/use-theme';

export const targetKey = (t: ChatTarget) => `${t.engineId}/${t.profile.id}`;

type Choice = { key: string; model: string };

/** Mesures de la pastille, pour savoir si le niveau de réflexion y tient. */
const PILL_PADDING = Spacing.two;
const LINE_GAP = 6;
const CHEVRON_WIDTH = 10;
/** Point « hors ligne » (OnlineDot). */
const DOT_WIDTH = 10;

type Props = {
  targets: ChatTarget[];
  choice: Choice | null;
  onChange: (choice: Choice) => void;
  /** Dans une rangée d'outils (zone de saisie) : la liste s'ouvre au-dessus du bouton sans pousser le reste. */
  compact?: boolean;
  /** Lien « + Ajouter une IA » (pas dans une conversation réservée à Claude). */
  canAddAi?: boolean;
  /** Niveau de réflexion, affiché en gris à côté du modèle. */
  effort?: ChatEffort;
};

/**
 * Choix de l'IA en une seule pastille (« Opus Moyen » ; sur grand écran « Claude 1 · Opus Moyen »).
 * Le toucher ouvre la liste des comptes puis, pour le compte choisi, ses modèles.
 */
export function AiPicker({ targets, choice, onChange, compact, canAddAi, effort }: Props) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const window = useWindowDimensions();
  // La liste tient dans l'écran (clavier ouvert compris) et défile au-delà.
  const panelHeight = Math.max(160, Math.min(480, Math.round(window.height - 260)));
  const panelWidth = Math.min(300, window.width - 56);
  const current = targets.find((t) => targetKey(t) === choice?.key);
  const model = current?.profile.models.find((m) => m.id === choice?.model);
  const summary = current
    ? `${shortProfileLabel(current.profile.label)}${model && model.id ? ` · ${shortModelLabel(model.label)}` : ''}`
    : 'Choisir une IA';
  // Dans la pastille, le modèle d'abord ; sur téléphone le compte la quitte pour que le modèle ne soit pas coupé.
  const modelName = model?.id ? shortModelLabel(model.label) : null;
  const pill = current && modelName && window.width < 480 ? modelName : summary;
  const offline = current && !current.online;
  const effortName = effort ? effortShortFr(effort) : null;
  // Largeur offerte à la pastille, et largeur qu'il faudrait au modèle suivi du niveau, mesurées à part : la réflexion
  // n'est affichée que si elle tient en entier, sinon la pastille se resserre sur le modèle seul.
  const [room, setRoom] = useState(0);
  const [wanted, setWanted] = useState(0);
  const chrome = 2 * PILL_PADDING + LINE_GAP + CHEVRON_WIDTH + (offline ? DOT_WIDTH + LINE_GAP : 0);
  const showEffort = !!effortName && wanted > 0 && Math.ceil(wanted) + chrome + 1 <= room;

  const { readings, now } = useQuotas();
  const saved = useAiChoice().data;
  const focus = focusFromChoice(saved);
  const urgence = urgenceFromChoice(saved);
  const settings = effectiveSwitchSettings(urgence, now);
  // Une phrase quand le compte Claude affiché est gardé alors qu'il est très rempli, ou parce qu'un autre est presque au bout.
  const accountNote =
    current?.profile.tool === 'claude'
      ? claudeAccountNote(
          readings,
          [...new Map(targets.filter((x) => x.profile.tool === 'claude' && x.online).map((x) => [x.profile.id, { id: x.profile.id, label: shortProfileLabel(x.profile.label) }])).values()],
          current.profile.id,
          now,
          urgence,
        )
      : null;
  /** Compte Claude choisi à la main alors qu'un autre est conseillé : on explique avant de changer. */
  const [warning, setWarning] = useState<{ picked: ChatTarget; best: ChatTarget; reason: string } | null>(null);

  function tryAccount(t: ChatTarget) {
    setWarning(null);
    if (t.profile.tool === 'claude' && targetKey(t) !== choice?.key) {
      const claude = targets.filter((x) => x.profile.tool === 'claude' && x.online);
      const ids = [...new Set(claude.map((x) => x.profile.id))];
      const label = (id: string) => shortProfileLabel(claude.find((x) => x.profile.id === id)?.profile.label ?? id);
      const advice = adviseClaudeAccount(readings, ids, t.profile.id, label, now, settings, focus);
      // Tout choix autre que le compte conseillé est expliqué (Antoine peut quand même le garder).
      const best = advice?.explain
        ? (claude.find((x) => x.profile.id === advice.best && x.engineId === t.engineId) ?? claude.find((x) => x.profile.id === advice.best))
        : undefined;
      if (advice?.explain && best) return setWarning({ picked: t, best, reason: advice.explain });
    }
    pickAccount(t);
  }

  function pickAccount(t: ChatTarget) {
    setWarning(null);
    const keepModel = t.profile.models.some((m) => m.id === choice?.model);
    const next = { key: targetKey(t), model: keepModel ? choice!.model : (t.profile.models[0]?.id ?? '') };
    onChange(next);
    // Un seul modèle possible : rien d'autre à choisir.
    if (t.profile.models.length <= 1) setOpen(false);
  }

  return (
    <View style={[styles.wrapper, compact && styles.wrapperCompact]} onLayout={(e) => setRoom(e.nativeEvent.layout.width)}>
      {effortName && (
        // Copie invisible, sans contrainte de largeur : elle ne sert qu'à mesurer.
        <View style={styles.ghost} aria-hidden importantForAccessibility="no-hide-descendants" pointerEvents="none">
          <View style={styles.ghostRoom}>
            <View style={styles.ghostLine} onLayout={(e) => setWanted(e.nativeEvent.layout.width)}>
              <ThemedText type="smallBold" numberOfLines={1}>
                {pill}
              </ThemedText>
              <ThemedText type="small" numberOfLines={1}>
                {effortName}
              </ThemedText>
            </View>
          </View>
        </View>
      )}
      {open && (
        <Animated.View
          entering={FadeIn.duration(150)}
          exiting={FadeOut.duration(100)}
          style={[
            styles.panel,
            compact && styles.panelCompact,
            compact && { width: panelWidth },
            { backgroundColor: theme.backgroundElement, borderColor: theme.border },
          ]}>
          <ScrollView
            style={[styles.scroll, { maxHeight: panelHeight }]}
            contentContainerStyle={styles.panelContent}
            keyboardShouldPersistTaps="handled">
          <ThemedText type="label" themeColor="textSecondary">
            Compte
          </ThemedText>
          <AccountList targets={targets} selectedKey={choice?.key} onPick={tryAccount} readings={readings} now={now} settings={settings} />
          {accountNote && (
            <ThemedText type="small" themeColor="textSecondary" style={styles.accountNote}>
              {accountNote}
            </ThemedText>
          )}
          {canAddAi && (
            <Link href="/reglages/serveur" withAnchor onPress={() => setOpen(false)} style={styles.addAi}>
              <ThemedText type="linkPrimary">+ Ajouter une IA</ThemedText>
            </Link>
          )}
          {warning && (
            <Animated.View
              entering={FadeIn.duration(150)}
              role="alert"
              style={[styles.warning, { borderColor: Accent.warning, backgroundColor: theme.background }]}>
              <ThemedText type="smallBold" style={{ color: Accent.warning }}>
                {shortProfileLabel(warning.picked.profile.label)} n’est pas le meilleur choix maintenant
              </ThemedText>
              <ThemedText type="small">{warning.reason}</ThemedText>
              <View style={styles.warningActions}>
                <Button label={`Prendre ${shortProfileLabel(warning.best.profile.label)}`} onPress={() => pickAccount(warning.best)} />
                <Button
                  label={`${shortProfileLabel(warning.picked.profile.label)} quand même`}
                  variant="outline"
                  onPress={() => pickAccount(warning.picked)}
                />
              </View>
            </Animated.View>
          )}
          {current && current.profile.models.length > 1 && (
            <>
              <ThemedText type="label" themeColor="textSecondary" style={styles.modelsTitle}>
                Modèle
              </ThemedText>
              <View style={styles.models}>
                {current.profile.models.map((m) => {
                  const selected = choice?.model === m.id;
                  return (
                    <Pressable
                      key={m.id || 'defaut'}
                      role="radio"
                      aria-checked={selected}
                      aria-label={shortModelLabel(m.label)}
                      onPress={() => {
                        onChange({ key: targetKey(current), model: m.id });
                        setOpen(false);
                      }}
                      style={({ pressed }) => [
                        styles.account,
                        selected && { backgroundColor: theme.backgroundSelected },
                        pressed && styles.pressed,
                      ]}>
                      {/* Une ligne par modèle : le nom lisible passe à la ligne au lieu d'être coupé. */}
                      <ThemedText type="smallBold" style={styles.accountText}>
                        {shortModelLabel(m.label)}
                      </ThemedText>
                      {selected && <View style={styles.tick} />}
                    </Pressable>
                  );
                })}
              </View>
            </>
          )}
          </ScrollView>
        </Animated.View>
      )}
      <Pressable
        role="button"
        aria-expanded={open}
        aria-label={`IA : ${summary}${effort ? `, ${effortLabelFr(effort).toLowerCase()}` : ''}${offline ? ', hors ligne' : ''}. Changer`}
        onPress={() => {
          setWarning(null);
          setOpen((v) => !v);
        }}
        style={styles.touch}>
        {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => (
          <View style={[styles.trigger, (open || pressed || hovered) && { backgroundColor: theme.backgroundSelected }]}>
            {offline && <OnlineDot online={false} />}
            <ThemedText type="smallBold" numberOfLines={1} style={styles.triggerText}>
              {pill}
            </ThemedText>
            {showEffort && (
              <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                {effortName}
              </ThemedText>
            )}
            <View style={styles.chevronHost} aria-hidden>
              <View style={[styles.chevron, { borderColor: theme.textSecondary }]} />
            </View>
          </View>
        )}
      </Pressable>
    </View>
  );
}

type AccountListProps = {
  targets: ChatTarget[];
  selectedKey: string | undefined;
  onPick: (target: ChatTarget) => void;
  readings: QuotaReading[];
  now: number;
  settings: ClaudeSwitchSettings;
};

/** Comptes avec leur utilisation Claude. Rendu liste ouverte seulement : le suivi des quotas ne vit que là. */
function AccountList({ targets, selectedKey, onPick, readings, now, settings }: AccountListProps) {
  const theme = useTheme();

  return targets.map((t) => {
    const selected = targetKey(t) === selectedKey;
    const detail = profileDetail(t.profile.label);
    const claude = t.profile.tool === 'claude';
    const usage = claude ? claudeUsageLine(readings, t.profile.id, now) : null;
    const nearlyFull = claude && Boolean(claudeFullestWindow(readings, t.profile.id, now, settings)?.low);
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
  // Prend toute la place libre de la rangée (c'est elle qu'on mesure) ; la pastille, elle, suit son contenu.
  wrapperCompact: { position: 'relative', flex: 1, minWidth: 0 },
  // Largeur chiffrée (pas de maxWidth en %, qui se mesurerait sur la rangée). Alignée sur le bord gauche de la zone
  // de saisie : avant ce choix, il y a son trait (1 px), sa marge (4 px) et le bouton « + » (44 px).
  panelCompact: { position: 'absolute', bottom: '100%', left: -(Touch + Spacing.one + 1), marginBottom: Spacing.two, zIndex: 20 },
  panel: {
    alignSelf: 'stretch',
    borderWidth: 1,
    borderRadius: Radius.large,
  },
  scroll: { flexGrow: 0, flexShrink: 1, flexBasis: 'auto' },
  panelContent: { padding: Spacing.three, gap: Spacing.one },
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
  accountNote: { paddingHorizontal: Spacing.two },
  addAi: { paddingHorizontal: Spacing.two, paddingVertical: Spacing.two },
  modelsTitle: { marginTop: Spacing.two },
  warning: { marginTop: Spacing.two, borderWidth: 1, borderRadius: Radius.medium, padding: Spacing.three, gap: Spacing.two },
  warningActions: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  models: { gap: Spacing.one },
  // Zone touchable de 44 px autour d'une pastille de 36 px, sans fond au repos.
  touch: { ...Tap, maxWidth: '100%' },
  trigger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: LINE_GAP,
    minHeight: 36,
    maxWidth: '100%',
    paddingHorizontal: PILL_PADDING,
    borderRadius: 18,
  },
  triggerText: { flexShrink: 1, minWidth: 0 },
  chevronHost: { width: CHEVRON_WIDTH, height: CHEVRON_WIDTH, alignItems: 'center', justifyContent: 'center' },
  chevron: { width: 6, height: 6, marginTop: -3, borderRightWidth: 1.5, borderBottomWidth: 1.5, transform: [{ rotate: '45deg' }] },
  ghost: { position: 'absolute', width: 0, height: 0, overflow: 'hidden', opacity: 0 },
  ghostRoom: { width: 1000 },
  ghostLine: { flexDirection: 'row', alignSelf: 'flex-start', columnGap: LINE_GAP },
  pressed: { opacity: 0.7 },
});
