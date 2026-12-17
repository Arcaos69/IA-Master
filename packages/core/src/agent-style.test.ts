import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ACCESSORIES,
  ACCESSORY_SAFE_ZONE,
  AGENT_OUTLINE,
  AGENT_STAGE_BACKGROUNDS,
  AGENT_STYLE_KEYS,
  AGENT_STYLES_STORAGE_KEY,
  APRON_COLORS,
  BODY_COLORS,
  CROWN_ROWS,
  DEFAULT_AGENT_STYLES,
  DEFAULT_MASTER_STYLE,
  DEFAULT_WORKER_STYLE,
  MIN_BODY_APRON_RATIO,
  MIN_DIGIT_RATIO,
  MIN_INK_RATIO,
  accessoriesFor,
  contrastRatio,
  isDefaultStyles,
  parseAgentStyles,
  resolveAgentLook,
  serializeAgentStyles,
  styleForLetter,
  workerStyleKey,
  type AgentStyle,
} from './agent-style.ts';

const SIZE = 16;

function pixels(rows: Readonly<Record<number, string>>): Set<string> {
  const out = new Set<string>();
  for (const [y, line] of Object.entries(rows)) {
    assert.equal(line.length, SIZE, `ligne ${y} : 16 caractères`);
    [...line].forEach((c, x) => {
      if (c !== '.') out.add(`${x},${y}`);
    });
  }
  return out;
}

test('palettes : tailles demandées, identifiants uniques', () => {
  assert.ok(BODY_COLORS.length >= 8 && BODY_COLORS.length <= 10);
  assert.ok(APRON_COLORS.length >= 6 && APRON_COLORS.length <= 8);
  assert.ok(ACCESSORIES.length >= 4 && ACCESSORIES.length <= 6);
  for (const list of [BODY_COLORS, APRON_COLORS, ACCESSORIES]) {
    assert.equal(new Set(list.map((x) => x.id)).size, list.length);
  }
});

test('défauts = apparence d’origine (corps orange, tablier crème, Master gris)', () => {
  const orange = BODY_COLORS.find((c) => c.id === DEFAULT_WORKER_STYLE.body);
  const creme = APRON_COLORS.find((c) => c.id === DEFAULT_WORKER_STYLE.apron);
  assert.equal(orange?.main, '#F97316');
  assert.equal(orange?.shade, '#EA580C');
  assert.equal(creme?.color, '#E2D6BE');
  assert.equal(DEFAULT_WORKER_STYLE.accessory, 'none');
  const gris = BODY_COLORS.find((c) => c.id === DEFAULT_MASTER_STYLE.body);
  const grisApron = APRON_COLORS.find((c) => c.id === DEFAULT_MASTER_STYLE.apron);
  assert.equal(gris?.main, '#9CA3AF');
  assert.equal(gris?.shade, '#6B7280');
  assert.equal(grisApron?.color, '#9CA3AF');
  assert.equal(DEFAULT_MASTER_STYLE.accessory, 'none');
  assert.ok(isDefaultStyles(DEFAULT_AGENT_STYLES));
});

test('rendu par défaut : aucune correction automatique (scène identique à avant)', () => {
  const worker = resolveAgentLook(DEFAULT_WORKER_STYLE);
  assert.deepEqual(
    { body: worker.body, shade: worker.shade, apron: worker.apron, ink: worker.ink, digit: worker.digit },
    { body: '#F97316', shade: '#EA580C', apron: '#E2D6BE', ink: '#292524', digit: '#F97316' },
  );
  const master = resolveAgentLook(DEFAULT_MASTER_STYLE, true);
  assert.deepEqual(
    { body: master.body, shade: master.shade, apron: master.apron },
    { body: '#9CA3AF', shade: '#6B7280', apron: '#9CA3AF' },
  );
  assert.equal(master.accessory.id, 'none');
});

