// The screens of a game that lives in the database, using the config the server
// really sends. "Zorbo" is a made-up game: nothing about Cornhole may show up.
import React, { useState } from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { cribbage, madeUpGame } from './cribbageConfig';
import { registerSport } from '../sports';
import { sidesFor, sidesError, sidesPayload, sidesFromGame } from '../lib/gameEntry';
import { leaguesApi, standingsApi } from '../api';
import StoredScoreEntry from '../components/StoredScoreEntry';
import GameSettingsCard from '../components/GameSettingsCard';
import GameCard from '../components/GameCard';
import StandingsTable from '../components/StandingsTable';
import Rules from '../pages/Rules';
import Standings from '../pages/Standings';
import Stats from '../pages/Stats';
import HallOfFame from '../pages/HallOfFame';
import GameNew from '../pages/GameNew';
import Tournaments from '../pages/Tournaments';
import MatchNew from '../pages/MatchNew';
import Odds from '../pages/Odds';

let mockLeague;
const updateSportConfig = vi.fn();
vi.mock('../contexts/LeagueContext', () => ({
  useLeague: () => mockLeague,
  useLeaguePath: () => (sub) => `/l/x/${sub || ''}`,
}));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 1, is_admin: 1, display_name: 'Al' } }) }));
// Every API call answers with an empty list unless a test says otherwise.
vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal();
  return Object.fromEntries(Object.entries(actual).map(([name, value]) => [name,
    value && typeof value === 'object' && name.endsWith('Api')
      ? Object.fromEntries(Object.keys(value).map((k) => [k, vi.fn(() => (k === 'peek' ? null : Promise.resolve([])))]))
      : value]));
});

const NAMES = { 1: 'Al', 2: 'Bo', 3: 'Cy' };
const person = (id, extra) => ({ user_id: id, display_name: NAMES[id], avatar_url: 'a', ...extra });
const inRouter = (ui) => render(<MemoryRouter>{ui}</MemoryRouter>);
const useGame = (cfg) => {
  registerSport(cfg);
  mockLeague = { leagueId: 9, slug: 'x', sport: cfg.key, sportConfig: cfg, houseRules: {}, leagueName: 'X', updateSportConfig, scoreVerifyMode: 'immediate' };
};

beforeEach(() => { useGame(cribbage()); updateSportConfig.mockClear(); });

describe('score entry', () => {
  function Form({ cfg = cribbage(), type }) {
    const [sides, setSides] = useState(sidesFor(cfg, type, type === 'ffa' ? [1, 2, 3] : [1, 2]));
    return (
      <>
        <StoredScoreEntry cfg={cfg} gameType={type} sides={sides} onChange={setSides} nameOf={(id) => NAMES[id]} />
        <pre data-testid="payload">{JSON.stringify({ error: sidesError(cfg, type, sides), ...sidesPayload(type, sides) })}</pre>
      </>
    );
  }
  const type = (name, value) => fireEvent.change(screen.getByLabelText(`${name} score`), { target: { value: String(value) } });
  const payload = () => JSON.parse(screen.getByTestId('payload').textContent);

  test('three-player: all three scores, places and skunks worked out', () => {
    render(<Form type="ffa" />);
    type('Al', 88); type('Cy', 104);
    expect(screen.queryByTestId('live-result')).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Bo won with 121'));
    const live = screen.getByTestId('live-result');
    expect(live.textContent).toMatch(/1st.*Bo.*121.*2nd.*Cy.*104.*3rd.*Al.*Skunk.*88/);
    expect(payload().error).toBeNull();
    expect(payload().players.map((p) => [p.user_id, p.score])).toEqual([[1, 88], [2, 121], [3, 104]]);
  });

  test('singles: the 29 hand goes with the player who had it', () => {
    render(<Form type="1v1" />);
    type('Al', 121); type('Bo', 60);
    fireEvent.click(screen.getByLabelText('Bo: 29 hand'));
    expect(screen.getByTestId('live-result')).toHaveTextContent('Double skunk');
    expect(payload().team2).toEqual([{ user_id: 2, stats: { hand29: 1 } }]);
    expect(payload().sides.map((s) => s.score)).toEqual([121, 60]);
  });

  test('says what is wrong when nobody reached the target', () => {
    render(<Form type="1v1" />);
    type('Al', 120); type('Bo', 60);
    expect(screen.getByRole('alert')).toHaveTextContent('121');
    expect(payload().error).toBeTruthy();
  });

  test('a saved game loads back into the form', () => {
    const sides = sidesFromGame(cribbage(), { game_type: 'ffa', participants: [
      person(2, { placement: 2, score: 100, stats: {} }),
      person(1, { placement: 1, score: 121, stats: { hand29: 1, skunk: 1 } }),
      person(3, { placement: 3, score: 80, stats: { 'skunk:against': 1 } }),
    ] });
    expect(sides.map(({ players, score, stats }) => ({ players, score, stats }))).toEqual([
      { players: [1], score: 121, stats: [{ hand29: 1 }] },
      { players: [2], score: 100, stats: [{}] },
      { players: [3], score: 80, stats: [{}] },
    ]);
  });
});

