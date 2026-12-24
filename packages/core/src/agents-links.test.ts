import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AgentColumnId, BatterySlot } from './agents.ts';
import { AGENT_COLUMNS } from './agents.ts';
import {
  accountLink,
  cablePlan,
  findBridges,
  masterLines,
  SCENE,
  sceneGeo,
  segmentsOf,
  slotAt,
  trunkXs,
  type AccountIndex,
  type CableWorker,
  type NetLine,
  type SceneGeo,
} from './agents-links.ts';

const SLOTS: BatterySlot[] = [
  { profileId: 'claude-1', label: 'Claude 1' },
  { profileId: 'claude-2', label: 'Claude 2' },
];
const MASTER_W = 128;
/** Largeurs de zone : téléphone, tablette, deux PC. */
const WIDTHS = [278, 326, 686, 840, 1192];

type Counts = Partial<Record<AgentColumnId, number>>;
const counts = (c: Counts) => ({ queued: 0, running: 0, review: 0, correction: 0, merging: 0, ...c }) as Record<AgentColumnId, number>;
const worker = (account: AccountIndex, station: AgentColumnId, index: number): CableWorker => ({ id: `${station}${index}`, account, station, index });

/** La scène complète : géométrie, câbles et traits gris, comme l'appli les demande. */
function scene(W: number, c: Counts, workers: CableWorker[]) {
  const n = counts(c);
  const places = { ...n, running: Math.max(n.running, 8) };
  const g = sceneGeo(W, W < SCENE.narrowMax ? 420 : 250, places);
  const plan = cablePlan(g, MASTER_W, workers);
  const lines: NetLine[] = [
    ...masterLines(g, n, W < SCENE.narrowMax ? 300 : g.T).map((pts) => ({ net: 'master', pts })),
    ...plan.cables.map((k) => ({ net: `compte${k.account}`, pts: k.pts })),
  ];
  return { g, n, plan, lines };
}

/** Aucun segment de deux réseaux différents sur la même droite (ou à moins de 5 px) avec des portées qui se chevauchent. */
function assertNoOverlap(lines: NetLine[], what: string) {
  const segs = segmentsOf(lines);
  for (const [i, a] of segs.entries()) {
    for (const b of segs.slice(i + 1)) {
      if (a.net === b.net || a.horizontal !== b.horizontal || Math.abs(a.at - b.at) >= 5) continue;
      assert.ok(Math.min(a.to, b.to) <= Math.max(a.from, b.from), `${what} : ${JSON.stringify(a)} et ${JSON.stringify(b)} se superposent`);
    }
  }
}

type Box = { x: number; y: number; w: number; h: number; what: string };

/** Titres, personnages (avec leur nom) et étiquettes : aucun câble ne doit les traverser. */
function boxes(g: SceneGeo, n: Record<AgentColumnId, number>, workers: CableWorker[]): Box[] {
  const out: Box[] = AGENT_COLUMNS.map((c) => ({ x: g.st[c.id].ox + g.titleX, y: g.railY + g.st[c.id].oy, w: 125, h: 30, what: `titre ${c.id}` }));
  for (const c of AGENT_COLUMNS) {
    for (let i = 0; i < n[c.id]; i++) {
      const p = slotAt(g, c.id, i);
      out.push({ x: p.x - 8, y: g.railY + p.y, w: SCENE.slotW + 16, h: SCENE.slotH, what: `personnage ${c.id}${i}` });
    }
  }
  for (const w of workers) {
    const p = slotAt(g, w.station, w.index);
    out.push({ x: p.x + SCENE.screenX, y: g.railY + p.y + SCENE.tagTop, w: SCENE.tagW, h: SCENE.tagH, what: `étiquette ${w.id}` });
  }
  return out;
}

function assertClear(g: SceneGeo, cables: { id: string; pts: { x: number; y: number }[] }[], obstacles: Box[]) {
  for (const k of cables) {
    for (const s of segmentsOf([{ net: 'k', pts: k.pts }])) {
      for (const b of obstacles) {
        const [across, down] = s.horizontal ? [s.at, null] : [null, s.at];
        const hit =
          across !== null
            ? across > b.y && across < b.y + b.h && s.to > b.x && s.from < b.x + b.w
            : (down as number) > b.x && (down as number) < b.x + b.w && s.to > b.y && s.from < b.y + b.h;
        assert.ok(!hit, `largeur ${g.W} : le câble ${k.id} traverse ${b.what}`);
      }
    }
  }
}

function check(W: number, c: Counts, workers: CableWorker[]) {
  const s = scene(W, c, workers);
  const what = `largeur ${W}, ${workers.length} câble(s)`;
  assert.equal(s.plan.cables.length, workers.length, what);
  assertNoOverlap(s.lines, what);
  assertClear(s.g, s.plan.cables, boxes(s.g, s.n, workers));
  for (const k of s.plan.cables) {
    for (const p of k.pts) assert.ok(p.x >= 0 && p.x <= W && Number.isInteger(p.x) && Number.isInteger(p.y), `${what} : point hors zone ${p.x},${p.y}`);
    const end = k.pts[k.pts.length - 1];
    const w = workers.find((x) => x.id === k.id) as CableWorker;
    const p = slotAt(s.g, w.station, w.index);
    assert.deepEqual(end, { x: p.x + SCENE.screenX + SCENE.screenW + 2, y: s.g.railY + p.y + SCENE.screenTop + SCENE.screenH / 2 }, `${what} : arrivée sur le bon écran`);
    assert.equal(k.pts[0].y, s.g.T, `${what} : départ sous la batterie`);
  }
  return s;
}

