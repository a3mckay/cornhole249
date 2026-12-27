// Draws, lowest-score-wins, games without scores, rounds, bigger teams and named
// teams, end to end through the API. The games are the made-up ones in
// shared/testGames.json.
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
const testGames = require('./shared/testGames.json');
const { clearCache } = require('../routes/standings');
const { resolveMeta } = require('../middleware/og-meta');
const { leaguePreview } = require('../lib/leaguePreview');
const { mergePlayers } = require('../lib/mergePlayers');

const LEAGUES = { stones: 61, putts: 62, legs: 63, clash: 64, derby: 65 };
const agents = {};
const all = (q, ...args) => rawTestDb.prepare(q).all(...args);
const one = (q, ...args) => rawTestDb.prepare(q).get(...args);
const get = async (game, path, as = 1) => (await agents[as].get(`/api/l/${game}${path}`)).body;
const post = (game, path, body, as = 1) => agents[as].post(`/api/l/${game}${path}`).send(body);
const patch = (game, path, body, as = 1) => agents[as].patch(`/api/l/${game}${path}`).send(body);
const verify = (game, mode) => rawTestDb.prepare('UPDATE leagues SET score_verify_mode = ? WHERE id = ?').run(mode, LEAGUES[game]);

let clock = 0;
const when = () => new Date(Date.UTC(2026, 5, 1, 12, clock++)).toISOString();
const ids = (list) => list.map((user_id) => ({ user_id }));
/** 1v1: duel('putts', [1, { score: 70 }], [2, { score: 72 }]) */
const duel = (game, [a, ra], [b, rb], as = 1) => post(game, '/games', { game_type: '1v1', played_at: when(), team1: ids([a]), team2: ids([b]), sides: [ra, rb] }, as);
const team = (game, [t1, p1, r1], [t2, p2, r2], as = 1) => post(game, '/games', {
  game_type: 'team', played_at: when(), team1: ids(p1), team2: ids(p2), sides: [{ team_id: t1, ...r1 }, { team_id: t2, ...r2 }],
}, as);
const ffa = (game, list, as = 1) => post(game, '/games', { game_type: 'ffa', played_at: when(), players: list.map(([user_id, r]) => ({ user_id, ...r })) }, as);
const line = (r) => [r.wins, r.losses, r.draws];

beforeAll(async () => {
  for (const [key, def] of Object.entries(testGames)) if (key !== 'about') await installStoredGame(rawTestDb, kyselyTestDb, def);
  const names = ['Al', 'Bo', 'Cy', 'Di', 'Ed', 'Fi', 'Gus'];
  names.forEach((n, i) => rawTestDb.prepare('INSERT INTO users (id, display_name, elo_rating) VALUES (?, ?, 1000)').run(i + 1, n));
  for (const [key, id] of Object.entries(LEAGUES)) {
    rawTestDb.prepare("INSERT INTO leagues (id, name, slug, sport, plan_override) VALUES (?, ?, ?, ?, 'pro')").run(id, `${key} night`, key, key);
    names.slice(0, 6).forEach((_, i) => rawTestDb.prepare('INSERT INTO league_memberships (league_id, user_id, role) VALUES (?, ?, ?)').run(id, i + 1, i ? 'player' : 'owner'));
  }
  for (let id = 1; id <= 7; id++) {
    agents[id] = request.agent(app);
    await agents[id].post('/auth/login').send({ user_id: id });
  }
});

beforeEach(() => {
  rawTestDb.exec(`DELETE FROM pending_game_submissions; DELETE FROM game_stats; DELETE FROM game_rounds; DELETE FROM game_participants;
    DELETE FROM games; DELETE FROM achievements; DELETE FROM user_sport_ratings; DELETE FROM matches; DELETE FROM tournament_matches; DELETE FROM tournaments;
    DELETE FROM league_team_members; DELETE FROM league_teams; UPDATE leagues SET score_verify_mode = 'immediate';`);
  clearCache();
});

const makeTeam = async (name, member_ids = []) => (await post('stones', '/teams', { name, member_ids })).body.id;

