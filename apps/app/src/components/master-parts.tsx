// La conversation du Master vue par Antoine : ses actions sont de petites cartes avec leur état (jamais du JSON brut),
// les rapports des chantiers et les informations automatiques du moteur sont des cartes à part.
import {
  type ActionResult,
  autoMessageBody,
  type BlockKind,
  type ChantierTone,
  type ChatMessage,
  type ParsedBlock,
  parseAutoMessage,
  splitMasterMessage,
  UNCLOSED_BLOCK_ERROR,
} from '@ia-master/core';
import { Link } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { CodeBlock } from '@/components/code-block';
import { Fold, StateDot, toneLook } from '@/components/chantier-parts';
import { ThemedText } from '@/components/themed-text';
import { Accent, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { openUrl } from '@/lib/github';

const KIND_LABELS: Record<BlockKind, string> = {
  chantier: 'Chantier',
  corriger: 'Correction',
  fusionner: 'Fusion',
  fermer: 'Fermeture',
  note: 'Prochaine étape',
  question: 'Question pour toi',
};

/** Où en est l'exécution du bloc quand le moteur n'a pas encore écrit son résultat. */
type Phase = 'writing' | 'waiting' | 'never';

type Look = { tone: ChantierTone; label: string };

/** Pastille et mot qui disent où en est une action (tout est écrit en toutes lettres à côté de la pastille). */
export function actionLook(kind: BlockKind, result: ActionResult | undefined, phase: Phase): Look {
  if (!result) {
    if (phase === 'writing') return { tone: 'waiting', label: 'En préparation' };
    if (phase === 'waiting') return { tone: 'active', label: 'Le moteur s’en occupe' };
    return { tone: 'muted', label: 'Pas exécuté' };
  }
  switch (result.status) {
    case 'done':
      return kind === 'question' ? { tone: 'attention', label: 'À toi de répondre' } : { tone: 'done', label: 'Fait' };
    case 'queued':
      return { tone: 'active', label: kind === 'fusionner' ? 'En attente des tests' : 'En file' };
    case 'refused':
      return { tone: 'attention', label: 'Refusé' };
    case 'invalid':
      return { tone: 'failed', label: 'Illisible' };
    case 'error':
      return { tone: 'failed', label: 'Erreur' };
  }
}

/** Titre d'une carte d'action : ce que le Master a voulu faire, en une ligne. */
function actionTitle(parsed: ParsedBlock): string {
  if (!parsed.ok) return `Action « ${parsed.lang} » illisible`;
  const { block } = parsed;
  switch (block.kind) {
    case 'chantier':
      return block.titre;
    case 'corriger':
      return `Corriger le chantier ${block.chantier}`;
    case 'fusionner':
      return `Fusionner la PR du chantier ${block.chantier}`;
    case 'fermer':
      return `Fermer le chantier ${block.chantier}`;
    case 'note':
      return block.texte;
    case 'question':
      return block.texte;
  }
}

/** Une action du Master : son type, ce qu'il a demandé, et le résultat écrit par le moteur. */
export function ActionCard({ parsed, result, phase }: { parsed: ParsedBlock; result?: ActionResult; phase: Phase }) {
  const theme = useTheme();
  const kind = parsed.lang;
  const look = actionLook(kind, parsed.ok ? result : { kind, status: 'invalid', message: parsed.error }, phase);
  const { color } = toneLook(look.tone);
  const block = parsed.ok ? parsed.block : null;
  const prompt = block && (block.kind === 'chantier' || block.kind === 'corriger') ? block.prompt : '';
  const detail = !parsed.ok ? parsed.error : block?.kind === 'question' || block?.kind === 'note' ? '' : result?.message;
  const chantierId = result?.chantier_id;
  return (
    <View
      role="group"
      aria-label={`${KIND_LABELS[kind]} : ${look.label}`}
      style={[styles.card, { borderColor: theme.border, borderLeftColor: color, backgroundColor: theme.background }]}>
      <View style={styles.cardHead}>
        <ThemedText type="label" themeColor="textSecondary">
          {KIND_LABELS[kind]}
        </ThemedText>
        <View style={styles.status}>
          <StateDot tone={look.tone} size={8} />
          <ThemedText type="label">{look.label}</ThemedText>
        </View>
      </View>
      <ThemedText type="smallBold" selectable>
        {actionTitle(parsed)}
      </ThemedText>
      {detail ? (
        <ThemedText type="small" themeColor="textSecondary" selectable>
          {detail}
        </ThemedText>
      ) : null}
      {prompt ? <Fold title="Prompt pour Claude Code" text={prompt} empty="" /> : null}
      {chantierId ? (
        <Link href={`/projets/tache/${chantierId}`} asChild>
          <Pressable role="link" aria-label="Ouvrir le chantier" hitSlop={6} style={({ pressed }) => pressed && styles.pressed}>
            <ThemedText type="linkPrimary">Ouvrir le chantier →</ThemedText>
          </Pressable>
        </Link>
      ) : null}
    </View>
  );
}

/** Réponse du Master : texte, blocs de code avec « Copier », et cartes d'action à la place des blocs balisés. */
export function MasterContent({ message, writing }: { message: Pick<ChatMessage, 'content' | 'actions' | 'status'>; writing: boolean }) {
  const parts = splitMasterMessage(message.content ?? '');
  const phase: Phase = message.status === 'pending' || message.status === 'running' ? 'writing' : message.status === 'done' ? 'waiting' : 'never';
  return (
    <>
      {parts.map((p, i) => {
        if (p.kind === 'text') {
          return (
            <ThemedText key={i} selectable>
              {p.text}
              {writing && i === parts.length - 1 ? ' ▍' : ''}
            </ThemedText>
          );
        }
        if (p.kind === 'code') return <CodeBlock key={i} lang={p.lang} code={p.text} />;
        const unfinished = !p.parsed.ok && p.parsed.error === UNCLOSED_BLOCK_ERROR && phase === 'writing';
        if (unfinished) {
          return (
            <ThemedText key={i} type="small" themeColor="textSecondary">
              Le Master prépare une action… ▍
            </ThemedText>
          );
        }
        return <ActionCard key={i} parsed={p.parsed} result={message.actions?.[p.parsed.index]} phase={phase} />;
      })}
    </>
  );
}

/** Rapport d'un chantier arrivé dans la conversation : une carte, le rapport complet se déplie. */
export function ReportCard({ message }: { message: Pick<ChatMessage, 'content' | 'chantier_id'> }) {
  const theme = useTheme();
  const info = parseAutoMessage(message.content ?? '');
  return (
    <View role="group" aria-label="Rapport d’un chantier" style={[styles.card, styles.wide, { borderColor: theme.border, borderLeftColor: Accent.primary, backgroundColor: theme.backgroundElement }]}>
      <View style={styles.cardHead}>
        <ThemedText type="label" style={{ color: theme.accentText }}>
          Rapport reçu
        </ThemedText>
        {info.attempt ? (
          <ThemedText type="label" themeColor="textSecondary">
            Passage {info.attempt}
          </ThemedText>
        ) : null}
      </View>
      {message.chantier_id ? (
        <Link href={`/projets/tache/${message.chantier_id}`} asChild>
          <Pressable role="link" aria-label={`Ouvrir le chantier ${info.title ?? ''}`} style={({ pressed }) => pressed && styles.pressed}>
            <ThemedText type="smallBold">{info.title ?? 'Chantier'} →</ThemedText>
          </Pressable>
        </Link>
      ) : (
        <ThemedText type="smallBold">{info.title ?? 'Chantier'}</ThemedText>
      )}
      <View style={styles.facts}>
        {info.pr ? (
          <Pressable role="link" aria-label={`Ouvrir la PR ${info.pr.number} sur GitHub`} hitSlop={6} onPress={() => openUrl(info.pr!.url)}>
            <ThemedText type="small" style={{ color: theme.accentText }}>
              PR n° {info.pr.number}
            </ThemedText>
          </Pressable>
        ) : (
          <ThemedText type="small" themeColor="textSecondary">
            Pas de PR
          </ThemedText>
        )}
        {info.tests ? (
          <ThemedText type="small" themeColor="textSecondary">
            Tests : {info.tests}
          </ThemedText>
        ) : null}
      </View>
      {info.problems.map((p, i) => (
        <ThemedText key={i} type="small" style={{ color: Accent.warning }}>
          {p}
        </ThemedText>
      ))}
      <Fold title="Rapport complet" text={autoMessageBody(message.content ?? '')} empty="Rapport vide." />
      <ThemedText type="small" themeColor="textSecondary">
        Le Master relit le travail, puis corrige ou fusionne tout seul.
      </ThemedText>
    </View>
  );
}

/** Information automatique du moteur (échec, fusion refusée, fusion faite plus tard, action refusée…). */
export function AutoNote({ message }: { message: Pick<ChatMessage, 'content' | 'chantier_id'> }) {
  const theme = useTheme();
  const info = parseAutoMessage(message.content ?? '');
  return (
    <View role="group" aria-label="Information automatique" style={[styles.note, { borderColor: theme.border }]}>
      <ThemedText type="label" themeColor="textSecondary">
        Information automatique
      </ThemedText>
      {info.title ? (
        message.chantier_id ? (
          <Link href={`/projets/tache/${message.chantier_id}`} asChild>
            <Pressable role="link" aria-label={`Ouvrir le chantier ${info.title}`} hitSlop={6} style={({ pressed }) => pressed && styles.pressed}>
              <ThemedText type="smallBold">{info.title} →</ThemedText>
            </Pressable>
          </Link>
        ) : (
          <ThemedText type="smallBold">{info.title}</ThemedText>
        )
      ) : null}
      <ThemedText type="small" themeColor="textSecondary" selectable>
        {info.text}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderLeftWidth: 4,
    borderRadius: Radius.medium,
    padding: Spacing.three,
    gap: Spacing.two,
  },
  wide: { alignSelf: 'stretch' },
  cardHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two, minHeight: 20 },
  status: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  facts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.three },
  note: { borderLeftWidth: 2, borderColor: Accent.muted, paddingLeft: Spacing.three, paddingVertical: Spacing.one, gap: Spacing.one },
  pressed: { opacity: 0.7 },
});
