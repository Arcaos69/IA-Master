// La question du Master qu'Antoine ne doit pas rater : grande carte de l'Atelier et panneau épinglé au-dessus de la
// zone de saisie, avec un bouton par choix.
import { answerMessage, type OpenQuestion, parseQuestion, type QuestionChoice } from '@ia-master/core';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Accent, MaxContentWidth, projectColor, Radius, Spacing, Tap } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/** En dessous de cette hauteur visible (clavier du téléphone ouvert), le panneau est replié d'office. */
const COMPACT_HEIGHT = 500;
/** Part de la hauteur visible que le panneau déplié occupe au plus ; au-delà, il défile. */
const MAX_HEIGHT_RATIO = 0.34;

/** Atelier : « Le Master attend ta réponse », tout en haut. */
export function QuestionAlert({ question }: { question: OpenQuestion }) {
  const theme = useTheme();
  const router = useRouter();
  const { question: title } = parseQuestion(question.question);
  return (
    <View
      role="group"
      aria-label={`Le Master attend ta réponse : ${question.project_name}`}
      style={[styles.alert, { backgroundColor: theme.backgroundElement }]}>
      <View style={styles.alertBand}>
        <ThemedText type="heading" style={styles.onSignal}>
          Le Master attend ta réponse
        </ThemedText>
      </View>
      <View style={styles.alertBody}>
        <View style={styles.project}>
          <View style={[styles.swatch, { backgroundColor: projectColor(question.project_color) }]} />
          <ThemedText type="label" themeColor="textSecondary" style={styles.flex} numberOfLines={1}>
            {question.project_name}
          </ThemedText>
        </View>
        <ThemedText type="heading" numberOfLines={4}>
          {title}
        </ThemedText>
        <Button label="Répondre" onPress={() => router.push(`/projets/${question.project_id}`)} />
      </View>
    </View>
  );
}

/**
 * Panneau épinglé de la conversation du Master. Un appui sur un choix envoie un message normal ; `blocked` dit pourquoi
 * les boutons sont désactivés (envoi en cours, réponse qui s'écrit, aucune IA).
 */
export function QuestionPanel({
  text,
  blocked,
  note,
  onAnswer,
}: {
  /** Texte du bloc « question ». */
  text: string;
  blocked: string | null;
  /** Information qui n'empêche pas de répondre. */
  note?: string | null;
  onAnswer: (message: string) => void;
}) {
  const theme = useTheme();
  const { height } = useWindowDimensions();
  // null : Antoine n'a rien choisi, on suit la place disponible.
  const [folded, setFolded] = useState<boolean | null>(null);
  const closed = folded ?? height < COMPACT_HEIGHT;
  const { question, why, choices } = parseQuestion(text);

  return (
    <View role="group" aria-label="Question du Master en attente" style={styles.dock}>
      <View style={[styles.panel, { backgroundColor: theme.backgroundElement }]}>
        <Pressable
          role="button"
          aria-expanded={!closed}
          aria-label={closed ? 'Afficher la question' : 'Replier la question'}
          onPress={() => setFolded(!closed)}
          style={({ pressed }) => [styles.head, pressed && styles.pressed]}>
          <View style={styles.flex}>
            <ThemedText type="label" style={{ color: theme.accentText }}>
              Le Master attend ta réponse
            </ThemedText>
            {closed && (
              <ThemedText type="smallBold" numberOfLines={1}>
                {question}
              </ThemedText>
            )}
          </View>
          <ThemedText type="label" themeColor="textSecondary">
            {closed ? 'Afficher' : 'Replier'}
          </ThemedText>
        </Pressable>
        {!closed && (
          <ScrollView
            style={[styles.scroll, { maxHeight: Math.max(120, Math.round(height * MAX_HEIGHT_RATIO)) }]}
            contentContainerStyle={styles.body}
            keyboardShouldPersistTaps="handled">
            <ThemedText type="smallBold" selectable>
              {question}
            </ThemedText>
            {why ? (
              <ThemedText type="small" themeColor="textSecondary" selectable>
                Pourquoi : {why}
              </ThemedText>
            ) : null}
            <QuestionChoices question={question} choices={choices} blocked={blocked} onAnswer={onAnswer} />
            {blocked || note ? (
              <ThemedText type="small" role="status" style={{ color: theme.accentText }}>
                {blocked ?? note}
              </ThemedText>
            ) : null}
            <ThemedText type="small" themeColor="textSecondary">
              {choices.length ? 'ou écris ta réponse ci-dessous' : 'Écris ta réponse ci-dessous.'}
            </ThemedText>
          </ScrollView>
        )}
      </View>
    </View>
  );
}

/**
 * Un bouton par choix, comme les questions de Claude : un appui envoie la réponse. Sans `onAnswer` (question déjà
 * répondue ou remplacée, lecture seule), les choix restent visibles mais ne se touchent plus.
 */