describe('GameCard', () => {
  const ffa = {
    id: 1, game_type: 'ffa', played_at: '2026-12-20T20:00:00Z',
    participants: [
      person(1, { team: 1, is_winner: 1, placement: 1, score: 121, stats: { skunk: 1, hand29: 1 } }),
      person(3, { team: 2, is_winner: 0, placement: 2, score: 104, stats: {} }),
      person(2, { team: 2, is_winner: 0, placement: 3, score: 88, stats: { 'skunk:against': 1 } }),
    ],
  };
  test('three-player: everyone listed by place with their own score', () => {
    inRouter(<GameCard game={ffa} />);
    expect(screen.getByText('Three-player')).toBeInTheDocument();
    expect(screen.getByTestId('places-list').textContent).toMatch(/1st.*Al.*29 hand.*121.*2nd.*Cy.*104.*3rd.*Bo.*88/);
    expect(screen.getByText('🦨 Bo skunked')).toBeInTheDocument();
  });
  test('a skunk still shows after the league moves to 61', () => {
    useGame(cribbage({ target: 61 }));
    const double = { ...ffa, game_type: '1v1', participants: [
      person(1, { team: 1, is_winner: 1, placement: 1, score: 121, stats: { double_skunk: 1 } }),
      person(2, { team: 2, is_winner: 0, placement: 2, score: 55, stats: { 'double_skunk:against': 1 } }),
    ] };
    inRouter(<GameCard game={double} />);
    expect(screen.getByText('Singles')).toBeInTheDocument();
    expect(screen.getByText(/Bo double-skunked/)).toBeInTheDocument();
  });
});

describe('StandingsTable', () => {
  const rows = [
    person(1, { gp: 4, wins: 3, losses: 1, seconds: 0, thirds: 1, pts: 6, win_pct: 75, avg_place: 1.5, avg_score: 118, streak: 'W1', last5: [], stats: { skunk: 1 } }),
    person(2, { gp: 4, wins: 1, losses: 3, seconds: 3, thirds: 0, pts: 2, win_pct: 25, avg_place: 1.8, avg_score: 109.5, streak: 'L1', last5: [], stats: { skunk: 5 } }),
  ];
  const order = () => screen.getAllByRole('row').slice(1).map((r) => (r.textContent.includes('Al') ? 'Al' : 'Bo'));
  test('three-player shows places, average score and skunks, all sortable', () => {
    inRouter(<StandingsTable data={rows} type="ffa" game={cribbage()} />);
    for (const h of ['🥇 1st', '🥈 2nd', '🥉 3rd', 'Avg place', 'Avg score', '🦨']) expect(screen.getByText(h)).toBeInTheDocument();
    expect(screen.queryByText('+/-')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('🦨'));
    expect(order()).toEqual(['Bo', 'Al']);
    fireEvent.click(screen.getByText('Avg place')); // a low place is good
    expect(order()).toEqual(['Al', 'Bo']);
  });
  test('double skunks are not a column of their own', () => {
    inRouter(<StandingsTable data={rows} type="1v1" game={cribbage()} />);
    expect(screen.queryByText('🦨🦨')).not.toBeInTheDocument();
    expect(screen.getByText('+/-')).toBeInTheDocument();
  });
});