describe('draws', () => {
  beforeEach(async () => {
    expect((await duel('stones', [1, { score: 5 }], [2, { score: 5 }])).status).toBe(201);
    await duel('stones', [1, { score: 7 }], [2, { score: 2 }]);
    await duel('stones', [1, { score: 4 }], [2, { score: 4 }]);
  });

  test('count as neither a win nor a loss, on every page', async () => {
    const rows = await get('stones', '/standings/1v1');
    expect(rows.map((r) => [r.display_name, ...line(r), r.pts, r.win_pct, r.streak, r.last5.join('')])).toEqual([
      ['Al', 1, 0, 2, 4, 66.7, 'D1', 'DWD'], ['Bo', 0, 1, 2, 2, 33.3, 'D1', 'DLD'],
    ]);
    expect((await get('stones', '/standings/players')).map(line)).toEqual([[1, 0, 2], [0, 1, 2]]);
    const { career, seasons } = await get('stones', '/users/1');
    expect([...line(career), career.win_pct, career.best_streak, career.worst_streak]).toEqual([1, 0, 2, 0.67, 1, 0]);
    expect(line(seasons[0])).toEqual([1, 0, 2]);
    const history = await get('stones', '/standings/history/1');
    expect(history.map((h) => h.cumulative_win_pct)).toEqual([50, 75, 66.7]);
  });

  test('stats, rivals, head-to-head and House', async () => {
    const { top } = await get('stones', '/stats/performers');
    expect(line(top[0])).toEqual([1, 0, 2]);
    expect(await get('stones', '/stats/head-to-head?player1=1&player2=2')).toMatchObject({ p1_wins: 1, p2_wins: 0, draws: 2, total_games: 3 });
    expect((await get('stones', '/stats/rivals'))[0]).toMatchObject({ games_played: 3, p1_wins: 1, p2_wins: 0 });
    expect((await get('stones', '/stats/streaks')).find((s) => s.user_id === 1)).toMatchObject({ current_streak: 0, max_win_streak: 1, max_loss_streak: 0 });
    expect(await get('stones', '/stats/clutch')).toEqual([]);
    const h2h = (await agents[1].get('/api/house/1/h2h/1/2')).body;
    expect(h2h).toMatchObject({ games: 3, p1_wins: 1, p2_wins: 0, draws: 2 });
    const nemesis = (await agents[1].get('/api/house/1/nemesis/2')).body;
    expect(JSON.stringify(nemesis)).toMatch(/"draws":2/);
  });

  test('ratings: half a win each, so equals stay level', async () => {
    rawTestDb.exec('DELETE FROM game_participants; DELETE FROM games; DELETE FROM user_sport_ratings');
    await duel('stones', [1, { score: 5 }], [2, { score: 5 }]);
    expect(all("SELECT rating FROM user_sport_ratings WHERE sport = 'stones'").map((r) => r.rating)).toEqual([1000, 1000]);
  });

  test('link previews and the league preview', async () => {
    const id = one('SELECT MAX(id) AS id FROM games').id;
    expect((await resolveMeta(`/l/stones/games/${id}`, kyselyTestDb)).title).toBe('Al drew with Bo 4-4 — stones night');
    expect((await resolveMeta('/l/stones/players/1', kyselyTestDb)).description).toMatch(/^1–0–2 in/);
    const preview = await leaguePreview(kyselyTestDb, LEAGUES.stones);
    expect(preview.recent_games.map((g) => g.winner_team)).toEqual([0, 1, 0]);
    expect(line(preview.top3[0])).toEqual([1, 0, 2]);
  });

  test('an edit can turn a draw into a win and back', async () => {
    const id = one('SELECT MAX(id) AS id FROM games').id;
    rawTestDb.exec('UPDATE users SET is_admin = 1 WHERE id = 1');
    await agents[1].post('/auth/login').send({ user_id: 1 });
    const send = (a, b) => patch('stones', `/games/${id}`, { players: ids([1, 2]), sides: [{ score: a }, { score: b }] });
    expect((await send(4, 6)).status).toBe(200);
    expect(one('SELECT team1_score, team2_score, winner_team FROM games WHERE id = ?', id)).toEqual({ team1_score: 4, team2_score: 6, winner_team: 2 });
    expect(all('SELECT is_winner, is_draw FROM game_participants WHERE game_id = ? ORDER BY user_id', id)).toEqual([{ is_winner: 0, is_draw: 0 }, { is_winner: 1, is_draw: 0 }]);
    await send(6, 6);
    expect(all('SELECT is_winner, is_draw FROM game_participants WHERE game_id = ?', id).every((r) => r.is_draw && !r.is_winner)).toBe(true);
    rawTestDb.exec('UPDATE users SET is_admin = 0');
    await agents[1].post('/auth/login').send({ user_id: 1 });
  });
});

