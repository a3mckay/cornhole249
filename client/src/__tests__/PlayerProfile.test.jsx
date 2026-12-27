import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import PlayerProfile from '../pages/PlayerProfile';
import { usersApi, standingsApi } from '../api';

vi.mock('../contexts/LeagueContext', () => ({
  useLeague: () => ({ sport: 'pool', slug: 'pool249', leagueName: 'Pool249' }),
  useLeaguePath: () => (sub) => `/l/pool249/${sub}`,
}));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: null, setUser: () => {}, loading: false }) }));
vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal();
  const none = () => Promise.resolve([]);
  return {
    ...actual,
    usersApi: { get: vi.fn(), list: none },
    standingsApi: { history: vi.fn() },
    achievementsApi: { forUser: none },
    statsApi: { weather: none, venue: none, h2h: none },
    gamesApi: { list: () => Promise.resolve({ games: [] }) },
  };
});
// Recharts needs real layout; show how many games the chart was given.
vi.mock('recharts', () => {
  const Stub = ({ children }) => <div>{children}</div>;
  const LineChart = ({ data }) => <div data-testid="win-chart">{data.length} games</div>;
  return { LineChart, Line: Stub, XAxis: Stub, YAxis: Stub, Tooltip: Stub, ResponsiveContainer: Stub, BarChart: Stub, Bar: Stub, Cell: Stub };
});

const GAMES = { all: 35, '1v1': 6, '2v2': 24, cutthroat: 5 };
const key = (params) => params?.type || 'all';
const profile = (params) => ({
  id: 1, display_name: 'Turco', elo_rating: 983, seasons: [],
  career: { gp: GAMES[key(params)], wins: GAMES[key(params)], losses: 0, best_streak: 1, worst_streak: 0, plus_minus: 0 },
});
const history = (params) => Array.from({ length: GAMES[key(params)] }, (_, i) => ({ game_number: i + 1, cumulative_win_pct: 100 }));

const renderPage = () => render(
  <MemoryRouter initialEntries={['/l/pool249/players/1']}>
    <Routes><Route path="/l/pool249/players/:id" element={<PlayerProfile />} /></Routes>
  </MemoryRouter>
);
const pick = (label) => fireEvent.click(screen.getByRole('button', { name: label }));

beforeEach(() => {
  usersApi.get.mockReset().mockImplementation((id, params) => Promise.resolve(profile(params)));
  standingsApi.history.mockReset().mockImplementation((id, params) => Promise.resolve(history(params)));
});

describe('PlayerProfile win% chart', () => {
  test('follows the All / Singles / Doubles / Cutthroat toggle', async () => {
    renderPage();
    expect(await screen.findByTestId('win-chart')).toHaveTextContent('35 games');
    pick('Doubles');
    await waitFor(() => expect(screen.getByTestId('win-chart')).toHaveTextContent('24 games'));
    pick('Singles');
    await waitFor(() => expect(screen.getByTestId('win-chart')).toHaveTextContent(/^6 games/));
    expect(screen.getByText(/\+\/-/)).toBeInTheDocument();
    pick('Cutthroat');
    await waitFor(() => expect(screen.getByTestId('win-chart')).toHaveTextContent(/^5 games/));
    expect(screen.queryByText(/\+\/-/)).not.toBeInTheDocument(); // win/loss only
    pick('All');
    await waitFor(() => expect(screen.getByTestId('win-chart')).toHaveTextContent('35 games'));
  });

  test('a slow reply for an earlier choice does not replace the current one', async () => {
    renderPage();
    await screen.findByTestId('win-chart');
    let finishDoubles;
    standingsApi.history.mockImplementationOnce((id, params) => new Promise((resolve) => { finishDoubles = () => resolve(history(params)); }));
    pick('Doubles');
    pick('Singles');
    await waitFor(() => expect(screen.getByTestId('win-chart')).toHaveTextContent(/^6 games/));
    await act(async () => finishDoubles());
    expect(screen.getByTestId('win-chart')).toHaveTextContent(/^6 games/);
  });

  test('the profile still loads when the chart data fails', async () => {
    standingsApi.history.mockRejectedValue(new Error('nope'));
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Turco' })).toBeInTheDocument();
    expect(screen.queryByTestId('win-chart')).not.toBeInTheDocument();
  });
});
