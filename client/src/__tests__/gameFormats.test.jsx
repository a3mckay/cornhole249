// Every kind of game an engine definition can describe: draws, whole teams,
// rounds, finishing order and plain win/loss. Games come from testGames.json.
import React, { useState } from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { testGame } from './cribbageConfig';
import { registerSport } from '../sports';
import { sidesFor, sidesError, sidesPayload, sidesFromGame, editPayload } from '../lib/gameEntry';
import { gamesApi, standingsApi, teamsApi, tournamentsApi, usersApi } from '../api';
import StoredScoreEntry from '../components/StoredScoreEntry';
import GameCard from '../components/GameCard';
import StandingsTable from '../components/StandingsTable';
import BracketView from '../components/BracketView';
import Teams from '../pages/Teams';
import NamedTeam from '../pages/NamedTeam';
import Standings from '../pages/Standings';
import Stats from '../pages/Stats';
import HallOfFame from '../pages/HallOfFame';
import GameNew from '../pages/GameNew';
import Games from '../pages/Games';
import Rules from '../pages/Rules';

let mockLeague;
let mockRole;
vi.mock('../contexts/LeagueContext', () => ({
  useLeague: () => mockLeague,
  useLeaguePath: () => (sub) => `/l/x/${sub || ''}`,
}));
vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 1, is_admin: 1, display_name: 'Al' }, leagues: [{ slug: 'x', role: mockRole }] }),
}));
vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal();
  return Object.fromEntries(Object.entries(actual).map(([name, value]) => [name,
    value && typeof value === 'object' && name.endsWith('Api')
      ? Object.fromEntries(Object.keys(value).map((k) => [k, vi.fn(() => (k === 'peek' ? null : Promise.resolve([])))]))
      : value]));
});

const NAMES = { 1: 'Al', 2: 'Bo', 3: 'Cy', 4: 'Di', 5: 'Ed' };
const roster = Object.entries(NAMES).map(([id, display_name]) => ({ id: Number(id), display_name }));
const member = (id) => ({ user_id: id, display_name: NAMES[id] });
const TEAMS = [
  { id: 71, name: 'Rocks', archived: false, members: [member(1), member(2)] },
  { id: 72, name: 'Rollers', archived: false, members: [member(3)] },
];
const person = (id, extra) => ({ user_id: id, display_name: NAMES[id], avatar_url: 'a', stats: {}, ...extra });
const inRouter = (ui) => render(<MemoryRouter>{ui}</MemoryRouter>);
const useGame = (key, role = 'owner') => {
  const cfg = testGame(key);
  registerSport(cfg);
  mockRole = role;
  mockLeague = { leagueId: 9, slug: 'x', sport: key, sportConfig: cfg, houseRules: {}, leagueName: 'X', updateSportConfig: vi.fn(), scoreVerifyMode: 'immediate' };
  return cfg;
};
beforeEach(() => { vi.clearAllMocks(); });

function Form({ game, type, picked = [1, 2, 3] }) {
  const cfg = testGame(game);
  const [sides, setSides] = useState(sidesFor(cfg, type, type === 'team' ? [] : picked));
  return (
    <>
      <StoredScoreEntry cfg={cfg} gameType={type} sides={sides} onChange={setSides} nameOf={(id) => NAMES[id]}
        teams={TEAMS} roster={roster} renderPicker={type === 'team' ? () => null : undefined} />
      <pre data-testid="payload">{JSON.stringify({ error: sidesError(cfg, type, sides), ...sidesPayload(type, sides) })}</pre>
    </>
  );
}
const payload = () => JSON.parse(screen.getByTestId('payload').textContent);
const put = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value: String(value) } });
const tap = (label) => fireEvent.click(screen.getByLabelText(label));