describe('lowest score wins', () => {
  test('the lower score wins, and +/- still reads good as positive', async () => {
    await duel('putts', [1, { score: 70 }], [2, { score: 85 }]);
    const rows = await get('putts', '/standings/1v1');
    expect(rows.map((r) => [r.display_name, r.wins, r.plus_minus])).toEqual([['Al', 1, 15], ['Bo', 0, -15]]);
    expect(rows[0].stats).toMatchObject({ wipeout: 1 });
    expect((await get('putts', '/users/1')).career.plus_minus).toBe(15);
    expect((await get('putts', '/stats/point-differential')).map((r) => r.avg_diff)).toEqual([15, -15]);
    expect((await get('putts', '/stats/clutch'))).toEqual([]);
  });

  test('sharing first place: both drew, whoever came behind lost', async () => {
    await ffa('putts', [[1, { score: 75 }], [2, { score: 70 }], [3, { score: 70 }]]);
    const rows = await get('putts', '/standings/ffa');
    expect(rows.map((r) => [r.display_name, ...line(r)]).sort()).toEqual([['Al', 0, 1, 0], ['Bo', 0, 0, 1], ['Cy', 0, 0, 1]]);
    expect(await get('putts', '/stats/head-to-head?player1=1&player2=2')).toMatchObject({ p1_wins: 0, p2_wins: 1, draws: 0 });
    const id = one('SELECT id FROM games').id;
    expect((await resolveMeta(`/l/putts/games/${id}`, kyselyTestDb)).title).toBe('Bo & Cy shared first — putts night');
  });

  test('two entries that list the shared winners in a different order still agree', async () => {
    verify('putts', 'both_submit');
    await ffa('putts', [[1, { score: 75 }], [2, { score: 70 }], [3, { score: 70 }]], 1);
    expect((await ffa('putts', [[3, { score: 70 }], [2, { score: 70 }], [1, { score: 75 }]], 2)).status).toBe(201);
    expect(one('SELECT status FROM games').status).toBe('official');
  });
});

describe('games without scores', () => {
  test('win/loss: nobody can type a score into the record', async () => {
    expect((await duel('clash', [1, {}], [2, {}])).body.error).toBe('Pick who won');
    await duel('clash', [1, { place: 1 }], [2, { place: 2 }]);
    await duel('clash', [1, { place: 1 }], [2, { place: 1 }]);
    expect((await get('clash', '/standings/1v1')).map(line)).toEqual([[1, 0, 1], [0, 1, 1]]);
    expect(await get('clash', '/stats/point-differential')).toEqual([]);
    expect(await get('clash', '/stats/clutch')).toEqual([]);
    const id = one('SELECT MIN(id) AS id FROM games').id;
    expect((await resolveMeta(`/l/clash/games/${id}`, kyselyTestDb)).title).toBe('Al beat Bo — clash night');
    const csv = (await agents[1].get('/api/l/clash/export/games')).text;
    expect(csv).toMatch(/Singles,Al,,,Bo,,Al/);
    expect(csv).toMatch(/Singles,Al,,,Bo,,Draw/);
  });

  test('finishing order', async () => {
    await ffa('derby', [[1, { place: 3 }], [2, { place: 1 }], [3, { place: 2 }], [4, { place: 4 }]]);
    const rows = await get('derby', '/standings/ffa');
    expect(rows[0]).toMatchObject({ display_name: 'Bo', wins: 1 });
    const [game] = (await get('derby', '/games')).games;
    expect(game.participants.map((p) => [p.display_name, p.placement])).toEqual([['Bo', 1], ['Cy', 2], ['Al', 3], ['Di', 4]]);
  });

  test('a bracket match takes a winner without scores', async () => {
    const { body: t } = await post('clash', '/tournaments', { name: 'Cup', format: 'single_elim', game_type: '1v1', season: 2026, teams: [[1], [2]] });
    const m = (await get('clash', `/tournaments/${t.id}`)).matches[0];
    expect((await patch('clash', `/tournaments/matches/${m.id}`, { winner_team: 2 })).status).toBe(200);
    expect(one('SELECT winner_team FROM games')).toEqual({ winner_team: 2 });
  });
});

