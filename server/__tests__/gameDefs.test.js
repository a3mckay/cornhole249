// The stored-game engine (GAME_CREATOR_PLAN.md §2.1): definitions, league
// settings, scoring and ratings. Pure, so no database here.
const {
  validateDefinition, resolveDefinition, cleanSettings, scoreGame, placesFor, specialsFor, marginMultiplier, specialsInGame,
  judge,
} = require('../lib/gameDefs');
const { ffaShares, recalculateAllElos } = require('../lib/elo');
const cribbage = require('../lib/games/cribbage');
const { cases } = require('./shared/scoringCases.json');
const testGames = require('./shared/testGames.json');

const ALL = { formats: ['1v1', '2v2', 'ffa'] };
const edit = (change) => { const d = JSON.parse(JSON.stringify(cribbage)); change(d); return d; };
const cfgOf = (key, settings) => resolveDefinition(key ? testGames[key] : cribbage, key ? settings : { ...ALL, ...settings });
// One entry per side: { score }, { place } or { rounds }.
const players = (type, sides) => {
  const size = { '1v1': 1, '2v2': 2, team: 3, ffa: 1 }[type];
  return sides.flatMap((side, i) => Array.from({ length: size }, (_, n) => ({ user_id: (i + 1) * 10 + n, team: i + 1, ...side })));
};
const sidesOf = (c) => (c.rounds ? c.rounds.map((r) => ({ rounds: r.map((n) => n ?? undefined) }))
  : c.given ? c.given.map((place) => ({ place: place ?? undefined }))
    : c.scores.map((score) => ({ score: score ?? undefined })));

describe('scoring', () => {
  test.each(cases.map((c) => [c.name, c]))('%s', (_name, c) => {
    const cfg = cfgOf(c.game, c.settings);
    const result = scoreGame(cfg, { game_type: c.type, players: players(c.type, sidesOf(c)) });
    if (c.error) { expect(result.error).toBe(c.error); return; }
    expect(result.error).toBeUndefined();
    const verdict = judge(cfg, c.type, sidesOf(c));
    expect(verdict.places).toEqual(c.places);
    expect(verdict.draw).toBe(!!c.draw);
    const totals = c.totals || c.scores || verdict.scores;
    expect(verdict.scores).toEqual(totals);
    expect(totals.map((s, i) => (c.places[i] === 1 ? [] : specialsFor(cfg, s).map((x) => x.key)))).toEqual(c.specials);
    // Nobody both wins and draws, and somebody always did one or the other.
    const top = result.rows.filter((r) => r.is_winner || r.is_draw);
    expect(top.length).toBeGreaterThan(0);
    expect(top.every((r) => r.is_draw === (c.draw ? 1 : 0) && r.is_winner === (c.draw ? 0 : 1))).toBe(true);
  });

  test('three players: winner on side 1, the rest on side 2 with places, best first', () => {
    const cfg = resolveDefinition(cribbage);
    const { rows, stats } = scoreGame(cfg, { game_type: 'ffa', players: [
      { user_id: 1, score: 58 }, { user_id: 2, score: 121 }, { user_id: 3, score: 88, stats: { hand29: true } },
    ] });
    expect(rows.map((r) => [r.user_id, r.team, r.placement, r.is_winner])).toEqual([[2, 1, 1, 1], [3, 2, 2, 0], [1, 2, 3, 0]]);
    const val = (user, key) => stats.find((s) => s.user_id === user && s.stat_key === key)?.value;
    expect(val(2, 'skunk')).toBe(2); // the winner is credited for each
    expect(val(2, 'double_skunk')).toBe(1);
    expect(val(1, 'double_skunk:against')).toBe(1);
    expect(val(3, 'skunk:against')).toBe(1);
    expect(val(3, 'double_skunk:against')).toBeUndefined();
    expect(val(3, 'hand29')).toBe(1);
  });

  test('the card shows only the worst skunk each player took', () => {
    const cfg = resolveDefinition(cribbage);
    const shown = specialsInGame(cfg, [
      { user_id: 1, stats: { skunk: 2, double_skunk: 1 } },
      { user_id: 2, stats: { 'skunk:against': 1, 'double_skunk:against': 1 } },
      { user_id: 3, stats: { 'skunk:against': 1 } },
    ]);
    expect(shown.map((s) => [s.special.key, s.players.map((p) => p.user_id)])).toEqual([['double_skunk', [2]], ['skunk', [3]]]);
  });

  test('rejects wrong player counts, repeats, unknown stats and formats that are off', () => {
    const cfg = resolveDefinition(cribbage);
    const run = (game_type, list) => scoreGame(cfg, { game_type, players: list }).error;
    expect(run('ffa', players('ffa', [121, 90]))).toBe('Three-player needs exactly 3 players');
    expect(run('ffa', [{ user_id: 1, score: 121 }, { user_id: 1, score: 90 }, { user_id: 2, score: 80 }])).toMatch(/twice/);
    expect(run('1v1', [{ user_id: 1, team: 1, score: 121, stats: { nobs: 1 } }, { user_id: 2, team: 2, score: 90 }])).toBe('Unknown stat: nobs');
    expect(run('1v1', [{ user_id: 1, team: 1, score: 121, stats: { hand29: 2 } }, { user_id: 2, team: 2, score: 90 }])).toMatch(/yes or no/);
    expect(run('2v2', players('2v2', [121, 90]))).toBe('Invalid game_type');
  });
});

