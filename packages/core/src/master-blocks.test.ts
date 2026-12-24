import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type BlockKind, MAX_BLOCKS_PER_REPLY, parseBlock, parseMasterBlocks, REACTION_EMOJIS, splitMasterMessage } from './master-blocks.ts';

const PROMPT = 'Objectif : ajouter l’écran de connexion.\nFichiers : src/login.tsx.\nVérifications : npm test.';
const chantier = (o: Record<string, unknown> = {}) => '```chantier\n' + JSON.stringify({ titre: 'Écran de connexion', prompt: PROMPT, ...o }) + '\n```';

test('un bloc chantier valide est lu, le texte autour reste du texte', () => {
  const message = `Je lance ça tout de suite.\n\n${chantier()}\n\nJe te dis quand c’est prêt.`;
  const parts = splitMasterMessage(message);
  assert.deepEqual(parts.map((p) => p.kind), ['text', 'action', 'text']);
  const blocks = parseMasterBlocks(message);
  assert.equal(blocks.length, 1);
  assert.deepEqual(blocks[0], {
    ok: true,
    index: 0,
    lang: 'chantier',
    block: { kind: 'chantier', titre: 'Écran de connexion', prompt: PROMPT },
  });
});

test('les six actions sont reconnues, dans l’ordre, avec leurs champs', () => {
  const message = [
    chantier(),
    '```corriger\n{"chantier":"3f9a1c2b","prompt":"Corrige le test qui échoue puis relance npm test."}\n```',
    '```fusionner\n{"chantier":"3f9a1c2b"}\n```',
    '```fermer\n{"chantier":"3f9a1c2b","raison":"Doublon."}\n```',
    '```fermer\n{"chantier":"3f9a1c2b"}\n```',
    '```note\n{"texte":"Brancher les notifications."}\n```',
    '```terminer\n{"etape":"1a2b3c4d"}\n```',
    '```question\n{"texte":"Un écran ou deux ?"}\n```',
  ].join('\n\n');
  const blocks = parseMasterBlocks(message);
  assert.deepEqual(blocks.map((b) => b.ok && b.block.kind), ['chantier', 'corriger', 'fusionner', 'fermer', 'fermer', 'note', 'terminer', 'question']);
  assert.deepEqual(blocks.map((b) => b.index), [0, 1, 2, 3, 4, 5, 6, 7]);
  const terminer = blocks[6];
  assert.ok(terminer.ok && terminer.block.kind === 'terminer' && terminer.block.etape === '1a2b3c4d');
  const fermer = blocks[3];
  assert.ok(fermer.ok && fermer.block.kind === 'fermer' && fermer.block.raison === 'Doublon.');
  const sansRaison = blocks[4];
  assert.ok(sansRaison.ok && sansRaison.block.kind === 'fermer' && sansRaison.block.raison === '');
});

test('la clé « apres » est optionnelle : identifiant, « precedent », ou refus clair', () => {
  const ok = (o: Record<string, unknown>) => {
    const r = parseBlock('chantier', JSON.stringify({ titre: 'Écran de connexion', prompt: PROMPT, ...o }));
    assert.ok(r.ok, JSON.stringify(o));
    return r.block.kind === 'chantier' ? r.block : null;
  };
  assert.equal(ok({})?.apres, undefined);
  assert.equal('apres' in (ok({}) ?? {}), false);
  assert.equal(ok({ apres: '3F9A1C2B' })?.apres, '3f9a1c2b');
  assert.equal(ok({ apres: ' precedent ' })?.apres, 'precedent');
  assert.equal(ok({ apres: 'Précédent' })?.apres, 'precedent');
  const bad = (apres: unknown) => {
    const r = parseBlock('chantier', JSON.stringify({ titre: 'Écran de connexion', prompt: PROMPT, apres }));
    assert.equal(r.ok, false);
    return r.ok ? '' : r.error;
  };
  assert.match(bad(42), /« apres » doit être un texte/);
  assert.match(bad('le premier'), /« apres » doit être l’identifiant/);
  assert.match(bad('abc'), /« apres » doit être l’identifiant/);
  assert.match(bad(''), /« apres » doit être l’identifiant/);
});

