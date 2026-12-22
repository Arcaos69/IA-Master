import { inlinePlainText, isNothingToDo, type MdAlign, type MdBlock, type MdInline, parseMarkdown, splitStableBlocks } from '@ia-master/core';
import * as WebBrowser from 'expo-web-browser';
import { Fragment, memo, type ReactNode, useMemo } from 'react';
import { Linking, Platform, ScrollView, StyleSheet, Text, type TextStyle, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Accent, Fonts, Radius, Spacing } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useTheme } from '@/hooks/use-theme';

const CURSOR = ' ▍';

function openLink(href: string) {
  if (Platform.OS === 'web' || href.startsWith('mailto:')) Linking.openURL(href).catch(() => {});
  else WebBrowser.openBrowserAsync(href).catch(() => {});
}

/**
 * Texte d'une réponse d'IA mis en forme : titres, gras, italique, listes, tableaux, citations, liens.
 * Tout est dessiné avec des composants natifs (aucun HTML), et le texte reste sélectionnable.
 */
export const MarkdownView = memo(function MarkdownView({ text, cursor = false }: { text: string; cursor?: boolean }) {
  // Pendant l'écriture, seul le dernier morceau change : les morceaux finis ne sont ni relus ni redessinés.
  const segments = useMemo(() => splitStableBlocks(text), [text]);
  return (
    <View style={styles.root}>
      {segments.map((s, i) => (
        <Segment key={i} source={s} cursor={cursor && i === segments.length - 1} />
      ))}
      {cursor && segments.length === 0 ? <ThemedText>{CURSOR.trim()}</ThemedText> : null}
    </View>
  );
});

const Segment = memo(function Segment({ source, cursor }: { source: string; cursor: boolean }) {
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  const last = blocks[blocks.length - 1];
  const cursorInside = cursor && last !== undefined && (last.kind === 'paragraph' || last.kind === 'heading' || last.kind === 'list');
  return (
    <>
      {blocks.map((b, i) => (
        <Block key={i} block={b} cursor={cursorInside && i === blocks.length - 1} />
      ))}
      {cursor && !cursorInside ? <ThemedText>{CURSOR.trim()}</ThemedText> : null}
    </>
  );
});

function Block({ block, cursor }: { block: MdBlock; cursor: boolean }): ReactNode {
  const theme = useTheme();
  switch (block.kind) {
    case 'paragraph':
      if (isNothingToDo(block.content)) return <NothingToDo block={block} cursor={cursor} />;
      return (
        <ThemedText selectable>
          <Inlines nodes={block.content} />
          {cursor ? CURSOR : ''}
        </ThemedText>
      );
    case 'heading':
      return (
        <ThemedText selectable accessibilityRole="header" style={[styles.heading, headingByLevel[Math.min(block.level, 4) - 1]]}>
          <Inlines nodes={block.content} />
          {cursor ? CURSOR : ''}
        </ThemedText>
      );
    case 'rule':
      return <View style={[styles.rule, { backgroundColor: theme.border }]} />;
    case 'quote':
      return (
        <View style={[styles.quote, { borderLeftColor: theme.border }]}>
          {block.blocks.map((b, i) => (
            <Block key={i} block={b} cursor={false} />
          ))}
        </View>
      );
    case 'list':
      return (
        <View style={styles.list}>
          {block.items.map((it, i) => {
            const marker = it.checked !== null ? (it.checked ? '☑' : '☐') : it.number !== null ? `${it.number}.` : it.depth % 2 ? '◦' : '•';
            return (
              <View key={i} style={[styles.item, { paddingLeft: it.depth * Spacing.four }]}>
                <ThemedText style={[styles.marker, it.number !== null && styles.markerNumber]} themeColor="textSecondary">
                  {marker}
                </ThemedText>
                <ThemedText selectable style={styles.flex}>
                  <Inlines nodes={it.content} />
                  {cursor && i === block.items.length - 1 ? CURSOR : ''}
                </ThemedText>
              </View>
            );
          })}
        </View>
      );
    case 'table':
      return <Table block={block} />;
  }
}

/** Encadré vert « Tu n'as rien à faire » : bien visible, lisible sur fond clair comme sombre. */
function NothingToDo({ block, cursor }: { block: Extract<MdBlock, { kind: 'paragraph' }>; cursor: boolean }) {
  const dark = useColorScheme() === 'dark';
  const ink = dark ? '#9FD1A3' : '#2F5B33';
  return (
    <View
      role="group"
      aria-label="Rien à faire pour toi"
      style={[styles.calm, { backgroundColor: dark ? 'rgba(94,140,97,0.20)' : 'rgba(94,140,97,0.16)' }]}>
      <View aria-hidden style={[styles.calmIcon, { backgroundColor: dark ? '#9FD1A3' : Accent.success }]}>
        <Text style={[styles.calmTick, { color: dark ? '#16140F' : '#FFFFFF' }]}>✓</Text>
      </View>
      <ThemedText selectable style={[styles.flex, { color: ink }]}>
        <Inlines nodes={block.content} linkColor={ink} />
        {cursor ? CURSOR : ''}
      </ThemedText>
    </View>
  );
}

