import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  SPORTS, sportFormats, hasFormat, formatLabel, standingsViews, defaultFormat,
} from '../sports';
import GameCard from '../components/GameCard';
import StandingsTable from '../components/StandingsTable';

// Multi-sport groundwork (EUCHRE_PLAN.md PR 1): format helpers drive every
// 1v1/2v2 control. Cornhole + pool keep both formats; a partners-only sport
// (simulated here) gets a 'players' view and no format badge.

let mockLeague = { sport: 'cornhole', raceToTarget: null };
vi.mock('../contexts/LeagueContext', () => ({
  useLeague: () => mockLeague,
  useLeaguePath: () => (sub) => `/${sub}`,
}));

beforeAll(() => {
  SPORTS.testpairs = {
    ...SPORTS.cornhole,
    key: 'testpairs',
    formats: ['2v2'],
    formatLabels: { '2v2': 'Partners', players: 'Players' },
    outdoor: false,
  };
});
afterAll(() => { delete SPORTS.testpairs; });
beforeEach(() => { mockLeague = { sport: 'cornhole', raceToTarget: null }; });

describe('format helpers', () => {
  test('cornhole and pool keep 1v1 + 2v2', () => {
    expect(sportFormats('cornhole')).toEqual(['1v1', '2v2']);
    expect(standingsViews('cornhole')).toEqual(['1v1', '2v2']);
    expect(standingsViews('pool')).toEqual(['1v1', '2v2']);
    expect(defaultFormat('cornhole')).toBe('1v1');
    expect(formatLabel('cornhole', '1v1')).toBe('1v1');
    expect(formatLabel('pool', '1v1')).toBe('Singles');
    expect(formatLabel('pool', '2v2')).toBe('Doubles');
  });

  test('a partners-only sport swaps 1v1 for an individual Players view', () => {
    expect(hasFormat('testpairs', '1v1')).toBe(false);
    expect(standingsViews('testpairs')).toEqual(['players', '2v2']);
    expect(defaultFormat('testpairs')).toBe('2v2');
    expect(formatLabel('testpairs', 'players')).toBe('Players');
    expect(formatLabel('testpairs', '2v2')).toBe('Partners');
  });

  test('capabilities: scoring rules are cornhole-only, race-to-target pool-only', () => {
    expect(SPORTS.cornhole.scoringRules).toBe(true);
    expect(SPORTS.pool.scoringRules).toBe(false);
    expect(SPORTS.pool.raceToTarget).toBe(true);
    expect(SPORTS.cornhole.raceToTarget).toBe(false);
  });
});

const game2v2 = {
  id: 9,
  game_type: '2v2',
  played_at: '2026-06-15T14:00:00Z',
  season: 2026,
  participants: [
    { user_id: 1, team: 1, score: 21, is_winner: 1, display_name: 'Alice', avatar_url: 'a' },
    { user_id: 2, team: 1, score: 21, is_winner: 1, display_name: 'Bob', avatar_url: 'b' },
    { user_id: 3, team: 2, score: 12, is_winner: 0, display_name: 'Carol', avatar_url: 'c' },
    { user_id: 4, team: 2, score: 12, is_winner: 0, display_name: 'Dave', avatar_url: 'd' },
  ],
};

describe('GameCard format badge', () => {
  test('cornhole still shows the 2V2 badge', () => {
    render(<MemoryRouter><GameCard game={game2v2} /></MemoryRouter>);
    expect(screen.getByText('2V2')).toBeInTheDocument();
  });

  test('a single-format sport hides it (every game is the same format)', () => {
    mockLeague = { sport: 'testpairs', raceToTarget: null };
    render(<MemoryRouter><GameCard game={game2v2} /></MemoryRouter>);
    expect(screen.queryByText('2V2')).not.toBeInTheDocument();
    expect(screen.getByText('21')).toBeInTheDocument();
  });
});

describe("StandingsTable 'players' view", () => {
  test('renders individual rows (not pairs) for the players view', () => {
    const rows = [
      { user_id: 1, display_name: 'Alice', avatar_url: 'a', gp: 2, wins: 2, losses: 0, pts: 4, win_pct: 100, plus_minus: 17, streak: 'W2', last5: ['W', 'W'] },
      { user_id: 2, display_name: 'Bob', avatar_url: 'b', gp: 2, wins: 0, losses: 2, pts: 0, win_pct: 0, plus_minus: -17, streak: 'L2', last5: ['L', 'L'] },
    ];
    render(<MemoryRouter><StandingsTable data={rows} type="players" /></MemoryRouter>);
    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(screen.getByText('Bob')).toBeInTheDocument();
    expect(screen.getByText('+17')).toBeInTheDocument();
    expect(screen.getByText('Alice').closest('a').getAttribute('href')).toBe('/players/1');
  });
});