describe('entering results', () => {
  test('a draw is saved, not refused', () => {
    render(<Form game="stones" type="1v1" />);
    put('Al score', 5); put('Bo score', 5);
    expect(screen.getByTestId('live-result')).toHaveTextContent('A draw');
    expect(payload().error).toBeNull();
  });

  test('named teams with nobody listed', () => {
    render(<Form game="stones" type="team" />);
    expect(payload().error).toBe('Pick both teams');
    put('Team 1', 71); put('Team 2', 72);
    put('Rocks score', 6); put('Rollers score', 2);
    expect(payload()).toEqual({ error: null, team1: [], team2: [], sides: [{ score: 6, stats: {}, team_id: 71 }, { score: 2, stats: {}, team_id: 72 }] });
  });

  test('named teams with players: everyone, a stand-in, uneven sides and both kinds of stat', () => {
    render(<Form game="stones" type="team" />);
    put('Team 1', 71); put('Team 2', 72);
    fireEvent.click(screen.getByRole('button', { name: 'Everyone' }));
    expect(payload().error).toBe('Add the players for both teams, or for neither');
    fireEvent.click(screen.getByRole('button', { name: 'Cy' }));
    put('Add a player to team 2', 4); put('Add a player to team 2', 5);
    put('Rocks score', 6); put('Rollers score', 2);
    put('Rocks: Blank ends', 2);
    expect(screen.queryByLabelText('Ed: Takeouts')).not.toBeInTheDocument();
    tap('Add player stats for Rollers'); put('Ed: Takeouts', 4);
    const p = payload();
    expect(p.error).toBeNull();
    expect(p.team1.map((x) => x.user_id)).toEqual([1, 2]);
    expect(p.team2.map((x) => [x.user_id, x.stats])).toEqual([[3, {}], [4, {}], [5, { takeout: 4 }]]);
    expect(p.sides[0].stats).toEqual({ blank_end: 2 });
  });

  test('someone picked for one team is not offered to the other', () => {
    render(<Form game="stones" type="team" />);
    put('Team 1', 71); put('Team 2', 72);
    put('Add a player to team 1', 3);
    expect(screen.queryByRole('button', { name: 'Cy' })).not.toBeInTheDocument();
    expect(within(screen.getByLabelText('Add a player to team 2')).queryByText('Cy')).not.toBeInTheDocument();
  });

  test('teams without names need their players', () => {
    render(<Form game="clash" type="team" />);
    expect(screen.queryByLabelText('Team 1')).not.toBeInTheDocument();
    expect(payload().error).toBe('Choose the players on each team');
    put('Add a player to team 1', 1);
    put('Add a player to team 2', 2);
    expect(payload().error).toBe('Each team needs exactly 3 players');
  });

  test('round by round adds up, and lowest wins with scores below zero', () => {
    render(<Form game="putts" type="1v1" />);
    fireEvent.click(screen.getByText('Enter it hole by hole instead'));
    put('Al, hole 1', '-'); // a lone minus sign is not a number yet
    expect(payload().error).toBeTruthy();
    put('Al, hole 1', '-1'); put('Bo, hole 1', 2);
    fireEvent.click(screen.getByText('+ Add hole'));
    put('Al, hole 2', 3); put('Bo, hole 2', 3);
    expect(screen.getByTestId('live-result').textContent).toMatch(/🏆 Al2.*Bo5/);
    expect(payload().sides.map((s) => s.rounds)).toEqual([[-1, 3], [2, 3]]);
    fireEvent.click(screen.getByText('Just type the final score'));
    expect(payload().sides[0].rounds).toEqual([-1, 3]); // asks before clearing
    fireEvent.click(screen.getByText('Tap again to clear the holes'));
    expect(payload().sides[0].rounds).toBeUndefined();
  });

  test('win/loss only: one tap, or a draw, and no score boxes', () => {
    render(<Form game="clash" type="1v1" />);
    expect(screen.queryByLabelText('Al score')).not.toBeInTheDocument();
    tap('Bo won');
    expect(payload().sides.map((s) => s.place)).toEqual([2, 1]);
    fireEvent.click(screen.getByText('🤝 It was a draw'));
    expect(payload().sides.map((s) => s.place)).toEqual([1, 1]);
    tap('Al won');
    expect(payload().sides.map((s) => s.place)).toEqual([1, 2]);
    expect(screen.getByTestId('live-result').textContent).toBe('🏆 Al Bo');
  });

  test('finishing order', () => {
    render(<Form game="derby" type="ffa" />);
    put('Al finished', 3); put('Bo finished', 1); put('Cy finished', 1);
    expect(screen.getByRole('alert')).toHaveTextContent('Only one player can finish first');
    put('Cy finished', 2);
    expect(payload().error).toBeNull();
    expect(payload().players.map((p) => [p.user_id, p.place])).toEqual([[1, 3], [2, 1], [3, 2]]);
  });

  test('saved games go back into the form and out again', () => {
    const cfg = testGame('stones');
    const game = {
      game_type: 'team', team1_id: 71, team1_name: 'Rocks', team2_id: 72, team2_name: 'Rollers', winner_team: 1,
      participants: [
        person(1, { team: 1, score: 3, is_winner: 1, stats: { blank_end: 1, takeout: 2 } }),
        person(2, { team: 1, score: 3, is_winner: 1, stats: { blank_end: 1 } }),
        person(3, { team: 2, score: 1, is_winner: 0 }), person(4, { team: 2, score: 1, is_winner: 0 }),
      ],
      rounds: [{ round_no: 1, team: 1, score: 3 }, { round_no: 1, team: 2, score: 1 }],
    };
    const out = editPayload('team', sidesFromGame(cfg, game));
    expect(out.players.map((p) => [p.user_id, p.stats])).toEqual([[1, { takeout: 2 }], [2, {}], [3, {}], [4, {}]]);
    expect(out.sides).toEqual([{ rounds: [3], stats: { blank_end: 1 }, team_id: 71 }, { rounds: [1], stats: {}, team_id: 72 }]);
    const byName = { game_type: 'team', participants: [], team1_id: 71, team2_id: 72, team1_score: 2, team2_score: 2, winner_team: 0, team_stats: { 1: { blank_end: 3 }, 2: {} } };
    expect(editPayload('team', sidesFromGame(cfg, byName))).toEqual({ sides: [{ score: 2, place: 1, stats: { blank_end: 3 }, team_id: 71 }, { score: 2, place: 1, stats: {}, team_id: 72 }] });
  });
});