test('accountLink : batterie, autre IA connue, inconnu', () => {
  assert.deepEqual(accountLink('claude-1', SLOTS), { slot: 0, name: 'Claude 1' });
  assert.deepEqual(accountLink('claude-2', SLOTS), { slot: 1, name: 'Claude 2' });
  // l'emplacement de la batterie fait foi, pas la forme de l'identifiant
  assert.deepEqual(accountLink('perso', [{ profileId: 'perso', label: 'Claude 1' }, SLOTS[1]]), { slot: 0, name: 'Claude 1' });
  assert.deepEqual(accountLink('claude-3', SLOTS), { slot: null, name: 'Claude 3' });
  assert.deepEqual(accountLink('antigravity', SLOTS), { slot: null, name: 'Gemini' });
  assert.equal(accountLink('mystere', SLOTS), null);
  assert.equal(accountLink(null, SLOTS), null);
});

test('aucun chantier : aucun câble, aucun départ', () => {
  for (const W of WIDTHS) {
    const s = check(W, {}, []);
    assert.deepEqual(s.plan.departures, [null, null]);
  }
});

test('deux comptes, un chantier chacun : couloirs et descentes séparés, ponts aux croisements', () => {
  for (const W of WIDTHS) {
    for (const second of ['running', 'correction'] as const) {
      const w = [worker(0, 'running', 0), worker(1, second, second === 'running' ? 1 : 0)];
      const s = check(W, { running: second === 'running' ? 2 : 1, correction: second === 'running' ? 0 : 1 }, w);
      const [a, b] = s.plan.cables;
      assert.ok(Math.abs(a.pts[1].y - b.pts[1].y) >= 8, 'un couloir par compte');
      assert.ok(Math.abs(a.pts[2].x - b.pts[2].x) >= 8, 'une descente par compte');
      // le bus gris est toujours franchi par un pont, jamais raccordé
      for (const br of findBridges(s.lines)) assert.notEqual(br.over, br.under);
    }
  }
});

test('deux chantiers du même compte : un tronc commun qui se divise', () => {
  for (const W of WIDTHS) {
    const s = check(W, { running: 2 }, [worker(0, 'running', 0), worker(0, 'running', 1)]);
    const [a, b] = s.plan.cables;
    assert.deepEqual(a.pts.slice(0, 3), b.pts.slice(0, 3));
    assert.equal(a.pts[3].x, b.pts[3].x);
    assert.notEqual(a.pts[3].y, b.pts[3].y);
    assert.equal(s.plan.departures[1], null);
  }
});

test('huit chantiers en cours, comptes mêlés : deux troncs, rien de superposé', () => {
  for (const W of WIDTHS) {
    const workers = Array.from({ length: 8 }, (_, i) => worker((i % 2) as AccountIndex, 'running', i));
    const s = check(W, { queued: 2, running: 8, review: 1, correction: 1, merging: 1 }, workers);
    assert.equal(new Set(s.plan.cables.map((k) => k.pts[2].x)).size, 2);
  }
});

test('correction qui travaille : le câble va à la station de correction', () => {
  for (const W of WIDTHS) {
    const s = check(W, { running: 3, correction: 2 }, [worker(1, 'running', 2), worker(0, 'correction', 1)]);
    assert.equal(s.plan.cables[1].pts[2].x, trunkXs(s.g, 'correction')[0]);
  }
});

test('à relire sans correction, compte inconnu : aucun câble, seulement les traits gris', () => {
  for (const W of WIDTHS) {
    const s = check(W, { review: 3 }, []);
    assert.ok(s.lines.every((l) => l.net === 'master'));
    assert.deepEqual(findBridges(s.lines), []);
  }
});

test('écran étroit et large : empilé ou côte à côte', () => {
  const narrow = scene(326, {}, []).g;
  const wide = scene(1192, {}, []).g;
  assert.equal(narrow.wide, false);
  assert.equal(narrow.narrow, true);
  assert.equal(wide.wide, true);
  assert.ok(narrow.st.running.oy > 0);
  assert.equal(wide.st.running.oy, 0);
});

test('un horizontal qui croise un vertical d’un autre réseau fait un pont', () => {
  const h = { net: 'compte0', pts: [{ x: 0, y: 10 }, { x: 40, y: 10 }] };
  const v = { net: 'master', pts: [{ x: 20, y: 0 }, { x: 20, y: 30 }] };
  assert.deepEqual(findBridges([h, v]), [{ x: 20, y: 10, over: 'compte0', under: 'master' }]);
  assert.deepEqual(findBridges([h, { ...v, net: 'compte0' }]), []);
});