test('lecture tolérante : absent, JSON abîmé, mauvais types → défauts', () => {
  for (const bad of [null, undefined, '', '{', 'abc', '[]', '42', 'null', 42, [], true]) {
    assert.deepEqual(parseAgentStyles(bad), DEFAULT_AGENT_STYLES);
  }
});

test('lecture tolérante : valeur inconnue remplacée champ par champ', () => {
  const parsed = parseAgentStyles(
    JSON.stringify({
      opus: { body: 'bleu', apron: 'inconnu', accessory: 'cap' },
      sonnet: { body: 12, apron: 'ciel', accessory: 'chapeau' },
      haiku: 'texte',
      master: { body: 'rouge', apron: 'rose', accessory: 'cap' },
      autre: { body: 'vert' },
    }),
  );
  assert.deepEqual(parsed.opus, { body: 'bleu', apron: 'creme', accessory: 'cap' });
  assert.deepEqual(parsed.sonnet, { body: 'orange', apron: 'ciel', accessory: 'none' });
  assert.deepEqual(parsed.haiku, DEFAULT_WORKER_STYLE);
  // La casquette n'existe pas pour le Master (couronne) : accessoire remis à « aucun ».
  assert.deepEqual(parsed.master, { body: 'rouge', apron: 'rose', accessory: 'none' });
});

test('écriture puis lecture : aller-retour exact', () => {
  const styles = parseAgentStyles(null);
  styles.opus = { body: 'violet', apron: 'ardoise', accessory: 'headphones' };
  styles.master = { body: 'jaune', apron: 'menthe', accessory: 'glasses' };
  assert.deepEqual(parseAgentStyles(serializeAgentStyles(styles)), styles);
  assert.ok(!isDefaultStyles(styles));
});

test('clé de stockage stable', () => {
  assert.equal(AGENT_STYLES_STORAGE_KEY, 'ia-master:agents-style');
});

test('ouvrier sans modèle connu : style par défaut', () => {
  assert.equal(workerStyleKey('O'), 'opus');
  assert.equal(workerStyleKey('S'), 'sonnet');
  assert.equal(workerStyleKey('H'), 'haiku');
  assert.equal(workerStyleKey(null), null);
  assert.equal(workerStyleKey('X'), null);
  const styles = parseAgentStyles(null);
  styles.opus = { body: 'bleu', apron: 'ciel', accessory: 'bow' };
  assert.deepEqual(styleForLetter(styles, 'O'), styles.opus);
  assert.deepEqual(styleForLetter(styles, null), DEFAULT_WORKER_STYLE);
});

test('couleurs du corps : ressortent sur le fond clair ET sombre de la scène', () => {
  for (const c of BODY_COLORS) {
    for (const bg of Object.values(AGENT_STAGE_BACKGROUNDS)) {
      assert.ok(contrastRatio(c.main, bg) >= 1.5, `${c.id} sur ${bg}`);
    }
  }
});

test('tabliers : visibles sur les deux fonds (directement, ou grâce au contour sombre sur fond clair)', () => {
  for (const a of APRON_COLORS) {
    for (const bg of Object.values(AGENT_STAGE_BACKGROUNDS)) {
      const direct = contrastRatio(a.color, bg) >= 1.5;
      const outlined = contrastRatio(a.color, AGENT_OUTLINE) >= 3 && contrastRatio(AGENT_OUTLINE, bg) >= 3;
      assert.ok(direct || outlined, `${a.id} sur ${bg}`);
    }
  }
});

test('contraste garanti pour TOUTES les combinaisons corps × tablier (ouvriers et Master)', () => {
  let count = 0;
  for (const master of [false, true]) {
    for (const body of BODY_COLORS) {
      for (const apron of APRON_COLORS) {
        const style: AgentStyle = { body: body.id, apron: apron.id, accessory: 'none' };
        const look = resolveAgentLook(style, master);
        count += 1;
        const base = master ? DEFAULT_MASTER_STYLE : DEFAULT_WORKER_STYLE;
        const original = body.id === base.body && apron.id === base.apron;
        if (!original) {
          assert.ok(contrastRatio(look.body, look.apron) >= MIN_BODY_APRON_RATIO, `corps/tablier ${body.id}/${apron.id}`);
        }
        assert.ok(contrastRatio(look.ink, look.apron) >= MIN_INK_RATIO, `lettre k ${body.id}/${apron.id}`);
        assert.ok(contrastRatio(look.digit, look.apron) >= MIN_DIGIT_RATIO, `chiffre ${body.id}/${apron.id}`);
      }
    }
  }
  assert.equal(count, 2 * BODY_COLORS.length * APRON_COLORS.length);
});