export function QuestionChoices({
  question,
  choices,
  blocked,
  onAnswer,
  given,
}: {
  question: string;
  choices: QuestionChoice[];
  blocked?: string | null;
  onAnswer?: (message: string) => void;
  /** Antoine a déjà répondu par un choix : il est marqué, les autres sont estompés, plus rien ne se touche. */
  given?: GivenAnswer;
}) {
  const theme = useTheme();
  const off = !onAnswer || !!blocked || !!given;
  const failed = given?.state === 'failed';
  return (
    <View role="list" style={styles.choices}>
      {choices.map((choice, i) => {
        const mine = !!given && choice.label === given.choice;
        const filled = mine || (!given && choice.recommended);
        return (
          <Pressable
            key={i}
            role="button"
            aria-label={
              mine ? `Ta réponse : ${choice.label}` : choice.recommended ? `${choice.label} (conseillé)` : choice.label
            }
            aria-disabled={off}
            aria-selected={mine || undefined}
            disabled={off}
            onPress={() => onAnswer?.(answerMessage(question, choice.label))}
            style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
              styles.choice,
              filled ? styles.recommended : { borderColor: theme.border },
              mine && failed && { backgroundColor: Accent.danger, borderColor: Accent.danger },
              !off && hovered && styles.hovered,
              pressed && styles.pressed,
              (given ? !mine : off) && styles.off,
            ]}>
            <ThemedText type="label" style={[styles.number, filled ? styles.onSignal : { color: theme.textSecondary }]}>
              {mine ? '✓' : i + 1}
            </ThemedText>
            <ThemedText type="smallBold" style={[styles.choiceText, filled && styles.onSignal]}>
              {choice.label}
            </ThemedText>
            {mine ? (
              <ThemedText type="label" style={styles.onSignal}>
                {failed ? 'Pas envoyé' : given.state === 'sending' ? 'Envoi…' : 'Ta réponse'}
              </ThemedText>
            ) : !given && choice.recommended ? (
              <ThemedText type="label" style={styles.onSignal}>
                Conseillé
              </ThemedText>
            ) : null}
          </Pressable>
        );
      })}
      {failed ? (
        <View style={styles.failed}>
          {given.error ? (
            <ThemedText type="small" style={{ color: Accent.danger }}>
              {given.error}
            </ThemedText>
          ) : null}
          <Pressable role="button" aria-label="Réessayer d’envoyer la réponse" onPress={given.onRetry} style={styles.retry}>
            <ThemedText type="smallBold" style={{ color: Accent.primary }}>
              Réessayer
            </ThemedText>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

/** Réponse déjà donnée à une question par un choix (message reconnu dans la conversation). */
export type GivenAnswer = {
  choice: string;
  /** sending : en route (déjà coché) ; sent : parti ; failed : refusé, avec Réessayer. */
  state: 'sending' | 'sent' | 'failed';
  error?: string | null;
  onRetry?: () => void;
};

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  onSignal: { color: Accent.onPrimary },
  alert: { borderWidth: 2, borderColor: Accent.primary, borderRadius: Radius.large, overflow: 'hidden' },
  alertBand: { backgroundColor: Accent.primary, paddingHorizontal: Spacing.three, paddingVertical: Spacing.two },
  alertBody: { padding: Spacing.three, gap: Spacing.three },
  project: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  swatch: { width: 10, height: 10, borderRadius: Radius.small },
  // Le panneau se resserre avant la zone de saisie : elle ne sort jamais de l'écran.
  dock: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.two,
    flexShrink: 1,
    minHeight: Tap.minHeight + Spacing.four,
  },
  panel: {
    flexShrink: 1,
    borderWidth: 2,
    borderColor: Accent.primary,
    borderRadius: Radius.large,
    overflow: 'hidden',
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    minHeight: Tap.minHeight,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.one,
  },
  scroll: { flexGrow: 0, flexShrink: 1 },
  body: { paddingHorizontal: Spacing.three, paddingBottom: Spacing.three, gap: Spacing.two },
  choice: {
    flexDirection: 'row',
    alignItems: 'center',
    columnGap: Spacing.two,
    minHeight: Tap.minHeight,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderWidth: 1,
    borderRadius: Radius.medium,
  },
  recommended: { backgroundColor: Accent.primary, borderColor: Accent.primary },
  choices: { gap: Spacing.two },
  failed: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: Spacing.three },
  retry: { minHeight: Tap.minHeight, justifyContent: 'center' },
  number: { minWidth: 14 },
  choiceText: { flex: 1, minWidth: 0 },
  hovered: { opacity: 0.85 },
  pressed: { opacity: 0.7 },
  off: { opacity: 0.45 },
});
