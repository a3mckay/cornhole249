import fs from 'fs';
import path from 'path';
import { scoreError, specialsFor, placesFor, specialsInGame, specialLines, statChips, placeLabel } from '../lib/gameScoring';
import { cribbage } from './cribbageConfig';

// The same results the server's scorer is tested against.
const { cases } = JSON.parse(fs.readFileSync(
  path.resolve(__dirname, '../../../server/__tests__/shared/scoringCases.json'), 'utf8',
));

describe('shared scoring cases', () => {
  test.each(cases.map((c) => [c.name, c]))('%s', (_name, c) => {
    const cfg = cribbage({ target: c.settings?.target });
    expect(scoreError(cfg, c.scores, c.type)).toBe(c.error || null);
    if (c.error) return;
    expect(placesFor(c.scores)).toEqual(c.places);
    const best = Math.max(...c.scores);
    expect(c.scores.map((s) => (s === best ? [] : specialsFor(cfg, s).map((x) => x.key)))).toEqual(c.specials);
  });
});

describe('saved games', () => {
  const people = [
    { user_id: 1, display_name: 'Alex', stats: { skunk: 2, double_skunk: 1, hand29: 1 } },
    { user_id: 2, display_name: 'Blair', stats: { 'skunk:against': 1 } },
    { user_id: 3, display_name: 'Casey', stats: { 'skunk:against': 1, 'double_skunk:against': 1 } },
  ];
  test('each beaten player shows only their worst result', () => {
    expect(specialsInGame(cribbage(), people).map((r) => [r.special.key, r.players.map((p) => p.user_id)]))
      .toEqual([['double_skunk', [3]], ['skunk', [2]]]);
    expect(specialLines(cribbage(), people)).toEqual(['🦨🦨 Casey double-skunked', '🦨 Blair skunked']);
  });
  test('stat chips and places read naturally', () => {
    expect(statChips(cribbage(), [people[0]])).toEqual(['🌟 29 hand']);
    expect(statChips(cribbage(), [people[1]])).toEqual([]);
    expect([1, 2, 3, 4, 11, 21].map(placeLabel)).toEqual(['🥇 1st', '🥈 2nd', '🥉 3rd', '4th', '11th', '21st']);
  });
});