test('contraste : un tablier trop proche du corps est remplacé, un tablier clair garde une encre sombre', () => {
  const close = resolveAgentLook({ body: 'gris', apron: 'gris', accessory: 'none' }, false);
  assert.notEqual(close.apron, '#9CA3AF');
  const slate = resolveAgentLook({ body: 'orange', apron: 'ardoise', accessory: 'none' });
  assert.equal(slate.apron, '#475569');
  assert.equal(slate.ink, '#FFFFFF');
  const light = resolveAgentLook({ body: 'bleu', apron: 'menthe', accessory: 'none' });
  assert.equal(light.ink, '#292524');
});

test('accessoires : calques de 16×16 dans la zone sûre (loin des calques des poses)', () => {
  const { xMin, xMax, rows } = ACCESSORY_SAFE_ZONE;
  for (const a of ACCESSORIES) {
    for (const p of pixels(a.rows)) {
      const [x, y] = p.split(',').map(Number);
      assert.ok(x >= xMin && x <= xMax, `${a.id} : x=${x}`);
      assert.ok(rows.includes(y), `${a.id} : ligne ${y}`);
      // Calques des poses : x=0..1 et x=13..15 (lignes 0-4), lignes 13-15.
      assert.ok(x > 1 && x < 13 && y < 5, `${a.id} touche une zone de pose en ${p}`);
    }
    for (const line of Object.values(a.rows)) {
      assert.match(line, /^[.cqK]{16}$/);
    }
  }
});

test('accessoires du Master : aucun pixel sur la couronne, et le bandeau du projet (ligne 3) reste intact', () => {
  const crown = pixels(CROWN_ROWS);
  const allowed = accessoriesFor('master');
  assert.ok(allowed.some((a) => a.id === 'none'));
  assert.ok(allowed.length >= 2);
  for (const a of allowed) {
    for (const p of pixels(a.rows)) assert.ok(!crown.has(p), `${a.id} chevauche la couronne en ${p}`);
  }
  // Les accessoires interdits au Master sont bien ceux qui toucheraient la couronne.
  for (const a of ACCESSORIES.filter((x) => !x.master)) {
    assert.ok([...pixels(a.rows)].some((p) => crown.has(p) || p.endsWith(',0') || p.endsWith(',1')), a.id);
  }
  for (const a of ACCESSORIES) {
    for (const p of pixels(a.rows)) assert.ok(!p.endsWith(',3'), `${a.id} cache le bandeau en ${p}`);
  }
});

test('Master : un accessoire interdit est ignoré au rendu', () => {
  const look = resolveAgentLook({ body: 'gris', apron: 'gris', accessory: 'cap' }, true);
  assert.equal(look.accessory.id, 'none');
});

test('couleurs des accessoires visibles sur les deux fonds', () => {
  for (const a of ACCESSORIES.filter((x) => x.id !== 'none' && x.id !== 'glasses')) {
    for (const bg of Object.values(AGENT_STAGE_BACKGROUNDS)) {
      assert.ok(contrastRatio(a.c, bg) >= 1.5, `${a.id} c sur ${bg}`);
      assert.ok(contrastRatio(a.q, bg) >= 1.5, `${a.id} q sur ${bg}`);
    }
  }
});

test('clés de personnalisation', () => {
  assert.deepEqual([...AGENT_STYLE_KEYS], ['master', 'opus', 'sonnet', 'haiku']);
});