describe('showing results', () => {
  const card = (game) => inRouter(<GameCard game={{ id: 1, played_at: '2026-12-20T20:00:00Z', participants: [], ...game }} />).container.textContent;
  test('a draw has no winner', () => {
    useGame('stones');
    const text = card({ game_type: '1v1', participants: [person(1, { team: 1, score: 4, is_winner: 0, is_draw: 1 }), person(2, { team: 2, score: 4, is_winner: 0, is_draw: 1 })] });
    expect(text).toContain('🤝 Draw');
    expect(text).not.toContain('🏆');
  });
  test('teams logged by name alone', () => {
    useGame('stones');
    const text = card({ game_type: 'team', team1_id: 71, team1_name: 'Rocks', team2_id: 72, team2_name: 'Rollers', team1_score: 6, team2_score: 2, winner_team: 1, team_stats: { 1: { blank_end: 2 }, 2: {} } });
    expect(text).toMatch(/Rocks.*Blank ends ×2.*Rollers/s);
    expect(text).toMatch(/6/);
  });
  test('win/loss and finishing order show no made-up scores', () => {
    useGame('clash');
    const text = card({ game_type: '1v1', participants: [person(1, { team: 1, score: 1, is_winner: 1 }), person(2, { team: 2, score: 0, is_winner: 0 })] });
    expect(text.replace(/2026|Dec 20|20/g, '')).not.toMatch(/[01]/);
    useGame('derby');
    const race = card({ game_type: 'ffa', participants: [1, 2, 3].map((id) => person(id, { team: id === 1 ? 1 : 2, score: id === 1 ? 1 : 0, placement: id, is_winner: id === 1 ? 1 : 0 })) });
    expect(race).toMatch(/1st.*Al.*2nd.*Bo.*3rd.*Cy/s);
    expect(race).not.toMatch(/Cy.*0/s);
  });

  const row = { rank: 1, gp: 4, wins: 2, losses: 1, draws: 1, win_pct: 62.5, pts: 5, plus_minus: 3, avg_score: 6, streak: 'D1', last5: ['D', 'W', 'L', 'W'] };
  test('standings: a draws column only where draws can happen', () => {
    inRouter(<StandingsTable data={[person(1, row)]} type="1v1" game={testGame('stones')} />);
    expect(screen.getByRole('columnheader', { name: /^D/ })).toBeInTheDocument();
    expect(screen.getByText('D1')).toBeInTheDocument();
  });
  test('standings: none for games that always have a winner', () => {
    inRouter(<StandingsTable data={[person(1, row)]} type="1v1" game={testGame('legs')} />);
    expect(screen.queryByRole('columnheader', { name: /^D/ })).not.toBeInTheDocument();
  });
  test('standings: win/loss games have no margins, and named teams link to their page', () => {
    const { unmount } = inRouter(<StandingsTable data={[person(1, row)]} type="1v1" game={testGame('clash')} />);
    expect(screen.queryByText('+/-')).not.toBeInTheDocument();
    unmount();
    inRouter(<StandingsTable data={[{ ...row, team_id: 71, name: 'Rocks' }]} type="team" game={testGame('stones')} />);
    expect(screen.getByRole('link', { name: /Rocks/ })).toHaveAttribute('href', '/l/x/teams/71');
    expect(screen.queryByText('💥')).not.toBeInTheDocument(); // players' stats aren't the team's
  });
});

