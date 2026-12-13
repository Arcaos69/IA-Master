p = 'agents-stage.tsx'
s = open(p).read()
a = s.index("// ---------------------------------------------------------------------------\n// Un personnage")
b = s.index("const styles = StyleSheet.create")
s = s[:a] + open('_mid.tmp').read() + s[b:]


def rep(x, y):
    global s
    assert x in s, x[:50]
    s = s.replace(x, y, 1)


rep("  character: { width: SLOT_W, height: SLOT_H, alignItems: 'center', minHeight: Touch },", """  character: { width: SLOT_W, height: SLOT_H, alignItems: 'center', minHeight: Touch },
  nameText: { width: 108, textAlign: 'center', color: INK, marginTop: 2 },
  gauge: { height: 12, marginTop: 2, flexDirection: 'row', alignItems: 'flex-end', gap: Spacing.one },
  crans: { flexDirection: 'row', alignItems: 'flex-end', gap: 2 },
  pipe: { position: 'absolute', left: 38, top: 36, width: 12, height: 16 },
  smoke: { position: 'absolute', left: 2, top: -8, width: 8, height: 8 },
  batRow: { flexDirection: 'row', width: '100%', gap: Spacing.three, marginTop: Spacing.two },
  fiche: { backgroundColor: '#1B1812', borderWidth: 2, borderColor: Accent.primary, padding: Spacing.three, gap: Spacing.one },
  ficheFloat: { position: 'absolute', right: Spacing.three, bottom: Spacing.three, width: 340, maxWidth: '90%' },
  ficheSheet: { position: (Platform.OS === 'web' ? 'fixed' : 'absolute') as 'absolute', left: 0, right: 0, bottom: 0, borderLeftWidth: 0, borderRightWidth: 0, borderBottomWidth: 0, paddingBottom: Spacing.four },
  ficheTitle: { fontFamily: Fonts.monoBold, fontSize: 14, lineHeight: 20, color: INK, marginBottom: Spacing.one },
  ficheBadge: { fontFamily: Fonts.monoBold, fontSize: 12, lineHeight: 16, color: GOLD },
  factRow: { flexDirection: 'row', gap: Spacing.two, alignItems: 'flex-start' },
  factLabel: { fontFamily: Fonts.mono, fontSize: 12, lineHeight: 18, color: SOFT, width: 112 },
  factValue: { fontFamily: Fonts.mono, fontSize: 12, lineHeight: 18, color: INK, flex: 1 },
  ficheButtons: { flexDirection: 'row', gap: Spacing.two, marginTop: Spacing.two },
  btn: { flex: 1, minHeight: Touch, alignItems: 'center', justifyContent: 'center' },
  btnText: { fontFamily: Fonts.monoBold, fontSize: 14 },
  crown: { position: 'absolute', left: 10, top: -8, width: 16, height: 8 },
  brickGauge: { position: 'absolute', bottom: 3, left: 0, right: 0, alignItems: 'center' },""")
rep("  brickTouch: { width: Touch, height: Touch, justifyContent: 'center', alignItems: 'center' },", "  brickTouch: { width: Touch, height: Touch, justifyContent: 'center', alignItems: 'center', paddingBottom: 4 },")
open(p, 'w').write(s)
