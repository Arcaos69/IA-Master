import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  inlinePlainText,
  isNothingToDo,
  type MdBlock,
  parseInline,
  parseMarkdown,
  safeLinkHref,
  splitStableBlocks,
} from './markdown.ts';

test('splitStableBlocks : mêmes blocs que le texte entier, à chaque étape de l’écriture', () => {
  const text = [
    '# Titre',
    '',
    'Un paragraphe',
    'sur deux lignes.',
    '',
    '- un',
    '',
    '- deux',
    '',
    '  suite indentée',
    '',
    '',
    '> citation',
    '',
    '| a | b |',
    '|---|---|',
    '| 1 | 2 |',
    '',
    '1. premier',
    '',
    'Fin.',
    '',
  ].join('\r\n');
  for (let i = 0; i <= text.length; i++) {
    const part = text.slice(0, i);
    assert.deepEqual(splitStableBlocks(part).flatMap(parseMarkdown), parseMarkdown(part), JSON.stringify(part));
  }
});

test('splitStableBlocks : les morceaux finis ne changent plus', () => {
  const before = splitStableBlocks('Un.\n\nDeux.\n\nTro');
  const after = splitStableBlocks('Un.\n\nDeux.\n\nTrois.\n\nQuatre');
  assert.deepEqual(before, ['Un.', 'Deux.', 'Tro']);
  assert.deepEqual(after.slice(0, 2), before.slice(0, 2));
  assert.deepEqual(splitStableBlocks('- a\n\n- b'), ['- a\n\n- b']);
  assert.deepEqual(splitStableBlocks(''), []);
});

test('isNothingToDo : encadré « Tu n’as rien à faire »', () => {
  const yes = (s: string) => {
    const b = parseMarkdown(s)[0];
    return b?.kind === 'paragraph' && isNothingToDo(b.content);
  };
  assert.equal(yes("Tu n'as rien à faire pour l'instant."), true);
  assert.equal(yes('Tu n’as rien à faire.'), true);
  assert.equal(yes("**Tu n'as rien à faire** pour l'instant"), true);
  assert.equal(yes("**Tu n’as rien à faire pour l’instant.** Le Master s'en occupe."), true);
  assert.equal(yes("tu n'as rien à faire : attends la fin."), true);
  assert.equal(yes("TU N'AS RIEN À FAIRE"), true);
  assert.equal(yes("Tu n'as rien à faire\nLe Master continue."), true);
  // Phrase au milieu d'un paragraphe, autre texte, texte vide : pas d'encadré.
  assert.equal(yes("Pour l'instant, tu n'as rien à faire."), false);
  assert.equal(yes("Tu n'as rien à faires"), false);
  assert.equal(yes('Tu as quelque chose à faire.'), false);
  assert.equal(yes(''), false);
  assert.equal(isNothingToDo([]), false);
  assert.equal(isNothingToDo([{ kind: 'text', text: '   ' }]), false);
});

/** Vraie réponse du Master (10/12/2026) qui s'affichait avec ses ** , # et | bruts. */
const REAL = `Les 6 chantiers sont fusionnés. Sur les 6, 3 changent ce que tu vois dans l'app : ce sont les seuls à tester.

## Avant de tester
1. **Attends 5 à 10 minutes.** Les tests GitHub des deux dernières fusions tournent encore.
2. **Mets à jour le serveur :** dans **Réglages**, sur la carte de ton serveur, appuie sur **Mettre à jour**.

## Ce que tu peux tester

### 1. Barre de saisie façon Claude (#18), dans n'importe quelle discussion
| À essayer | Résultat attendu |
|---|---|
| Glisser un fichier dans la discussion (ordinateur) | Un cadre de dépôt apparaît |
| Coller une capture d'écran avec Ctrl+V (ordinateur) | Elle se joint avec un nom du type « capture-2026-12-10-14h32.png » |
| Passer la souris sur un message | Un bouton **Copier** apparaît |

### 2. Bascule Claude 1 ↔ 2 (#20), dans l'onglet **Quotas**
- **Vrais pourcentages :** les jauges Claude affichent ta vraie consommation.
- **Bonus de #25 :** sur le même écran, le compteur de conso montre ce que chaque réponse a coûté.

## Ce que tu n'as pas à tester
| Chantier | Ce qu'il fait | Preuve que ça marche |
|---|---|---|
| #24 Intégration de \`main\` | Les chantiers résolvent eux-mêmes leurs conflits avec \`main\` | #18 et #20 ont résolu leurs conflits tout seuls |`;

function kinds(blocks: MdBlock[]) {
  return blocks.map((b) => (b.kind === 'heading' ? `h${b.level}` : b.kind));
}

