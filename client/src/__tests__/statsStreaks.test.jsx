import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Stats from '../pages/Stats';
import { statsApi } from '../api';

let mockLeague = { leagueId: 2, sport: 'euchre' };
vi.mock('../contexts/LeagueContext', () => ({
  useLeague: () => mockLeague,
  useLeaguePath: () => (sub) => `/${sub}`,
}));
vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal();
  const empty = () => vi.fn(() => Promise.resolve([]));
  return {
    ...actual,
    statsApi: {
      performers: vi.fn(() => Promise.resolve({ top: [], bottom: [] })),
      streaks: empty(), pointDiff: empty(), clutch: empty(), venueKings: empty(),
      eloLeaders: empty(), weatherPerformers: empty(), rivals: empty(), lonersEuchres: empty(),
    },
  };
});

const STREAKS = [
  { user_id: 1, display_name: 'Andrew', avatar_url: 'a', current_streak: -1, max_win_streak: 2 },
  { user_id: 2, display_name: 'Turco', avatar_url: 'b', current_streak: 1, max_win_streak: 1 },
];

describe('Stats: streak colours', () => {
  // Wins are always green and losses red — never the sport's accent, which is
  // crimson in euchre (a red "W1" read as a loss).
  test.each(['euchre', 'cornhole', 'pool'])('%s: wins green, losses red', async (sport) => {
    mockLeague = { leagueId: 2, sport };
    statsApi.streaks.mockResolvedValue(STREAKS);
    render(<MemoryRouter><Stats /></MemoryRouter>);
    const w1 = await screen.findByText('W1');
    expect(w1).toHaveStyle({ background: 'var(--color-win)' });
    expect(screen.getByText('L1')).toHaveStyle({ background: 'var(--color-loss)' });
    const longest = screen.getByText('Longest Win Streak').parentElement;
    expect(within(longest).getByText(/🔥 2/)).toHaveStyle({ color: 'var(--color-win)' });
  });
});
