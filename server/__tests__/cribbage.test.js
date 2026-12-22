// Cribbage end to end through the API: the first game that lives in the database.
let rawTestDb;
let kyselyTestDb;

jest.mock('../db', () => {
  const Database = require('better-sqlite3');
  const { Kysely, SqliteDialect, sql } = require('kysely');
  const { SCHEMA_SQL } = require('./fixtures');
  rawTestDb = new Database(':memory:');
  rawTestDb.pragma('foreign_keys = ON');
  rawTestDb.exec(SCHEMA_SQL);
  kyselyTestDb = new Kysely({ dialect: new SqliteDialect({ database: rawTestDb }) });
  return { getDb: () => kyselyTestDb, runMigrations: jest.fn(), sql };
});
jest.mock('../seed', () => ({ seedIfEmpty: jest.fn() }));

const request = require('supertest');
const app = require('../index');
const { installStoredGame } = require('./fixtures');
const { clearCache } = require('../routes/standings');
const { resolveMeta } = require('../middleware/og-meta');
const { recomputeAllSportRatings } = require('../lib/sportRatings');
const { getSport } = require('../lib/sports');
const { mergePlayers } = require('../lib/mergePlayers');
const { leaguePreview } = require('../lib/leaguePreview');

const L = 50;
const API = '/api/l/crib';
const agents = {};
const league = (fields) => {
  for (const [k, v] of Object.entries(fields)) rawTestDb.prepare(`UPDATE leagues SET ${k} = ? WHERE id = ${L}`).run(v);
};
const settings = (s) => league({ sport_settings_json: s && JSON.stringify(s) });
const get = async (path, as = 1) => (await agents[as].get(`${API}${path}`)).body;

const singles = (a, b, extra = {}) => ({ game_type: '1v1', team1: [{ user_id: a[0], score: a[1] }], team2: [{ user_id: b[0], score: b[1] }], ...extra });
const three = (...list) => ({ game_type: 'ffa', players: list.map(([user_id, score, stats]) => ({ user_id, score, stats })) });
const log = (body, as = 1) => agents[as].post(`${API}/games`).send(body);
const statsOf = (gameId) => Object.fromEntries(rawTestDb.prepare('SELECT user_id, stat_key, value FROM game_stats WHERE game_id = ?').all(gameId).map((r) => [`${r.user_id}:${r.stat_key}`, r.value]));
const partsOf = (gameId) => rawTestDb.prepare('SELECT user_id, team, score, is_winner, placement FROM game_participants WHERE game_id = ? ORDER BY user_id').all(gameId);
const rating = (id) => rawTestDb.prepare(`SELECT rating FROM user_sport_ratings WHERE user_id = ? AND sport = 'cribbage'`).get(id)?.rating;

beforeAll(async () => {
  await installStoredGame(rawTestDb, kyselyTestDb);
  rawTestDb.exec(`
    INSERT INTO users (id, display_name, elo_rating) VALUES (1,'Al',1000),(2,'Bo',1000),(3,'Cy',1000),(4,'Di',1000);
    INSERT INTO leagues (id, name, slug, sport, plan_override) VALUES (${L}, 'Crib Night', 'crib', 'cribbage', 'pro');
  `);
  for (const id of [1, 2, 3, 4]) {
    rawTestDb.prepare('INSERT INTO league_memberships (league_id, user_id, role) VALUES (?, ?, ?)').run(L, id, id === 1 ? 'owner' : 'player');
    agents[id] = request.agent(app);
    await agents[id].post('/auth/login').send({ user_id: id });
  }
});

beforeEach(() => {
  rawTestDb.exec(`DELETE FROM pending_game_submissions; DELETE FROM game_stats; DELETE FROM game_participants; DELETE FROM games;
    DELETE FROM achievements; DELETE FROM user_sport_ratings; DELETE FROM matches; UPDATE users SET elo_rating = 1000, is_admin = 0;`);
  league({ score_verify_mode: 'immediate', house_rules_json: null });
  settings(null);
  clearCache();
});

