import React, { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { validateEuchreResult, gameFlourish, lonerChip, euchreChip, HOUSE_RULES } from '../lib/euchre';
import EuchreScoreEntry, { EMPTY_EUCHRE, euchreScores, euchreEntryError } from '../components/EuchreScoreEntry';
import GameCard from '../components/GameCard';
import StandingsTable from '../components/StandingsTable';
import { SPORTS, standingsViews, formatLabel } from '../sports';

let mockLeague = { sport: 'euchre', raceToTarget: null };
vi.mock('../contexts/LeagueContext', () => ({
  useLeague: () => mockLeague,
  useLeaguePath: () => (sub) => `/${sub}`,
}));
beforeEach(() => { mockLeague = { sport: 'euchre', raceToTarget: null }; });

describe('euchre registry + rules (client mirror)', () => {
  test('partners only, Players + Partnerships, crimson', () => {
    expect(SPORTS.euchre.formats).toEqual(['2v2']);
    expect(standingsViews('euchre')).toEqual(['players', '2v2']);
    expect(formatLabel('euchre', '2v2')).toBe('Partnerships');
    expect(SPORTS.euchre.accent.primary).toBe('#8E1B2C');
    expect(SPORTS.euchre.chrome.favicon).toBe('/favicon-euchre.svg');
    expect(SPORTS.euchre.icons.games).toBe('♠️');
  });

  test('matches the server rules', () => {
    expect(validateEuchreResult({ t1Score: 10, t2Score: 6 })).toBeNull();
    expect(validateEuchreResult({ t1Score: 13, t2Score: 9 })).toBeNull();
    expect(validateEuchreResult({ t1Score: 9, t2Score: 8 })).toMatch(/must reach 10/);
    expect(validateEuchreResult({ t1Score: 14, t2Score: 3 })).toMatch(/above 13/);
    expect(validateEuchreResult({ t1Score: 11, t2Score: 10 })).toMatch(/9 or fewer/);
    expect(validateEuchreResult({ t1Score: 10, t2Score: 5, t2Euchres: 3 }, { team2: 'Sam & Jo' })).toMatch(/^Sam & Jo: 0 loners and 3 euchres/);
  });

  test('flourish + chip text', () => {
    expect(gameFlourish(10, 0, 'Sam & Jo')).toBe("🦨 Skunk! Sam & Jo didn't score");
    expect(gameFlourish(10, 9, 'x')).toBe('😬 Nail-biter');
    expect(gameFlourish(10, 6, 'x')).toBeNull();
    expect(lonerChip(1)).toBe('🐺 Loner');
    expect(lonerChip(2)).toBe('🐺 Loner ×2');
    expect(euchreChip(1)).toBe('🛡️ Euchred them');
    expect(euchreChip(0)).toBeNull();
    expect(HOUSE_RULES.map((r) => r.key)).toEqual(['stick_the_dealer', 'farmers_hand', 'defending_alone', 'canadian_loner']);
  });
});

function Harness({ onValue }) {
  const [v, setV] = useState(EMPTY_EUCHRE);
  onValue(v);
  return <EuchreScoreEntry team1Name="Andrew & Mike" team2Name="Sam & Jo" value={v} onChange={setV} />;
}

describe('EuchreScoreEntry', () => {
  test('pick the winner, step the losers’ points, see a skunk then a result', () => {
    let latest;
    render(<Harness onValue={(v) => { latest = v; }} />);
    expect(euchreEntryError(latest, {})).toMatch(/Pick the winning team/);

    fireEvent.click(screen.getByRole('button', { name: /Andrew & Mike/ }));
    // Default: winners 10, losers 0 → a skunk.
    expect(euchreScores(latest)).toEqual({ t1Score: 10, t2Score: 0 });
    expect(screen.getByText("🦨 Skunk! Sam & Jo didn't score")).toBeInTheDocument();

    for (let i = 0; i < 6; i++) fireEvent.click(screen.getByLabelText("Increase losing team's points"));
    expect(euchreScores(latest)).toEqual({ t1Score: 10, t2Score: 6 });
    expect(screen.queryByText(/Skunk/)).not.toBeInTheDocument();
    expect(euchreEntryError(latest, {})).toBeNull();

    // Losing points stop at 9; the winning score can't go below 10.
    for (let i = 0; i < 10; i++) fireEvent.click(screen.getByLabelText("Increase losing team's points"));
    expect(latest.loserPoints).toBe(9);
    expect(screen.getByLabelText('Decrease winning score')).toBeDisabled();
    expect(screen.getByText('😬 Nail-biter')).toBeInTheDocument();
  });

  test('optional loners / euchres, with a friendly error when they don’t add up', () => {
    let latest;
    render(<Harness onValue={(v) => { latest = v; }} />);
    fireEvent.click(screen.getByRole('button', { name: /Sam & Jo/ })); // Sam & Jo win, Andrew & Mike on 0
    fireEvent.click(screen.getByText('+ Add loners & euchres (optional)'));
    fireEvent.click(screen.getByLabelText('Increase Andrew & Mike euchres'));
    expect(latest.t1Euchres).toBe(1);
    expect(screen.getByRole('alert')).toHaveTextContent('Andrew & Mike: 0 loners and 1 euchre are worth at least 2 points, but they finished on 0');
    fireEvent.click(screen.getByLabelText('Increase Sam & Jo loners'));
    fireEvent.click(screen.getByLabelText('Decrease Andrew & Mike euchres'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(latest.t2Loners).toBe(1);
  });
});

const euchreGame = (s1, s2, c = {}) => ({
  id: 7,
  game_type: '2v2',
  played_at: '2026-12-08T20:00:00Z',
  season: 2026,
  participants: [
    { user_id: 1, team: 1, score: s1, is_winner: s1 > s2 ? 1 : 0, loners: c.l1 ?? 0, euchres: c.e1 ?? 0, display_name: 'Andrew', avatar_url: 'a' },
    { user_id: 2, team: 1, score: s1, is_winner: s1 > s2 ? 1 : 0, loners: c.l1 ?? 0, euchres: c.e1 ?? 0, display_name: 'Mike', avatar_url: 'b' },
    { user_id: 3, team: 2, score: s2, is_winner: s2 > s1 ? 1 : 0, loners: c.l2 ?? 0, euchres: c.e2 ?? 0, display_name: 'Sam', avatar_url: 'c' },
    { user_id: 4, team: 2, score: s2, is_winner: s2 > s1 ? 1 : 0, loners: c.l2 ?? 0, euchres: c.e2 ?? 0, display_name: 'Jo', avatar_url: 'd' },
  ],
});

describe('GameCard (euchre)', () => {
  test('a 10–0 shows the skunk line and no 2V2 badge', () => {
    render(<MemoryRouter><GameCard game={euchreGame(10, 0)} /></MemoryRouter>);
    expect(screen.getByText("🦨 Skunk! Sam & Jo didn't score")).toBeInTheDocument();
    expect(screen.queryByText('2V2')).not.toBeInTheDocument();
    expect(screen.getByText('10')).toBeInTheDocument();
    expect(screen.getByText('0')).toBeInTheDocument();
  });

  test('loner + euchre chips sit with the team that earned them; 10–9 is a nail-biter', () => {
    render(<MemoryRouter><GameCard game={euchreGame(9, 10, { l1: 1, e2: 2 })} /></MemoryRouter>);
    expect(screen.getByText('🐺 Loner')).toBeInTheDocument();
    expect(screen.getByText('🛡️ Euchred them ×2')).toBeInTheDocument();
    expect(screen.getByText('😬 Nail-biter')).toBeInTheDocument();
    // The loner chip is on Andrew & Mike's row.
    expect(screen.getByText('🐺 Loner').closest('.flex.items-center').textContent).toContain('Andrew & Mike');
  });

  test('cornhole cards get none of this', () => {
    mockLeague = { sport: 'cornhole', raceToTarget: null };
    render(<MemoryRouter><GameCard game={euchreGame(21, 0, { l1: 2 })} /></MemoryRouter>);
    expect(screen.queryByText(/Skunk/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Loner/)).not.toBeInTheDocument();
    expect(screen.getByText('2V2')).toBeInTheDocument();
  });
});

describe('StandingsTable skunk column', () => {
  const row = { user_id: 1, display_name: 'Andrew', avatar_url: 'a', gp: 3, wins: 3, losses: 0, pts: 6, win_pct: 100, plus_minus: 21, streak: 'W3', last5: ['W', 'W', 'W'], skunks: 2 };
  test('shows 🦨 counts when asked', () => {
    render(<MemoryRouter><StandingsTable data={[row]} type="players" showSkunks /></MemoryRouter>);
    expect(screen.getByText('🦨')).toBeInTheDocument();
    expect(screen.getByTitle(/Skunks/)).toHaveTextContent('2');
  });
  test('hidden otherwise', () => {
    render(<MemoryRouter><StandingsTable data={[row]} type="players" /></MemoryRouter>);
    expect(screen.queryByText('🦨')).not.toBeInTheDocument();
  });
});