test('« corriger » accepte aussi « apres » (identifiant ou « precedent »), avec les mêmes refus', () => {
  const ok = (o: Record<string, unknown>) => {
    const r = parseBlock('corriger', JSON.stringify({ chantier: '1a5a53aa', prompt: PROMPT, ...o }));
    assert.ok(r.ok, JSON.stringify(o));
    return r.block.kind === 'corriger' ? r.block : null;
  };
  assert.equal('apres' in (ok({}) ?? {}), false);
  assert.equal(ok({ apres: '53459871' })?.apres, '53459871');
  assert.equal(ok({ apres: 'Precedent' })?.apres, 'precedent');
  const bad = (apres: unknown) => {
    const r = parseBlock('corriger', JSON.stringify({ chantier: '1a5a53aa', prompt: PROMPT, apres }));
    assert.equal(r.ok, false);
    return r.ok ? '' : r.error;
  };
  assert.match(bad(7), /« apres » doit être un texte/);
  assert.match(bad('abc'), /« apres » doit être l’identifiant/);
});

test('l’analyse est stricte : JSON invalide, mauvais types, clés inconnues, champs trop courts ou trop longs', () => {
  const bad = (lang: BlockKind, body: string) => {
    const r = parseBlock(lang, body);
    assert.equal(r.ok, false, body);
    return r.ok ? '' : r.error;
  };
  assert.match(bad('chantier', '{titre: "x"}'), /JSON illisible/);
  assert.match(bad('chantier', '[1,2]'), /un seul objet/);
  assert.match(bad('chantier', 'null'), /un seul objet/);
  assert.match(bad('chantier', '{"titre":"Connexion"}'), /« prompt » doit être un texte/);
  assert.match(bad('chantier', JSON.stringify({ titre: 'Connexion', prompt: 42 })), /« prompt » doit être un texte/);
  assert.match(bad('chantier', JSON.stringify({ titre: 'Connexion', prompt: 'trop court' })), /« prompt » est trop court/);
  assert.match(bad('chantier', JSON.stringify({ titre: 'ab', prompt: PROMPT })), /« titre » est trop court/);
  assert.match(bad('chantier', JSON.stringify({ titre: 'x'.repeat(121), prompt: PROMPT })), /« titre » est trop long/);
  assert.match(bad('chantier', JSON.stringify({ titre: 'Connexion', prompt: PROMPT, description: 'x' })), /clé inconnue : « description »/);
  assert.match(bad('corriger', JSON.stringify({ chantier: 'abc', prompt: PROMPT })), /« chantier » est trop court/);
  assert.match(bad('fusionner', '{}'), /« chantier » doit être un texte/);
  assert.match(bad('fusionner', '{"chantier":"3f9a1c2b","force":true}'), /clé inconnue/);
  assert.match(bad('fermer', '{"chantier":"3f9a1c2b","raison":3}'), /« raison » doit être un texte/);
  assert.match(bad('note', '{"texte":"   "}'), /« texte » est vide/);
  assert.match(bad('note', JSON.stringify({ texte: 'x'.repeat(2001) })), /trop long/);
  assert.match(bad('terminer', '{"etape":"  "}'), /« etape » est vide/);
  assert.match(bad('terminer', '{}'), /« etape » doit être un texte/);
  assert.match(bad('terminer', '{"etape":"1a2b3c4d","force":true}'), /clé inconnue : « force »/);
  assert.match(bad('question', '{"texte":""}'), /« texte » est vide/);
});

test('la clé « renfort » : un booléen ou rien, sur « chantier » et « corriger »', () => {
  for (const [lang, base] of [
    ['chantier', { titre: 'Écran de connexion', prompt: PROMPT }],
    ['corriger', { chantier: '1a5a53aa', prompt: PROMPT }],
  ] as const) {
    const read = (o: object) => parseBlock(lang, JSON.stringify({ ...base, ...o }));
    assert.deepEqual(read({ renfort: true }), { ok: true, block: { kind: lang, ...base, renfort: true } });
    for (const o of [{}, { renfort: false }]) assert.deepEqual(read(o), { ok: true, block: { kind: lang, ...base } });
    for (const renfort of ['true', 1, null, {}]) {
      const r = read({ renfort });
      assert.match(r.ok ? '' : r.error, /« renfort » doit être true ou false/, JSON.stringify(renfort));
    }
  }
});