describe('registry', () => {
  test('anyone can list it, and start a league with it', async () => {
    const { body } = await request(app).get('/api/sports');
    expect(body.map((s) => s.displayName)).toEqual(['Cribbage']);
    const res = await agents[2].post('/api/leagues').send({ name: 'Second crib', sport: 'cribbage' });
    expect(res.status).toBe(201);
    rawTestDb.prepare('DELETE FROM join_codes WHERE league_id = ?').run(res.body.league.id);
    rawTestDb.prepare('DELETE FROM league_memberships WHERE league_id = ?').run(res.body.league.id);
    rawTestDb.prepare('DELETE FROM leagues WHERE id = ?').run(res.body.league.id);
    expect((await agents[2].post('/api/leagues').send({ name: 'X', sport: 'quidditch' })).status).toBe(400);
  });

  test('a sport nobody knows is never treated as Cornhole', async () => {
    expect(getSport('quidditch').displayName).toBe('Game');
    expect(getSport(undefined).key).toBe('cornhole');
    league({ sport: 'quidditch' });
    const res = await log(singles([1, 21], [2, 10]));
    league({ sport: 'cribbage' });
    expect(res.status).toBe(403);
  });
});

describe('logging', () => {
  test('singles: a score over 99 saves, with the skunk', async () => {
    const res = await log(singles([1, 121], [2, 88]));
    expect(res.status).toBe(201);
    expect(partsOf(res.body.id).map((p) => [p.score, p.is_winner])).toEqual([[121, 1], [88, 0]]);
    expect(statsOf(res.body.id)).toEqual({ '1:skunk': 1, '2:skunk:against': 1 });
    const saved = rawTestDb.prepare('SELECT sport_version, sport_settings_json FROM games WHERE id = ?').get(res.body.id);
    expect(saved.sport_version).toBe(1);
    expect(JSON.parse(saved.sport_settings_json)).toEqual({ target: 121 });
  });

  test('three-player: all three scores and places, whoever is entered first', async () => {
    const res = await log(three([1, 88], [2, 121, { hand29: 1 }], [3, 60]));
    expect(res.status).toBe(201);
    expect(partsOf(res.body.id).map((p) => [p.user_id, p.team, p.placement])).toEqual([[1, 2, 2], [2, 1, 1], [3, 2, 3]]);
    expect(statsOf(res.body.id)['2:skunk']).toBe(2);
    const [game] = (await get('/games')).games;
    expect(game.participants.map((p) => p.display_name)).toEqual(['Bo', 'Al', 'Cy']);
    expect(game.participants[0].stats.hand29).toBe(1);
  });

  test.each([
    ['nobody on 121', singles([1, 119], [2, 88]), /must finish on 121/],
    ['a blank score', singles([1, 121], [2, '']), /Enter a score/],
    ['two winners', three([1, 121], [2, 121], [3, 4]), /Only one player/],
    ['two of three players', three([1, 121], [2, 12]), /exactly 3 players/],
    ['Partners while it is off', { game_type: '2v2', team1: [{ user_id: 1, score: 121 }, { user_id: 2, score: 121 }], team2: [{ user_id: 3, score: 90 }, { user_id: 4, score: 90 }] }, /Invalid game_type/],
  ])('refuses %s', async (_n, body, message) => {
    const res = await log(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(message);
    expect(rawTestDb.prepare('SELECT COUNT(*) AS n FROM games').get().n).toBe(0);
  });

  test('Partners works once a league turns it on', async () => {
    settings({ formats: ['1v1', '2v2', 'ffa'] });
    const res = await log({ game_type: '2v2', team1: [{ user_id: 1, score: 121 }, { user_id: 2, score: 121 }], team2: [{ user_id: 3, score: 60 }, { user_id: 4, score: 60 }] });
    expect(res.status).toBe(201);
    const pairs = await get('/standings/2v2');
    expect(pairs[0]).toMatchObject({ user_ids: [1, 2], wins: 1, stats: { skunk: 1, double_skunk: 1 } });
    expect(pairs[1].stats['skunk:against']).toBe(1);
  });
});

describe('approval: the other player approves', () => {
  beforeEach(() => league({ score_verify_mode: 'opponent_approve' }));

  test('three-player: any other player can approve, including one who also lost', async () => {
    const { body: game } = await log(three([1, 88], [2, 121], [3, 60]));
    expect(rating(2)).toBeUndefined();
    expect((await get('/games/pending', 3)).find((g) => g.id === game.id)?.can_approve).toBe(true);
    expect((await get('/games/pending', 1)).find((g) => g.id === game.id)?.can_approve).toBe(false);
    expect((await agents[1].post(`${API}/games/${game.id}/approve`)).status).toBe(403);
    expect((await agents[4].post(`${API}/games/${game.id}/approve`)).status).toBe(403);
    expect((await agents[3].post(`${API}/games/${game.id}/approve`)).status).toBe(200);
    expect(rating(2)).toBeGreaterThan(1000);
  });

  test('singles: the opponent can dispute', async () => {
    const { body: game } = await log(singles([1, 121], [2, 88]));
    expect((await agents[2].post(`${API}/games/${game.id}/dispute`)).status).toBe(200);
    expect(rawTestDb.prepare('SELECT status FROM games WHERE id = ?').get(game.id).status).toBe('disputed');
    // A rebuild must not count it either.
    await recomputeAllSportRatings(kyselyTestDb);
    expect(rating(1)).toBeUndefined();
  });
});

describe('approval: both sides submit', () => {
  beforeEach(() => league({ score_verify_mode: 'both_submit' }));
  const games = () => rawTestDb.prepare('SELECT id, status FROM games').all();

  test('two matching entries in any order make one game, keeping either 29 tick', async () => {
    expect((await log(three([1, 88], [2, 121], [3, 60]), 1)).status).toBe(202);
    expect(games()).toHaveLength(0);
    const waiting = (await get('/games/submissions', 2))[0];
    expect(waiting.results.map((r) => [r.display_name, r.score])).toEqual([['Bo', 121], ['Al', 88], ['Cy', 60]]);
    const res = await log(three([3, 60], [1, 88, { hand29: 1 }], [2, 121]), 2);
    expect(res.status).toBe(201);
    expect(games().map((g) => g.status)).toEqual(['official']);
    expect(statsOf(games()[0].id)).toMatchObject({ '1:hand29': 1, '2:skunk': 2 });
    expect(rawTestDb.prepare('SELECT COUNT(*) AS n FROM pending_game_submissions').get().n).toBe(0);
  });

  test('sides entered the other way round still match', async () => {
    await log(singles([1, 121], [2, 88]), 1);
    expect((await log(singles([2, 88, { hand29: 1 }], [1, 121]), 2)).status).toBe(201);
    expect(games()[0].status).toBe('official');
  });

  test('entering it twice yourself is not confirmation', async () => {
    await log(singles([1, 121], [2, 88]), 1);
    expect((await log(singles([1, 121], [2, 88]), 1)).status).toBe(202);
    expect(games()).toHaveLength(0);
  });

  test('different scores are disputed', async () => {
    await log(three([1, 88], [2, 121], [3, 60]), 1);
    await log(three([1, 89], [2, 121], [3, 60]), 3);
    expect(games().map((g) => g.status)).toEqual(['disputed']);
  });

  test('with two games waiting, an entry pairs with the one that agrees', async () => {
    await log(singles([1, 121], [2, 88]), 1);
    await log(singles([1, 121], [2, 101]), 1);
    await log(singles([1, 121], [2, 101]), 2);
    expect(games().map((g) => g.status)).toEqual(['official']);
    expect(partsOf(games()[0].id)[1].score).toBe(101);
  });
});

describe('editing', () => {
  const patch = (id, players, as = 1) => agents[as].patch(`${API}/games/${id}`).send({ players });
  beforeEach(async () => {
    rawTestDb.exec('UPDATE users SET is_admin = 1 WHERE id = 1');
    await agents[1].post('/auth/login').send({ user_id: 1 });
  });

  test('changing the winner moves places, skunks and ratings', async () => {
    const { body: game } = await log(three([1, 121], [2, 88], [3, 60]));
    const before = rating(1);
    const res = await patch(game.id, [{ user_id: 1, score: 95 }, { user_id: 2, score: 121, stats: { hand29: 1 } }, { user_id: 3, score: 60 }]);
    expect(res.status).toBe(200);
    expect(partsOf(game.id).map((p) => [p.user_id, p.team, p.is_winner, p.placement])).toEqual([[1, 2, 0, 2], [2, 1, 1, 1], [3, 2, 0, 3]]);
    expect(statsOf(game.id)).toEqual({ '2:hand29': 1, '2:skunk': 1, '2:double_skunk': 1, '3:skunk:against': 1, '3:double_skunk:against': 1 });
    expect(rating(1)).toBeLessThan(before);
  });

  test('a refused edit changes nothing', async () => {
    const { body: game } = await log(singles([1, 121], [2, 88]));
    expect((await patch(game.id, [{ user_id: 1, score: 100 }, { user_id: 2, score: 88 }])).status).toBe(400);
    expect((await patch(game.id, [{ user_id: 1, score: 121 }])).status).toBe(400);
    expect((await patch(game.id, [{ user_id: 1, score: 121 }, { user_id: 3, score: 88 }])).status).toBe(400);
    expect(partsOf(game.id)[1].score).toBe(88);
  });

  test('an old game is judged by the settings it was played under', async () => {
    const { body: game } = await log(singles([1, 121], [2, 95]));
    settings({ target: 61, formats: ['ffa'] });
    expect((await patch(game.id, [{ user_id: 1, score: 121 }, { user_id: 2, score: 59 }])).status).toBe(200);
    expect(statsOf(game.id)).toMatchObject({ '1:double_skunk': 1 });
  });
});

describe('league settings', () => {
  const patch = (body, as = 1) => agents[as].patch('/api/leagues/crib').send(body);

  test('an owner changes length and formats; the client gets the new config back', async () => {
    const res = await patch({ sport_settings_json: { target: 61, formats: ['1v1'] } });
    expect(res.status).toBe(200);
    expect(res.body.sport_config).toMatchObject({ gameTypes: ['1v1'], settings: { target: 61 } });
    expect((await agents[2].get('/api/leagues/crib')).body.sport_config.scoring.target).toBe(61);
    expect((await log(singles([1, 121], [2, 88]))).body.error).toMatch(/61/);
    expect((await log(singles([1, 61], [2, 30]))).status).toBe(201);
  });

  test('refuses bad settings, bad house rules and non-admins', async () => {
    expect((await patch({ sport_settings_json: { formats: [] } })).status).toBe(400);
    expect((await patch({ sport_settings_json: { target: 100 } })).status).toBe(400);
    expect((await patch({ house_rules_json: { stick_the_dealer: true } })).status).toBe(400);
    expect((await patch({ sport_settings_json: { target: 61 } }, 2)).status).toBe(403);
    expect((await patch({ house_rules_json: { muggins: true } })).status).toBe(200);
  });
});

describe('standings, profile, badges, stats', () => {
  beforeEach(async () => {
    await log(singles([1, 121], [2, 88], { played_at: '2026-12-01T20:00:00Z' }));
    await log(singles([2, 121], [1, 115], { played_at: '2026-12-02T20:00:00Z' }));
    await log(three([1, 121, { hand29: 1 }], [2, 112], [3, 58], ), 1);
    clearCache();
  });

  test('singles, three-player and all games', async () => {
    const one = await get('/standings/1v1');
    expect(one.map((r) => [r.display_name, r.wins, r.losses])).toEqual([['Al', 1, 1], ['Bo', 1, 1]]);
    expect(one[0].stats).toEqual({ skunk: 1 });
    const ffa = await get('/standings/ffa');
    expect(ffa.map((r) => [r.display_name, r.wins, r.seconds, r.thirds, r.avg_place])).toEqual([['Al', 1, 0, 0, 1], ['Bo', 0, 1, 0, 2], ['Cy', 0, 0, 1, 3]]);
    const all = await get('/standings/players');
    expect(all[0]).toMatchObject({ display_name: 'Al', gp: 3, wins: 2, pts: 4, stats: { skunk: 2, double_skunk: 1, hand29: 1 } });
    expect(all.find((r) => r.display_name === 'Cy').stats).toEqual({ 'skunk:against': 1, 'double_skunk:against': 1 });
  });

  test('profile shows skunks, 29 hands and places', async () => {
    const p = await get('/users/1');
    expect(p.game_stats).toEqual({ skunk: 2, double_skunk: 1, hand29: 1 });
    expect(p.places).toEqual([{ place: 1, games: 1 }]);
    expect((await get('/users/1?type=ffa')).career.gp).toBe(1);
  });

  test('its own badges are earned, and impossible ones are not listed', async () => {
    const list = await get('/achievements/1');
    const earned = list.filter((a) => a.earned).map((a) => a.key);
    expect(earned).toEqual(expect.arrayContaining(['game:skunk', 'game:double_skunk', 'game:hand29']));
    expect(earned).not.toContain('game:skunk_collector');
    for (const key of ['shutout', 'skunk', 'rain_warrior', 'comeback_kid', 'lone_wolf']) expect(list.map((a) => a.key)).not.toContain(key);
    settings({ target: 61 });
    expect((await get('/achievements/1')).map((a) => a.key)).toContain('game:double_skunk');
  });

  test('close games use Cribbage\'s own margin and leave out third place', async () => {
    const clutch = await get('/stats/clutch');
    expect(clutch.map((r) => [r.display_name, r.gp, r.wins])).toEqual(expect.arrayContaining([['Al', 2, 1], ['Bo', 2, 1]]));
    expect(clutch).toHaveLength(2);
  });

  test('CSV exports name the format, every score and the skunks', async () => {
    const csv = async (n) => (await agents[1].get(`${API}/export/${n}`)).text;
    expect(await csv('games')).toContain('Three-player,Al,121,112 / 58,Bo / Cy,,Al,Double skunk: Cy; 29 hand: Al');
    expect((await csv('standings')).split('\r\n')[0]).toBe('Rank,Name,W,L,GP,Win%,Avg +/-,Skunks given,Skunks taken,Double skunks given,Double skunks taken,29 hands');
    expect(await csv('stats')).toContain('29 hands');
    expect(await csv('players')).toContain('Al');
  });

  test('link previews list every score', async () => {
    const id = rawTestDb.prepare(`SELECT id FROM games WHERE game_type = 'ffa'`).get().id;
    const meta = await resolveMeta(`/l/crib/games/${id}`, kyselyTestDb);
    expect(meta.title).toBe('Al beat Bo & Cy 121-112-58 — Crib Night');
    expect(meta.description).toContain('Cribbage · Three-player');
    const preview = await leaguePreview(kyselyTestDb, L);
    expect(preview.top3[0]).toMatchObject({ display_name: 'Al', wins: 2 });
    expect(preview.recent_games.find((g) => g.game_type === 'ffa').places.map((p) => p.score)).toEqual([121, 112, 58]);
  });

  test('Cornhole ratings never move', () => {
    expect(rawTestDb.prepare('SELECT DISTINCT elo_rating FROM users').all()).toEqual([{ elo_rating: 1000 }]);
  });

  test('logging and a full rebuild give the same ratings', async () => {
    const live = [1, 2, 3].map(rating);
    await recomputeAllSportRatings(kyselyTestDb);
    expect([1, 2, 3].map(rating)).toEqual(live);
  });
});

test('series count singles games', async () => {
  const { body: match } = await agents[1].post(`${API}/matches`).send({ game_type: '1v1', side1: [1], side2: [2], target_wins: 2 });
  await log(singles([1, 121], [2, 88], { match_id: match.id }));
  await log(singles([1, 121], [2, 90], { match_id: match.id }));
  const done = await get(`/matches/${match.id}`);
  expect(done.progress).toMatchObject({ side1_wins: 2, status: 'completed' });
  expect(done.games[0].participants[0].stats).toEqual({ skunk: 1 });
  settings({ formats: ['ffa'] });
  expect((await agents[1].post(`${API}/matches`).send({ game_type: '1v1', side1: [1], side2: [2], target_wins: 2 })).status).toBe(400);
});

test('tournament results follow Cribbage scoring and save the skunk', async () => {
  const { body: t } = await agents[1].post(`${API}/tournaments`).send({ name: 'Cup', format: 'single_elim', game_type: '1v1', season: 2026, teams: [[1], [2]] });
  const m = (await get(`/tournaments/${t.id}`)).matches[0];
  const send = (a, b) => agents[1].patch(`${API}/tournaments/matches/${m.id}`).send({ winner_team: 1, score_team1: a, score_team2: b });
  expect((await send(21, 15)).status).toBe(400);
  expect((await send(121, 70)).status).toBe(200);
  const id = rawTestDb.prepare('SELECT id FROM games').get().id;
  expect(Object.values(statsOf(id))).toEqual([1, 1]);
  expect(rating(1)).toBeGreaterThan(1000);
});

test('merging a placeholder keeps its skunks', async () => {
  rawTestDb.exec(`INSERT INTO users (id, display_name) VALUES (9, 'Placeholder')`);
  const { body: game } = await log(singles([1, 121], [9, 88]));
  await mergePlayers(kyselyTestDb, { fromId: 9, intoId: 4 });
  expect(statsOf(game.id)).toMatchObject({ '4:skunk:against': 1 });
});
