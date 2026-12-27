import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Odds from '../pages/Odds';
import { oddsApi } from '../api';

let mockSport;
vi.mock('../contexts/LeagueContext', () => ({ useLeague: () => ({ leagueId: 2, sport: mockSport }) }));
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal()),
  usersApi: { list: () => Promise.resolve([{ id: 1, display_name: 'Andrew', elo_rating: 1000 }, { id: 2, display_name: 'Turco', elo_rating: 1000 }]) },
  oddsApi: { calculate: vi.fn(() => Promise.resolve({ team1_pct: 50, team2_pct: 50, confidence: 'Low' })) },
}));

async function pickPlayers() {
  await screen.findAllByRole('option', { name: /Andrew/ });
  fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: '1' } });
  fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: '2' } });
}
const calculate = () => fireEvent.click(screen.getByRole('button', { name: /Calculate Odds/ }));

describe('Matchup Odds', () => {
  test('pool asks for odds in the chosen game, 8-ball first', async () => {
    mockSport = 'pool';
    render(<MemoryRouter><Odds /></MemoryRouter>);
    await pickPlayers();
    calculate();
    await waitFor(() => expect(oddsApi.calculate).toHaveBeenLastCalledWith({ type: '1v1', team1: [1], team2: [2], variant: 'eight_ball' }));
    await screen.findByTestId('odds-bar');
    fireEvent.click(screen.getByRole('button', { name: '9-Ball' }));
    expect(screen.queryByTestId('odds-bar')).not.toBeInTheDocument(); // the old game's odds go
    calculate();
    await waitFor(() => expect(oddsApi.calculate).toHaveBeenLastCalledWith(expect.objectContaining({ variant: 'nine_ball' })));
  });

  test('other sports have no game picker', async () => {
    mockSport = 'cornhole';
    render(<MemoryRouter><Odds /></MemoryRouter>);
    await pickPlayers();
    expect(screen.queryByRole('button', { name: '8-Ball' })).not.toBeInTheDocument();
    calculate();
    await waitFor(() => expect(oddsApi.calculate).toHaveBeenLastCalledWith({ type: '1v1', team1: [1], team2: [2] }));
  });
});