describe('Rules', () => {
  test("follow the league's formats, length and house rules", () => {
    useGame(cribbage({ formats: ['1v1'], target: 61 }));
    mockLeague.houseRules = { muggins: true };
    inRouter(<Rules />);
    expect(screen.getByText('Cribbage Rules')).toBeInTheDocument();
    expect(screen.getByText(/First player to 61 points wins/)).toBeInTheDocument();
    expect(screen.queryByText(/Three-player: five cards/)).not.toBeInTheDocument();
    expect(screen.getByText('Muggins')).toBeInTheDocument();
    expect(screen.queryByText('Loser deals first')).not.toBeInTheDocument();
  });
  test('an unknown game never shows the Cornhole rules', () => {
    mockLeague.sport = 'quidditch';
    const { container } = inRouter(<Rules />);
    expect(container.textContent).not.toMatch(/bag|board|cornhole/i);
  });
});

describe('GameSettingsCard', () => {
  test('saves formats and length, then updates the whole league', async () => {
    const after = cribbage({ formats: ['1v1'], target: 61 });
    leaguesApi.update.mockResolvedValue({ sport_config: after });
    render(<GameSettingsCard game={cribbage()} />);
    expect(screen.getByLabelText(/Partners/)).not.toBeChecked();
    fireEvent.click(screen.getByLabelText(/Three-player/));
    fireEvent.click(screen.getByLabelText(/61 points/));
    fireEvent.click(screen.getByText('Save game settings'));
    await screen.findByText('Saved!');
    expect(leaguesApi.update).toHaveBeenCalledWith('x', { sport_settings_json: { formats: ['1v1'], target: 61 } });
    expect(updateSportConfig).toHaveBeenCalledWith(after);
  });
  test('needs at least one format', () => {
    leaguesApi.update.mockClear();
    render(<GameSettingsCard game={cribbage({ formats: ['1v1'] })} />);
    fireEvent.click(screen.getByLabelText(/Singles/));
    fireEvent.click(screen.getByText('Save game settings'));
    expect(screen.getByRole('alert')).toHaveTextContent('Choose at least one format');
    expect(leaguesApi.update).not.toHaveBeenCalled();
  });
});

describe('a made-up game', () => {
  const pages = { Rules, Standings, Stats, HallOfFame, GameNew, Tournaments, MatchNew, Odds };
  const COPIES = /cornhole|corn hole|\bbags?\b|\bcob\b|euchre|\bpool\b|skunk.*0|loners?|undefined|NaN|\[object/i;
  const cases = Object.keys(pages).flatMap((name) => [[name, undefined], [name, ['ffa']]]);
  test.each(cases)('%s borrows no other sport\'s wording (formats: %s)', async (name, formats) => {
    const cfg = madeUpGame();
    useGame(formats ? { ...cfg, formats: [], gameTypes: formats } : cfg);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const Page = pages[name];
    const { container } = inRouter(<Page />);
    await waitFor(() => expect(container.querySelector('.animate-pulse')).toBeNull());
    expect(container.textContent.length).toBeGreaterThan(20);
    expect(container.textContent).not.toMatch(COPIES);
    expect(errors.mock.calls.filter((c) => /Uncaught|Each child|is not a function/.test(String(c[0])))).toEqual([]);
    errors.mockRestore();
  });

  test('Standings offers its own formats and asks for free-for-all data', async () => {
    useGame(madeUpGame());
    inRouter(<Standings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Three-player' }));
    await waitFor(() => expect(standingsApi.ffa).toHaveBeenCalled());
  });
});