test('le bloc reagir accepte seulement les emojis de la liste fermée et une seule clé', () => {
  for (const emoji of REACTION_EMOJIS) {
    assert.deepEqual(parseBlock('reagir', JSON.stringify({ emoji })), { ok: true, block: { kind: 'reagir', emoji } });
  }
  assert.deepEqual(REACTION_EMOJIS, ['👍', '✅', '👌', '👀', '🙏']);
  const bad = (body: string) => {
    const r = parseBlock('reagir', body);
    assert.equal(r.ok, false, body);
    return r.ok ? '' : r.error;
  };
  assert.match(bad('{"emoji":"😂"}'), /« emoji » non autorisé : 👍 ✅ 👌 👀 🙏 seulement/);
  assert.match(bad('{"emoji":"👍👍"}'), /non autorisé/);
  assert.match(bad('{"emoji":""}'), /non autorisé/);
  assert.match(bad('{"emoji":3}'), /« emoji » doit être un texte/);
  assert.match(bad('{}'), /« emoji » doit être un texte/);
  assert.match(bad('{"emoji":"👍","texte":"ok"}'), /clé inconnue : « texte »/);
  const parsed = parseMasterBlocks('```reagir\n{"emoji":"✅"}\n```');
  assert.deepEqual(parsed.map((b) => b.ok && b.block.kind), ['reagir']);
});

test('un bloc invalide est signalé avec son rang, les autres blocs restent valides', () => {
  const message = `${chantier({ prompt: 'court' })}\n\n${'```note\n{"texte":"ok"}\n```'}`;
  const [a, b] = parseMasterBlocks(message);
  assert.equal(a.ok, false);
  assert.equal(a.index, 0);
  assert.equal(a.lang, 'chantier');
  assert.equal(b.ok, true);
  assert.equal(b.index, 1);
});

test('les autres blocs de code ne sont pas des actions', () => {
  const message = 'Voici le prompt :\n```prompt\nFais ceci.\n```\net du code :\n```ts\nconst a = 1;\n```\n```\nsans langage\n```';
  assert.deepEqual(parseMasterBlocks(message), []);
  const codes = splitMasterMessage(message).filter((p) => p.kind === 'code');
  assert.deepEqual(codes.map((p) => p.kind === 'code' && p.lang), ['prompt', 'ts', '']);
});

test('un bloc à quatre accents graves peut contenir des blocs de trois (prompt avec du code)', () => {
  const inner = { titre: 'Réécrire le parseur', prompt: `Objectif : réécrire.\nExemple :\n\`\`\`ts\nconst a = 1;\n\`\`\`\nFin du prompt, vérifier avec npm test.` };
  const message = '````chantier\n' + JSON.stringify(inner) + '\n````\nSuite.';
  const [b] = parseMasterBlocks(message);
  assert.ok(b.ok && b.block.kind === 'chantier' && b.block.prompt.includes('```ts'));
  // Et un prompt écrit avec de vrais retours à la ligne et des accents graves dans le JSON reste refusé proprement.
  const raw = '````chantier\n{"titre": "Test", "prompt": "Objectif :\n```ts\nx\n```\nFin du prompt de vérification."}\n````';
  const [r] = parseMasterBlocks(raw);
  assert.equal(r.ok, false);
});

test('un bloc jamais fermé (réponse coupée) n’est pas exécuté', () => {
  const [b] = parseMasterBlocks('Je lance.\n```chantier\n{"titre":"x"');
  assert.equal(b.ok, false);
  assert.match(b.ok ? '' : b.error, /jamais fermé/);
});

test('trop de blocs dans une réponse : les derniers sont refusés', () => {
  const message = Array.from({ length: MAX_BLOCKS_PER_REPLY + 2 }, (_, i) => `\`\`\`note\n{"texte":"n${i}"}\n\`\`\``).join('\n');
  const blocks = parseMasterBlocks(message);
  assert.equal(blocks.length, MAX_BLOCKS_PER_REPLY + 2);
  assert.ok(blocks.slice(0, MAX_BLOCKS_PER_REPLY).every((b) => b.ok));
  assert.ok(blocks.slice(MAX_BLOCKS_PER_REPLY).every((b) => !b.ok && /trop de blocs/.test(b.error)));
});

test('la balise est insensible à la casse et aux fins de ligne Windows ; une balise inconnue n’est pas une action', () => {
  const [a] = parseMasterBlocks('```Note\r\n{"texte":"ok"}\r\n```');
  assert.ok(a.ok);
  assert.deepEqual(parseMasterBlocks('```notes\n{"texte":"ok"}\n```'), []);
  assert.deepEqual(parseMasterBlocks('Du texte sans bloc.'), []);
  assert.deepEqual(parseMasterBlocks(''), []);
});
