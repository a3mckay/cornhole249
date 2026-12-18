import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import TeamProfile from '../pages/TeamProfile';
import { standingsApi } from '../api';

vi.mock('../contexts/LeagueContext', () => ({
  useLeague: () => ({ sport: 'euchre', slug: 'euchre249' }),
  useLeaguePath: () => (sub) => `/l/euchre249/${sub}`,
}));
vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, standingsApi: { team: vi.fn() } };
});
// Recharts needs real layout; the chart isn't under test here.
vi.mock('recharts', () => {
  const Stub = ({ children }) => <div>{children}</div>;
  return { LineChart: Stub, Line: Stub, XAxis: Stub, YAxis: Stub, Tooltip: Stub, ResponsiveContainer: Stub };
});

const TEAM = {
  players: [
    { id: 1, display_name: 'Andrew', avatar_url: '/1.png' },
    { id: 2, display_name: 'Mike', avatar_url: '/2.png' },
  ],
  overall: { gp: 5, wins: 3, losses: 2, win_pct: 60, plus_minus: 7, best_streak: 2, worst_streak: 1, skunks: 1, skunked: 0 },
  seasons: [], history: [], recent_games: [], h2h: [],
};

function renderAt(state) {
  return render(
    <MemoryRouter initialEntries={[{ pathname: '/l/euchre249/teams/2/1', state }]}>
      <Routes>
        <Route path="/l/euchre249/teams/:p1/:p2" element={<TeamProfile />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  standingsApi.team.mockReset();
  standingsApi.team.mockResolvedValue(TEAM);
});

describe('TeamProfile', () => {
  test('loads the team with its ids low → high', async () => {
    renderAt();
    expect(await screen.findByText(/3W–2L · 60% Win Rate · 5 games together/)).toBeInTheDocument();
    expect(standingsApi.team).toHaveBeenCalledWith(1, 2);
  });

  test('opened from the standings, the back link returns to the doubles table', async () => {
    renderAt({ from: 'standings' });
    const back = await screen.findByRole('link', { name: '← Standings' });
    expect(back).toHaveAttribute('href', '/l/euchre249/standings?type=2v2');
  });

  test('opened from anywhere else, the back link goes to Teams', async () => {
    renderAt();
    const back = await screen.findByRole('link', { name: '← Teams' });
    expect(back).toHaveAttribute('href', '/l/euchre249/teams');
  });

  test('a euchre partnership shows its skunks, loners and euchres', async () => {
    standingsApi.team.mockResolvedValue({ ...TEAM, euchre: { skunks: 1, skunked: 0, loners: 4, euchres: 2 } });
    renderAt();
    expect(await screen.findByText('♠️ Euchre')).toBeInTheDocument();
    expect(screen.getByText('Loners made').previousSibling).toHaveTextContent('4');
    expect(screen.getByText('Euchres').previousSibling).toHaveTextContent('2');
  });

  test('wins read green and losses red in every sport (not the crimson euchre accent)', async () => {
    standingsApi.team.mockResolvedValue({
      ...TEAM,
      seasons: [{ season: 2026, gp: 5, wins: 3, losses: 2 }],
      h2h: [{ opponents: [{ user_id: 3, display_name: 'Sam' }, { user_id: 4, display_name: 'Jo' }], gp: 5, wins: 3, losses: 2 }],
    });
    renderAt();
    expect(await screen.findByText('3W')).toHaveStyle({ color: 'var(--color-win)' });
    expect(screen.getByText('2L')).toHaveStyle({ color: 'var(--color-loss)' });
    const seasonRow = screen.getByText('2026').closest('tr');
    expect(seasonRow.children[2]).toHaveStyle({ color: 'var(--color-win)' });
    expect(seasonRow.children[3]).toHaveStyle({ color: 'var(--color-loss)' });
  });

  test('no euchre card when the team has no euchre block (cornhole, pool)', async () => {
    renderAt();
    await screen.findByText(/games together/);
    expect(screen.queryByText('♠️ Euchre')).not.toBeInTheDocument();
  });
});