describe('league settings', () => {
  test('defaults: Singles and Three-player to 121', () => {
    const cfg = resolveDefinition(cribbage);
    expect(cfg.gameTypes).toEqual(['1v1', 'ffa']);
    expect(cfg.formats).toEqual(['1v1']); // team formats only: series and odds read this
    expect(cfg.settings).toEqual({ formats: ['1v1', 'ffa'], target: 121 });
  });

  test('a game to 61 moves the skunk line, drops the double skunk, and the rules say so', () => {
    const cfg = resolveDefinition(cribbage, { target: 61 });
    expect(cfg.specials.map((s) => [s.key, s.loserUnder])).toEqual([['skunk', 31]]);
    expect(cfg.badges.map((b) => b.key)).not.toContain('double_skunk');
    const text = JSON.stringify(cfg.rules);
    expect(text).toContain('First player to 61 points');
    expect(text).toContain('fewer than 31 points');
    expect(text).not.toContain('121');
    expect(text).not.toContain('Double skunk');
    expect(text).not.toMatch(/\{(target|line)/);
  });

  test('rules only cover the formats that are on', () => {
    const headings = (s) => JSON.stringify(resolveDefinition(cribbage, s).rules);
    expect(headings({ formats: ['1v1'] })).not.toContain('Three-player:');
    expect(headings(ALL)).toContain('Partners: five cards each');
  });

  test('refuses bad settings', () => {
    expect(cleanSettings(cribbage, { formats: [] }).error).toMatch(/at least one/);
    expect(cleanSettings(cribbage, { formats: ['cutthroat'] }).error).toBeTruthy();
    expect(cleanSettings(cribbage, { target: 99 }).error).toMatch(/Game length/);
    expect(cleanSettings(cribbage, { colour: 'red' }).error).toMatch(/Unknown/);
    expect(cleanSettings(cribbage, { formats: ['ffa', '1v1'], target: 61 })).toEqual({ settings: { formats: ['1v1', 'ffa'], target: 61 } });
  });
});

describe('definitions', () => {
  test('Cribbage is valid', () => expect(validateDefinition(cribbage)).toEqual([]));

  test.each([
    ['a bad key', (d) => { d.key = 'Crib bage'; }, /key/],
    ['markup in the emoji', (d) => { d.emoji = '<b>'; }, /emoji/],
    ['an unknown theme', (d) => { d.theme = 'hotpink'; }, /theme/],
    ['no formats', (d) => { d.formats = {}; }, /format/],
    ['a two-person free-for-all', (d) => { d.formats.ffa.min = 2; }, /between 3/],
    ['a backwards score range', (d) => { d.scoring.winMax = 10; }, /backwards/],
    ['a stat sharing a skunk key', (d) => { d.stats[0].key = 'skunk'; }, /used twice/],
    ['a badge for something untracked', (d) => { d.badges[0].on = 'nobs'; }, /doesn't track/],
    ['a default that is not a choice', (d) => { d.options[0].default = 5; }, /default/],
  ])('refuses %s', (_name, change, message) => {
    expect(validateDefinition(edit(change)).join('\n')).toMatch(message);
  });
});

describe('ratings', () => {
  const game = (id, game_type) => ({ id, game_type, played_at: '2026-01-01' });
  const row = (user_id, team, placement, is_winner) => ({ game_id: 1, user_id, team, placement, is_winner, score: 0 });

  test('three-player ratings match Pool cutthroat exactly', () => {
    const parts = [row(1, 1, 1, 1), row(2, 2, 2, 0), row(3, 2, 3, 0)];
    expect(recalculateAllElos([game(1, 'ffa')], parts, 'cornhole')).toEqual(recalculateAllElos([game(1, 'cutthroat')], parts, 'pool'));
  });

  test('level for second share the difference', () => {
    const r = recalculateAllElos([game(1, 'ffa')], [row(1, 1, 1, 1), row(2, 2, 2, 0), row(3, 2, 2, 0)], 'cornhole');
    expect(r[2]).toBe(r[3]);
    expect(r[1]).toBeGreaterThan(1000);
  });

  test('any size: shares add to 1, each place beats the next, last gets nothing', () => {
    for (let n = 3; n <= 12; n++) {
      const s = ffaShares(n);
      expect(s).toHaveLength(n);
      expect(s.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
      for (let i = 1; i < n; i++) expect(s[i - 1]).toBeGreaterThan(s[i]);
      expect(s[n - 1]).toBeCloseTo(0);
    }
  });

  test('a two-sided win is worth 1.0 to 1.5 times, scaled to the game', () => {
    const { scoring } = resolveDefinition(cribbage);
    expect(marginMultiplier(scoring, 121, 120)).toBeCloseTo(1.008, 2);
    expect(marginMultiplier(scoring, 121, 60)).toBe(1.5);
    expect(marginMultiplier(scoring, 121, 0)).toBe(1.5);
    expect(marginMultiplier(resolveDefinition(cribbage, { target: 61 }).scoring, 61, 30)).toBe(1.5);
  });
});