/** Largeur d'une colonne estimée d'après son texte le plus long : bornée pour rester lisible sur téléphone. */
function columnWidths(block: Extract<MdBlock, { kind: 'table' }>): number[] {
  return block.header.map((h, c) => {
    const longest = Math.max(
      inlinePlainText(h).length * 1.1,
      ...block.rows.map((r) => Math.max(...inlinePlainText(r[c]).split('\n').map((l) => l.length))),
    );
    return Math.round(Math.min(260, Math.max(80, longest * 7.5 + Spacing.three * 2)));
  });
}

function textAlign(a: MdAlign): TextStyle['textAlign'] {
  return a ?? 'left';
}

function Table({ block }: { block: Extract<MdBlock, { kind: 'table' }> }) {
  const theme = useTheme();
  const widths = useMemo(() => columnWidths(block), [block]);
  const cell = (nodes: MdInline[], c: number, head: boolean) => (
    <View key={c} style={[styles.cell, { width: widths[c], borderColor: theme.border }, c > 0 && styles.cellNext]}>
      <ThemedText selectable type={head ? 'smallBold' : 'small'} style={{ textAlign: textAlign(block.align[c]) }}>
        <Inlines nodes={nodes} />
      </ThemedText>
    </View>
  );
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator style={styles.tableScroll} contentContainerStyle={styles.tableContent}>
      <View style={[styles.table, { borderColor: theme.border }]} accessibilityRole="grid">
        <View style={[styles.row, { backgroundColor: theme.backgroundSelected }]}>{block.header.map((h, c) => cell(h, c, true))}</View>
        {block.rows.map((r, i) => (
          <View key={i} style={[styles.row, styles.rowNext, { borderTopColor: theme.border }, i % 2 === 1 && { backgroundColor: theme.background }]}>
            {r.map((n, c) => cell(n, c, false))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

function Inlines({ nodes, linkColor }: { nodes: MdInline[]; linkColor?: string }) {
  const theme = useTheme();
  return (
    <>
      {nodes.map((n, i) => {
        switch (n.kind) {
          case 'text':
            return <Fragment key={i}>{n.text}</Fragment>;
          case 'break':
            return <Fragment key={i}>{'\n'}</Fragment>;
          case 'strong':
            return (
              <Text key={i} style={styles.strong}>
                <Inlines nodes={n.children} />
              </Text>
            );
          case 'em':
            return (
              <Text key={i} style={styles.em}>
                <Inlines nodes={n.children} />
              </Text>
            );
          case 'strike':
            return (
              <Text key={i} style={styles.strike}>
                <Inlines nodes={n.children} />
              </Text>
            );
          case 'code':
            return (
              <Text key={i} style={[styles.code, { backgroundColor: theme.backgroundSelected }]}>
                {n.text}
              </Text>
            );
          case 'link':
            return (
              <Text key={i} accessibilityRole="link" onPress={() => openLink(n.href)} style={[styles.link, { color: linkColor ?? theme.accentText }]}>
                <Inlines nodes={n.children} linkColor={linkColor} />
              </Text>
            );
        }
      })}
    </>
  );
}

const headingStyles = StyleSheet.create({
  h1: { fontSize: 24, lineHeight: 30 },
  h2: { fontSize: 20, lineHeight: 26 },
  h3: { fontSize: 17, lineHeight: 24 },
  h4: { fontSize: 16, lineHeight: 22 },
});
const headingByLevel = [headingStyles.h1, headingStyles.h2, headingStyles.h3, headingStyles.h4];

const styles = StyleSheet.create({
  root: { gap: Spacing.two + Spacing.one },
  flex: { flex: 1, minWidth: 0 },
  calm: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.two + Spacing.one,
    padding: Spacing.three,
    borderLeftWidth: 4,
    borderLeftColor: Accent.success,
    borderRadius: Radius.medium,
  },
  calmIcon: { width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  calmTick: { fontFamily: Fonts.bold, fontSize: 13, lineHeight: 16 },
  heading: { fontFamily: Fonts.bold, letterSpacing: -0.2, marginTop: Spacing.one },
  rule: { height: 1, marginVertical: Spacing.one },
  quote: { borderLeftWidth: 3, paddingLeft: Spacing.three, gap: Spacing.two },
  list: { gap: Spacing.one },
  item: { flexDirection: 'row', gap: Spacing.two },
  marker: { minWidth: 14 },
  markerNumber: { fontFamily: Fonts.medium, minWidth: 22, textAlign: 'right' },
  strong: { fontFamily: Fonts.bold },
  em: { fontStyle: 'italic' },
  strike: { textDecorationLine: 'line-through' },
  code: { fontFamily: Fonts.mono, fontSize: 13 },
  link: { textDecorationLine: 'underline' },
  tableScroll: { flexGrow: 0 },
  tableContent: { flexGrow: 0 },
  table: { borderWidth: 1, borderRadius: Radius.medium, overflow: 'hidden' },
  row: { flexDirection: 'row' },
  rowNext: { borderTopWidth: 1 },
  cell: { paddingHorizontal: Spacing.two + Spacing.one, paddingVertical: Spacing.two },
  cellNext: { borderLeftWidth: 1 },
});
