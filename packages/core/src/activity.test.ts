import assert from 'node:assert/strict';
import { test } from 'node:test';

import { activityStreak, weekActivity } from './activity.ts';

const NOW = new Date('2026-12-09T09:00:00Z'); // mercredi

test('weekActivity : 7 jours, du plus ancien à aujourd’hui, heure de Paris', () => {
  const days = weekActivity(
    [
      '2026-12-09T08:00:00Z',
      '2026-12-09T08:30:00Z',
      '2026-12-08T23:30:00Z', // 00 h 30 à Paris le 9
      '2026-12-03T10:00:00Z',
      '2026-12-02T10:00:00Z', // hors fenêtre
      'pas une date',
    ],
    NOW,
  );
  assert.equal(days.length, 7);
  assert.deepEqual(
    days.map((d) => d.letter),
    ['J', 'V', 'S', 'D', 'L', 'M', 'M'],
  );
  assert.equal(days[6].key, '2026-12-09');
  assert.equal(days[6].count, 3);
  assert.equal(days[6].isToday, true);
  assert.equal(days[0].count, 1);
  assert.equal(
    days.reduce((n, d) => n + d.count, 0),
    4,
  );
});

test('activityStreak compte les jours d’affilée, aujourd’hui vide toléré', () => {
  const days = weekActivity(['2026-12-08T10:00:00Z', '2026-12-07T10:00:00Z', '2026-12-05T10:00:00Z'], NOW);
  assert.equal(activityStreak(days), 2);
  assert.equal(activityStreak(weekActivity([], NOW)), 0);
});

test('weekActivity : aucun jour sauté juste après le passage à l’heure d’été', () => {
  // Lundi 30 mars 2026 à 0 h 30 à Paris ; le dimanche 29 n’a duré que 23 heures.
  const days = weekActivity(['2026-03-29T10:00:00Z'], new Date('2026-03-29T22:30:00Z'));
  assert.deepEqual(
    days.map((d) => d.key),
    ['2026-03-24', '2026-03-25', '2026-03-26', '2026-03-27', '2026-03-28', '2026-03-29', '2026-03-30'],
  );
  assert.equal(days[5].count, 1);
});