describe('rounds', () => {
  test('are added up, saved, shown and replaced by an edit', async () => {
    expect((await duel('stones', [1, { rounds: [2, 0, 1] }], [2, { rounds: [0, 1, 0] }])).status).toBe(201);
    const { id, team1_score, team2_score } = one('SELECT * FROM games');
    expect([team1_score, team2_score]).toEqual([3, 1]);
    const game = await get('stones', `/games/${id}`);
    expect(game.rounds.map((r) => [r.round_no, r.team, r.score])).toEqual([[1, 1, 2], [1, 2, 0], [2, 1, 0], [2, 2, 1], [3, 1, 1], [3, 2, 0]]);
  });

  test('total can be rounds won', async () => {
    await duel('legs', [1, { rounds: [15, 20, 18] }], [2, { rounds: [21, 22, 19] }]);
    expect(one('SELECT team1_score, team2_score FROM games')).toEqual({ team1_score: 3, team2_score: 0 });
  });
});

test('a bracket match cannot end level, and the score decides the winner', async () => {
  const { body: t } = await post('stones', '/tournaments', { name: 'Cup', format: 'single_elim', game_type: '1v1', season: 2026, teams: [[1], [2]] });
  const m = (await get('stones', `/tournaments/${t.id}`)).matches[0];
  const send = (body) => patch('stones', `/tournaments/matches/${m.id}`, body);
  expect((await send({ winner_team: 1, score_team1: 4, score_team2: 4 })).body.error).toMatch(/needs a winner/);
  expect((await send({ winner_team: 1, score_team1: 4, score_team2: 6 })).body.error).toMatch(/doesn't match/);
  expect((await send({ winner_team: 1, score_team1: 6, score_team2: 4 })).status).toBe(200);
});

test('a drawn game counts for neither side of a series', async () => {
  const { body: m } = await post('stones', '/matches', { game_type: '1v1', side1: [1], side2: [2], target_wins: 2 });
  const play = (a, b) => post('stones', '/games', { game_type: '1v1', match_id: m.id, played_at: when(), team1: ids([1]), team2: ids([2]), sides: [{ score: a }, { score: b }] });
  await play(5, 5); await play(6, 1);
  const { progress, games } = await get('stones', `/matches/${m.id}`);
  expect([progress.side1_wins, progress.side2_wins, progress.status, games.length]).toEqual([1, 0, 'open', 2]);
});

describe('bigger teams', () => {
  test('sides can be uneven when the game allows it, and everyone gets the result', async () => {
    const [a, b] = [await makeTeam('Sliders'), await makeTeam('Hogs')];
    expect((await team('stones', [a, [1, 2, 3], { score: 6 }], [b, [4, 5], { score: 2 }])).status).toBe(201);
    expect((await get('stones', '/standings/players')).map((r) => [r.display_name, r.wins])).toEqual(expect.arrayContaining([['Al', 1], ['Cy', 1], ['Ed', 0]]));
    expect((await team('stones', [a, [1], { score: 6 }], [b, [4, 5], { score: 2 }])).body.error).toMatch(/2 to 4 players/);
    expect((await team('clash', [null, [1, 2, 3], { place: 1 }], [null, [4, 5], { place: 2 }])).body.error).toMatch(/exactly 3/);
  });

  test('without named teams, players are needed', async () => {
    expect((await team('clash', [null, [], { place: 1 }], [null, [], { place: 2 }])).body.error).toBe('Players required');
    expect((await team('clash', [null, [1, 2, 3], { place: 1 }], [null, [4, 5, 6], { place: 2 }])).status).toBe(201);
    expect(await get('clash', '/standings/teams')).toEqual([]);
  });
});

describe('named teams', () => {
  let a, b, c;
  beforeEach(async () => { a = await makeTeam('Sliders', [1, 2]); b = await makeTeam('Hogs', [4, 5]); c = await makeTeam('No roster'); });
  const logged = (x, y, s1, s2, as) => team('stones', [x, [], { score: s1 }], [y, [], { score: s2 }], as);

  test('a result can be logged by name alone: teams get it, players do not', async () => {
    expect((await logged(a, b, 6, 2)).status).toBe(201);
    await logged(b, a, 3, 3);
    const table = await get('stones', '/standings/teams');
    expect(table.map((t) => [t.name, ...line(t), t.pts, t.plus_minus, t.streak])).toEqual([['Sliders', 1, 0, 1, 3, 4, 'D1'], ['Hogs', 0, 1, 1, 1, -4, 'D1']]);
    expect(await get('stones', '/standings/players')).toEqual([]);
    expect(all('SELECT * FROM user_sport_ratings')).toEqual([]);
    const page = await get('stones', `/teams/${a}`);
    expect(page).toMatchObject({ name: 'Sliders', overall: { wins: 1, draws: 1 }, opponents: [{ name: 'Hogs', gp: 2 }] });
    expect(page.recent_games[0]).toMatchObject({ team1_name: 'Hogs', team2_name: 'Sliders' });
    const id = one('SELECT MIN(id) AS id FROM games').id;
    expect((await resolveMeta(`/l/stones/games/${id}`, kyselyTestDb)).title).toBe('Sliders beat Hogs 6-2 — stones night');
    expect((await agents[1].get('/api/l/stones/export/games')).text).toMatch(/Teams,Sliders,6,2,Hogs,,Sliders/);
    expect((await leaguePreview(kyselyTestDb, LEAGUES.stones)).top3[0].display_name).toBe('Sliders');
  });

  test('team stats are kept with no players listed', async () => {
    await team('stones', [a, [], { score: 6, stats: { blank_end: 2 } }], [b, [], { score: 2 }]);
    expect((await get('stones', '/games')).games[0].team_stats).toEqual({ 1: { blank_end: 2 }, 2: {} });
    expect((await agents[1].get('/api/l/stones/export/games')).text).toMatch(/Blank ends: Sliders 2/);
  });

  test('refuses a team playing itself, half a line-up, and another league\'s team', async () => {
    expect((await logged(a, a, 1, 0)).body.error).toBe("A team can't play itself");
    expect((await team('stones', [a, [1, 2], { score: 1 }], [b, [], { score: 0 }])).body.error).toMatch(/both teams, or for neither/);
    expect((await team('stones', [a, [], { score: 1 }], [null, [], { score: 0 }])).body.error).toBe('Pick both teams');
    expect((await logged(a, 9999, 1, 0)).body.error).toBe("That team isn't in this league");
    expect(all('SELECT id FROM games')).toHaveLength(0);
  });

  test('approval: the other roster, anyone when it has none, and an admin so nothing gets stuck', async () => {
    verify('stones', 'opponent_approve');
    const canApprove = async (as) => (await get('stones', '/games/pending', as))[0].can_approve;
    await logged(a, b, 6, 2, 2);
    expect([await canApprove(2), await canApprove(3), await canApprove(4), await canApprove(1)]).toEqual([false, false, true, true]);
    const id = one('SELECT id FROM games').id;
    expect((await post('stones', `/games/${id}/approve`, {}, 3)).status).toBe(403);
    expect((await post('stones', `/games/${id}/approve`, {}, 2)).status).toBe(403);
    expect((await agents[7].post(`/api/l/stones/games/${id}/approve`).send({})).status).toBe(403);
    expect((await post('stones', `/games/${id}/approve`, {}, 4)).status).toBe(200);
    rawTestDb.exec('DELETE FROM games');
    await logged(a, c, 6, 2, 2);
    expect([await canApprove(3), await canApprove(2)]).toEqual([true, false]);
  });

  test('both sides submit: sides swapped, and only one captain listing the players', async () => {
    verify('stones', 'both_submit');
    expect((await logged(a, b, 6, 2, 1)).status).toBe(202);
    expect((await logged(a, b, 6, 2, 2)).status).toBe(202); // same team
    expect((await get('stones', '/games/submissions'))[0]).toMatchObject({ team1_name: 'Sliders', team2_name: 'Hogs' });
    const res = await team('stones', [b, [4, 5], { score: 2 }], [a, [1, 2], { score: 6 }], 4);
    expect(res.status).toBe(201);
    expect(one('SELECT status, winner_team, team1_id FROM games')).toEqual({ status: 'official', winner_team: 2, team1_id: b });
    expect(all('SELECT user_id FROM game_participants WHERE is_winner = 1').map((r) => r.user_id).sort()).toEqual([1, 2]);
  });

  test('both sides submit: the players survive when the second entry leaves them out', async () => {
    verify('stones', 'both_submit');
    await team('stones', [a, [1, 2], { rounds: [3, 3] }], [b, [4, 5], { rounds: [2, 0] }], 1);
    expect((await logged(b, a, 2, 6, 4)).status).toBe(201);
    const game = await get('stones', `/games/${one('SELECT id FROM games').id}`);
    expect(game).toMatchObject({ team1_name: 'Hogs', team1_score: 2, winner_team: 2 });
    expect(game.participants.map((p) => [p.team, p.user_id, p.is_winner])).toEqual([[1, 4, 0], [1, 5, 0], [2, 1, 1], [2, 2, 1]]);
    expect(game.rounds.map((r) => [r.team, r.score])).toEqual([[1, 2], [2, 3], [1, 0], [2, 3]]);
  });

  test('only admins manage teams; names are unique; rosters are league members', async () => {
    expect((await post('stones', '/teams', { name: 'Mine' }, 2)).status).toBe(403);
    expect((await post('stones', '/teams', { name: ' sliders ' })).status).toBe(409);
    expect((await post('stones', '/teams', { name: '' })).status).toBe(400);
    expect((await post('stones', '/teams', { name: 'Ghosts', member_ids: [7] })).body.error).toMatch(/in this league/);
    expect((await post('putts', '/teams', { name: 'Nope' })).status).toBe(400);
    expect((await patch('stones', `/teams/${a}`, { name: 'Slides', member_ids: [3] })).body).toMatchObject({ name: 'Slides', members: [{ user_id: 3 }] });
  });

  test('removing: gone if it never played, kept with its results if it did', async () => {
    await logged(a, b, 6, 2);
    expect((await agents[1].delete(`/api/l/stones/teams/${c}`)).body).toEqual({ ok: true, archived: false });
    expect((await agents[1].delete(`/api/l/stones/teams/${a}`)).body).toEqual({ ok: true, archived: true });
    expect((await get('stones', '/teams')).map((t) => t.name)).toEqual(['Hogs']);
    expect((await get('stones', '/standings/teams')).map((t) => t.name)).toEqual(['Sliders', 'Hogs']);
    expect((await logged(a, b, 1, 0)).status).toBe(400);
    expect((await post('stones', '/teams', { name: 'Sliders' })).body.error).toMatch(/Bring it back/);
    expect((await patch('stones', `/teams/${a}`, { archived: false })).body.archived).toBe(false);
  });

  test('editing a result logged by name', async () => {
    await logged(a, b, 6, 2);
    const id = one('SELECT id FROM games').id;
    rawTestDb.exec('UPDATE users SET is_admin = 1 WHERE id = 1');
    await agents[1].post('/auth/login').send({ user_id: 1 });
    expect((await patch('stones', `/games/${id}`, { sides: [{ score: 2 }, { score: 6 }] })).status).toBe(200);
    expect(one('SELECT winner_team, team1_id FROM games')).toEqual({ winner_team: 2, team1_id: a });
    expect((await patch('stones', `/games/${id}`, { players: [] })).status).toBe(400);
    rawTestDb.exec('UPDATE users SET is_admin = 0');
    await agents[1].post('/auth/login').send({ user_id: 1 });
  });

  test('leaving the league, merging players and deleting the league all tidy up', async () => {
    await agents[1].delete('/api/leagues/stones/members/5');
    expect((await get('stones', '/teams')).find((t) => t.id === b).members.map((m) => m.user_id)).toEqual([4]);
    rawTestDb.prepare("INSERT INTO league_memberships (league_id, user_id, role) VALUES (?, 5, 'player')").run(LEAGUES.stones);
    rawTestDb.exec("INSERT INTO users (id, display_name) VALUES (90, 'Stub')");
    rawTestDb.exec(`INSERT INTO league_team_members VALUES (${a}, 90), (${c}, 90)`);
    await mergePlayers(kyselyTestDb, { fromId: 90, intoId: 1 });
    expect(all('SELECT team_id FROM league_team_members WHERE user_id = 1').map((r) => r.team_id)).toEqual([a, c]);
  });
});

test('share images render for a draw, a named-team game and a game without scores', async () => {
  const [a, b] = [await makeTeam('Sliders'), await makeTeam('Hogs')];
  const made = [
    await team('stones', [a, [], { score: 3 }], [b, [], { score: 3 }]),
    await duel('clash', [1, { place: 1 }], [2, { place: 2 }]),
    await ffa('derby', [[1, { place: 3 }], [2, { place: 1 }], [3, { place: 2 }]]),
  ];
  for (const { body } of made) {
    const res = await request(app).get(`/og/game/${body.id}.png`);
    expect([res.status, res.headers['content-type'], res.headers['x-og-fallback']]).toEqual([200, 'image/png', undefined]);
  }
  expect((await request(app).get('/og/standings.png?league=stones')).headers['content-type']).toBe('image/png');
}, 30000);

test('odds count only this game\'s meetings, with the two on opposite sides', async () => {
  const odds = async (game) => (await post(game, '/odds', { type: '1v1', team1: [1], team2: [2] })).body;
  const [stones, legs] = [(await odds('stones')).h2h_games, (await odds('legs')).h2h_games];

  await post('legs', '/games', {
    game_type: '2v2', played_at: when(), team1: ids([1, 2]), team2: ids([3, 4]),
    sides: [{ rounds: [15, 20, 18] }, { rounds: [21, 22, 19] }],
  }).expect(201); // partners, not opponents
  await duel('legs', [2, { rounds: [15, 20, 18] }], [1, { rounds: [21, 22, 19] }]); // Al on the second side

  expect((await odds('legs')).h2h_games).toBe(legs + 1);
  expect((await odds('stones')).h2h_games).toBe(stones); // another game's results stay out

  while ((await odds('stones')).h2h_games < 3) await duel('stones', [2, { score: 1 }], [1, { score: 4 }]);
  const wins = one(`SELECT COUNT(*) AS n FROM game_participants gp JOIN games g ON g.id = gp.game_id
    WHERE g.league_id = ? AND g.game_type = '1v1' AND gp.user_id = 1 AND gp.is_winner = 1
      AND EXISTS (SELECT 1 FROM game_participants o WHERE o.game_id = g.id AND o.user_id = 2)`, LEAGUES.stones).n;
  expect((await odds('stones')).explanation).toMatch(new RegExp(`head-to-head games, Al has won ${wins}\\.$`));
});
