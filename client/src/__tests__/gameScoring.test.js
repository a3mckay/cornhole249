import fs from 'fs';
import path from 'path';
import { judge, specialsFor, gameSides, pluralName, joinNames, specialsInGame, specialLines, statChips, placeLabel } from '../lib/gameScoring';
import { cribbage, testGame } from './cribbageConfig';

// The same results the server's scorer is tested against.
const { cases } = JSON.parse(fs.readFileSync(
  path.resolve(__dirname, '../../../server/__tests__/shared/scoringCases.json'), 'utf8',
));

describe('shared scoring cases', () => {
  test.each(cases.map((c) => [c.name, c]))('%s', (_name, c) => {
    const cfg = c.game ? testGame(c.game, c.settings) : cribbage({ target: c.settings?.target });
    const sides = c.rounds ? c.rounds.map((rounds) => ({ rounds }))
      : c.given ? c.given.map((place) => ({ place }))
        : c.scores.map((score) => ({ score }));
    const verdict = judge(cfg, c.type, sides);
    expect(verdict.error || null).toBe(c.error || null);
    if (c.error) return;
    expect(verdict.places).toEqual(c.places);
    expect(verdict.draw).toBe(!!c.draw);
    if (c.totals || c.scores) expect(verdict.scores).toEqual(c.totals || c.scores);
    expect(verdict.scores.map((s, i) => (verdict.places[i] === 1 ? [] : specialsFor(cfg, s).map((x) => x.key)))).toEqual(c.specials);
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
  test("a team's stats count once, however many played", () => {
    const team = [1, 2, 3].map((id) => ({ user_id: id, stats: { blank_end: 2, takeout: id } }));
    expect(statChips(testGame('stones'), team)).toEqual(['⬜ Blank ends ×2', '💥 Takeouts ×6']);
    expect(statChips(testGame('stones'), [], { blank_end: 1 })).toEqual(['⬜ Blank ends']);
  });
  test('the two sides: draws, named teams with nobody listed, no scores', () => {
    const p = (id, team, extra) => ({ user_id: id, display_name: `P${id}`, team, ...extra });
    const draw = gameSides({ participants: [p(1, 1, { score: 4, is_draw: 1 }), p(2, 2, { score: 4, is_draw: 1 })] }, testGame('stones'));
    expect([draw.winner, draw.sides.map((s) => s.score)]).toEqual([0, [4, 4]]);
    const byName = gameSides({
      participants: [], team1_id: 5, team1_name: 'Rocks', team1_score: 3, team2_id: 6, team2_name: 'Rollers', team2_score: 7, winner_team: 2,
    }, testGame('stones'));
    expect([byName.winner, byName.sides.map((s) => [s.name, s.score])]).toEqual([2, [['Rocks', 3], ['Rollers', 7]]]);
    const won = gameSides({ participants: [p(1, 1, { score: 1, is_winner: 1 }), p(2, 2, { score: 0, is_winner: 0 })] }, testGame('clash'));
    expect([won.winner, won.sides[0].score]).toEqual([1, null]);
  });
  test('names read naturally', () => {
    expect([pluralName('29 hand'), pluralName('Blank ends')]).toEqual(['29 hands', 'Blank ends']);
    expect([['Al'], ['Al', 'Bo'], ['Al', 'Bo', 'Cy']].map(joinNames)).toEqual(['Al', 'Al & Bo', 'Al, Bo & Cy']);
  });
  test('stat chips and places read naturally', () => {
    expect(statChips(cribbage(), [people[0]])).toEqual(['🌟 29 hand']);
    expect(statChips(cribbage(), [people[1]])).toEqual([]);
    expect([1, 2, 3, 4, 11, 21].map(placeLabel)).toEqual(['🥇 1st', '🥈 2nd', '🥉 3rd', '4th', '11th', '21st']);
  });
});
