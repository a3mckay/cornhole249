import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Stats from '../pages/Stats';
import { statsApi } from '../api';

let mockLeague = { leagueId: 2, sport: 'euchre' };
vi.mock('../contexts/LeagueContext', () => ({
  useLeague: () => mockLeague,
  useLeaguePath: () => (sub) => `/l/euchre249/${sub}`,
}));
vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal();
  const empty = () => vi.fn(() => Promise.resolve([]));
  return {
    ...actual,
    statsApi: {
      performers: vi.fn(() => Promise.resolve({ top: [], bottom: [] })),
      streaks: empty(), pointDiff: empty(), clutch: empty(), venueKings: empty(),
      eloLeaders: empty(), weatherPerformers: empty(), rivals: empty(),
      lonersEuchres: empty(),
    },
  };
});

const pl = (id, name) => ({ user_id: id, display_name: name, avatar_url: `/${id}.png` });
const TEAMS = [
  { key: '1-2', user_ids: [1, 2], players: [pl(1, 'Andrew'), pl(2, 'Mike')], gp: 6, loners: 3, euchres: 1 },
  { key: '3-4', user_ids: [3, 4], players: [pl(3, 'Sam'), pl(4, 'Jo')], gp: 5, loners: 1, euchres: 4 },
  { key: '1-5', user_ids: [1, 5], players: [pl(1, 'Andrew'), pl(5, 'Erin')], gp: 2, loners: 0, euchres: 0 },
];

const renderStats = () => render(<MemoryRouter><Stats /></MemoryRouter>);
const rowNames = () => screen.getAllByTestId('loners-euchres-row').map((r) => within(r).getByRole('link').textContent);

beforeEach(() => {
  mockLeague = { leagueId: 2, sport: 'euchre' };
  statsApi.lonersEuchres.mockReset();
  statsApi.lonersEuchres.mockResolvedValue(TEAMS);
});

describe('Stats: Loners & Euchres card', () => {
  test('ranks partnerships by loners, then by euchres when toggled', async () => {
    renderStats();
    expect(await screen.findByText('🐺 Loners & 🛡️ Euchres')).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByTestId('loners-euchres-row')).toHaveLength(2));
    // Teams with nothing logged are left off.
    expect(rowNames()).toEqual(['Andrew & Mike6 GP', 'Sam & Jo5 GP']);
    const first = screen.getAllByTestId('loners-euchres-row')[0];
    expect(within(first).getByLabelText('3 loners')).toBeInTheDocument();
    expect(within(first).getByLabelText('1 euchres')).toBeInTheDocument();
    expect(within(first).getByRole('link')).toHaveAttribute('href', '/l/euchre249/teams/1/2');

    fireEvent.click(screen.getByRole('button', { name: '🛡️ Euchres' }));
    expect(rowNames()).toEqual(['Sam & Jo5 GP', 'Andrew & Mike6 GP']);
    expect(statsApi.lonersEuchres).toHaveBeenCalledWith({ season: new Date().getFullYear() });
  });

  test('follows the season toggle', async () => {
    renderStats();
    await screen.findByText('🐺 Loners & 🛡️ Euchres');
    fireEvent.click(screen.getByRole('button', { name: 'All Time' }));
    await waitFor(() => expect(statsApi.lonersEuchres).toHaveBeenLastCalledWith({}));
  });

  test('says how to fill it when nothing is logged yet', async () => {
    statsApi.lonersEuchres.mockResolvedValue([TEAMS[2]]);
    renderStats();
    expect(await screen.findByText(/No loners or euchres logged yet/)).toBeInTheDocument();
  });

  test('not shown (or fetched) for other sports', async () => {
    mockLeague = { leagueId: 1, sport: 'cornhole' };
    renderStats();
    await screen.findByText('🏅 Player Rankings');
    expect(screen.queryByText('🐺 Loners & 🛡️ Euchres')).not.toBeInTheDocument();
    expect(statsApi.lonersEuchres).not.toHaveBeenCalled();
  });
});
