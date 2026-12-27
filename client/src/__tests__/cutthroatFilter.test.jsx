import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Stats from '../pages/Stats';
import Games from '../pages/Games';
import { statsApi, gamesApi } from '../api';

let mockLeague;
vi.mock('../contexts/LeagueContext', () => ({
  useLeague: () => mockLeague,
  useLeaguePath: () => (sub) => `/${sub}`,
}));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: null }) }));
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
    gamesApi: { list: vi.fn(() => Promise.resolve({ games: [], total: 0 })), dates: empty() },
    venuesApi: { list: empty() },
    usersApi: { list: empty() },
    matchesApi: { list: empty() },
  };
});

const show = (page, sport) => {
  mockLeague = { leagueId: 2, sport };
  return render(<MemoryRouter>{page}</MemoryRouter>);
};

describe('Cutthroat game-type filter', () => {
  test('Stats: pool can narrow rankings and streaks to cutthroat', async () => {
    show(<Stats />, 'pool');
    fireEvent.click(screen.getByRole('button', { name: 'Cutthroat' }));
    await waitFor(() => expect(statsApi.streaks).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'cutthroat' })));
    expect(statsApi.performers).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'cutthroat' }));
    expect(screen.getByText(/Showing Cutthroat only/)).toBeInTheDocument();
    await screen.findByText(/Top Rivalries/);
    expect(screen.getAllByRole('button', { name: 'Cutthroat' })).toHaveLength(1); // rivalries need two sides
  });

  test('Games: pool can list only cutthroat games', async () => {
    show(<Games />, 'pool');
    fireEvent.change(screen.getByDisplayValue('All Types'), { target: { value: 'cutthroat' } });
    await waitFor(() => expect(gamesApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'cutthroat' })));
  });

  test('other sports are not offered it', async () => {
    const { unmount } = show(<Stats />, 'cornhole');
    await screen.findByText(/Top Rivalries/);
    expect(screen.queryByRole('button', { name: 'Cutthroat' })).not.toBeInTheDocument();
    unmount();
    show(<Games />, 'cornhole');
    await screen.findByText(/No games match/);
    expect(screen.queryByRole('option', { name: 'Cutthroat' })).not.toBeInTheDocument();
  });
});