test('la vraie réponse du Master devient titres, listes et tableaux, sans ** ni # ni | visibles', () => {
  const blocks = parseMarkdown(REAL);
  assert.deepEqual(kinds(blocks), ['paragraph', 'h2', 'list', 'h2', 'h3', 'table', 'h3', 'list', 'h2', 'table']);
  const list = blocks[2];
  assert.ok(list.kind === 'list');
  assert.deepEqual(list.items.map((it) => it.number), [1, 2]);
  assert.equal(list.items[0].content[0].kind, 'strong');
  assert.equal(inlinePlainText(list.items[1].content), 'Mets à jour le serveur : dans Réglages, sur la carte de ton serveur, appuie sur Mettre à jour.');
  const h3 = blocks[4];
  assert.ok(h3.kind === 'heading');
  assert.equal(inlinePlainText(h3.content), "1. Barre de saisie façon Claude (#18), dans n'importe quelle discussion");
  const table = blocks[5];
  assert.ok(table.kind === 'table');
  assert.equal(table.header.length, 2);
  assert.equal(table.rows.length, 3);
  assert.equal(inlinePlainText(table.rows[2][1]), 'Un bouton Copier apparaît');
  const last = blocks[9];
  assert.ok(last.kind === 'table');
  assert.deepEqual(last.rows[0][0].map((n) => n.kind), ['text', 'code']);
  const all = JSON.stringify(blocks);
  assert.doesNotMatch(all, /\*\*/);
  assert.doesNotMatch(all, /"## /);
});

test('gras, italique, barré, code et échappements', () => {
  assert.deepEqual(parseInline('a **b** *c* _d_ ~~e~~ `f*g`'), [
    { kind: 'text', text: 'a ' },
    { kind: 'strong', children: [{ kind: 'text', text: 'b' }] },
    { kind: 'text', text: ' ' },
    { kind: 'em', children: [{ kind: 'text', text: 'c' }] },
    { kind: 'text', text: ' ' },
    { kind: 'em', children: [{ kind: 'text', text: 'd' }] },
    { kind: 'text', text: ' ' },
    { kind: 'strike', children: [{ kind: 'text', text: 'e' }] },
    { kind: 'text', text: ' ' },
    { kind: 'code', text: 'f*g' },
  ]);
  assert.deepEqual(parseInline('\\*pas\\* en italique'), [{ kind: 'text', text: '*pas* en italique' }]);
  assert.deepEqual(parseInline('***fort***')[0], { kind: 'strong', children: [{ kind: 'em', children: [{ kind: 'text', text: 'fort' }] }] });
  assert.equal(parseInline('*a **b** c*')[0].kind, 'em');
  assert.deepEqual(parseInline('nom_de_fichier.ts'), [{ kind: 'text', text: 'nom_de_fichier.ts' }]);
  assert.deepEqual(parseInline('2 * 3 * 4'), [{ kind: 'text', text: '2 * 3 * 4' }]);
});

test('un gras pas encore fermé pendant l’écriture reste du texte, sans planter', () => {
  assert.deepEqual(parseInline('**Atten'), [{ kind: 'text', text: '**Atten' }]);
  assert.deepEqual(kinds(parseMarkdown('| A | B |\n|--')), ['paragraph']);
  assert.deepEqual(kinds(parseMarkdown('| A | B |\n|---|---|\n| 1')), ['table']);
});

test('liens : web et e-mail seulement, jamais javascript:', () => {
  assert.deepEqual(parseInline('[site](https://exemple.fr/a_(b))'), [
    { kind: 'link', href: 'https://exemple.fr/a_(b)', children: [{ kind: 'text', text: 'site' }] },
  ]);
  assert.deepEqual(parseInline('[clique](javascript:alert(1))'), [{ kind: 'text', text: 'clique' }]);
  assert.equal(safeLinkHref('data:text/html,x'), null);
  const bare = parseInline('Voir https://ia-master-eight.vercel.app/projets. Merci');
  assert.deepEqual(bare[1], { kind: 'link', href: 'https://ia-master-eight.vercel.app/projets', children: [{ kind: 'text', text: 'https://ia-master-eight.vercel.app/projets' }] });
  assert.deepEqual(parseInline('<b onclick="x">gras</b>'), [{ kind: 'text', text: '<b onclick="x">gras</b>' }]);
});

test('listes imbriquées, cases à cocher, citations, séparateurs', () => {
  const blocks = parseMarkdown('- un\n  - un.a\n    suite\n- [x] fait\n- [ ] à faire\n\n> cité **fort**\n\n---\n\nfin');
  assert.deepEqual(kinds(blocks), ['list', 'quote', 'rule', 'paragraph']);
  const list = blocks[0];
  assert.ok(list.kind === 'list');
  assert.deepEqual(list.items.map((it) => [it.depth, it.checked, inlinePlainText(it.content)]), [
    [0, null, 'un'],
    [1, null, 'un.a\nsuite'],
    [0, true, 'fait'],
    [0, false, 'à faire'],
  ]);
  const quote = blocks[1];
  assert.ok(quote.kind === 'quote');
  assert.equal(quote.blocks[0].kind, 'paragraph');
});

test('alignement des colonnes et cellules manquantes', () => {
  const [t] = parseMarkdown('| a | b | c |\n|:--|:-:|--:|\n| 1 | x \\| y |');
  assert.ok(t.kind === 'table');
  assert.deepEqual(t.align, ['left', 'center', 'right']);
  assert.deepEqual(t.rows[0].map(inlinePlainText), ['1', 'x | y', '']);
});

test('les retours à la ligne d’un paragraphe sont gardés', () => {
  const [p] = parseMarkdown('ligne 1\nligne 2');
  assert.ok(p.kind === 'paragraph');
  assert.deepEqual(p.content.map((n) => n.kind), ['text', 'break', 'text']);
});