describe('team pages', () => {
  const table = [{ team_id: 71, name: 'Rocks', gp: 3, wins: 1, losses: 1, draws: 1, win_pct: 50 }];
  test('admins add a team; its roster is optional', async () => {
    useGame('stones');
    teamsApi.list.mockResolvedValue(TEAMS);
    standingsApi.teams.mockResolvedValue(table);
    usersApi.list.mockResolvedValue(roster);
    inRouter(<Teams />);
    expect(await screen.findByText('1W–1L–1D · 50%')).toBeInTheDocument();
    fireEvent.click(screen.getByText('+ Add a team'));
    fireEvent.change(screen.getByLabelText('Team name'), { target: { value: 'Sweepers' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Di' }));
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(teamsApi.create).toHaveBeenCalledWith({ name: 'Sweepers', member_ids: [4] }));
  });
  test('players can look but not change', async () => {
    useGame('stones', 'player');
    teamsApi.list.mockResolvedValue(TEAMS);
    inRouter(<Teams />);
    expect(await screen.findByText('Rocks')).toBeInTheDocument();
    expect(screen.queryByText('+ Add a team')).not.toBeInTheDocument();
    expect(screen.queryByText('Edit')).not.toBeInTheDocument();
  });
  test("a team's page", async () => {
    useGame('stones');
    const overall = { gp: 3, wins: 1, losses: 1, draws: 1, win_pct: 50, plus_minus: -2, streak: 'D1' };
    teamsApi.get.mockResolvedValue({ ...TEAMS[0], overall, seasons: [{ season: 2026, ...overall }], opponents: [{ team_id: 72, name: 'Rollers', ...overall }], recent_games: [] });
    inRouter(<NamedTeam />);
    expect(await screen.findByRole('heading', { name: 'Rocks' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Rollers' })).toHaveAttribute('href', '/l/x/teams/72');
  });
});

describe('brackets', () => {
  const people = (id) => [{ id, display_name: NAMES[id] }];
  const tournament = { matches: [{ id: 3, round: 1, match_number: 1, winner_team: null, team1_player_ids: [1], team2_player_ids: [2], team1_players: people(1), team2_players: people(2) }] };
  test('win/loss games just ask who won', async () => {
    useGame('clash');
    inRouter(<BracketView tournament={tournament} />);
    fireEvent.click(screen.getByText('Enter Result'));
    fireEvent.click(screen.getByRole('button', { name: 'Bo' }));
    await waitFor(() => expect(tournamentsApi.updateMatch).toHaveBeenCalledWith(3, { winner_team: 2 }));
  });
  test('the lower score wins where it should', async () => {
    useGame('putts');
    inRouter(<BracketView tournament={tournament} />);
    fireEvent.click(screen.getByText('Enter Result'));
    fireEvent.change(screen.getByPlaceholderText('T1'), { target: { value: '70' } });
    fireEvent.change(screen.getByPlaceholderText('T2'), { target: { value: '75' } });
    fireEvent.click(screen.getByText('✓'));
    await waitFor(() => expect(tournamentsApi.updateMatch).toHaveBeenCalledWith(3, { winner_team: 1, score_team1: 70, score_team2: 75 }));
  });
});

describe('every page opens for every kind of game', () => {
  const pages = { Standings, Stats, HallOfFame, GameNew, Games, Rules, Teams };
  test.each(['stones', 'putts', 'legs', 'clash', 'derby'].flatMap((g) => Object.keys(pages).map((p) => [g, p])))('%s: %s', async (game, name) => {
    useGame(game);
    gamesApi.list.mockResolvedValue({ games: [], total: 0 });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const Page = pages[name];
    const { container } = inRouter(<Page />);
    await waitFor(() => expect(container.querySelector('.animate-pulse')).toBeNull());
    expect(container.textContent).not.toMatch(/cornhole|\bbags?\b|undefined|NaN|\[object/i);
    expect(errors.mock.calls.filter((c) => /Uncaught|Each child|is not a function/.test(String(c[0])))).toEqual([]);
    errors.mockRestore();
  });
});
