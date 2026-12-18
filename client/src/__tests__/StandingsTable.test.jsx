import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import StandingsTable from '../components/StandingsTable';

const mockData = [
  {
    user_id: 1,
    display_name: 'Alice',
    nickname: 'Ace',
    avatar_url: 'https://example.com/a.svg',
    elo_rating: 1100,
    gp: 10,
    wins: 7,
    losses: 3,
    pts: 14,
    win_pct: 70.0,
    plus_minus: 45,
    streak: 'W2',
    last5: ['W', 'W', 'L', 'W', 'L'],
  },
  {
    user_id: 2,
    display_name: 'Bob',
    nickname: 'Big B',
    avatar_url: 'https://example.com/b.svg',
    elo_rating: 950,
    gp: 8,
    wins: 3,
    losses: 5,
    pts: 6,
    win_pct: 37.5,
    plus_minus: -20,
    streak: 'L1',
    last5: ['L', 'W', 'L', 'L', 'W'],
  },
];

function renderTable(data = mockData) {
  return render(
    <MemoryRouter>
      <StandingsTable data={data} type="1v1" />
    </MemoryRouter>
  );
}

describe('StandingsTable', () => {
  test('renders correct columns', () => {
    renderTable();
    expect(screen.getByText('#')).toBeInTheDocument();
    expect(screen.getByText('Player')).toBeInTheDocument();
    expect(screen.getByText('GP')).toBeInTheDocument();
    expect(screen.getByText('W')).toBeInTheDocument();
    expect(screen.getByText('L')).toBeInTheDocument();
    expect(screen.getByText('Pts')).toBeInTheDocument();
    expect(screen.getByText('Win%')).toBeInTheDocument();
    expect(screen.getByText('+/-')).toBeInTheDocument();
    expect(screen.getByText('Streak')).toBeInTheDocument();
    expect(screen.getByText('Last 5')).toBeInTheDocument();
  });

  test('renders player names', () => {
    renderTable();
    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(screen.getByText('Bob')).toBeInTheDocument();
  });

  test('sorting by Win% reorders rows', () => {
    renderTable();
    const winPctHeader = screen.getByText('Win%');
    // Default sort is by pts desc (Alice first)
    let rows = screen.getAllByRole('row');
    expect(rows[1]).toHaveTextContent('Alice');

    // First click on Win% sorts desc — Alice (70%) still first
    fireEvent.click(winPctHeader);
    rows = screen.getAllByRole('row');
    expect(rows[1]).toHaveTextContent('Alice');

    // Second click toggles to asc — Bob (37.5%) moves to top
    fireEvent.click(winPctHeader);
    rows = screen.getAllByRole('row');
    expect(rows[1]).toHaveTextContent('Bob');
  });

  test('Last 5 dots render with correct count', () => {
    renderTable();
    const dotContainers = screen.getAllByTestId('last5-dots');
    expect(dotContainers).toHaveLength(2);
    // Alice has 5 results in last5
    const aliceDots = dotContainers[0].querySelectorAll('div');
    expect(aliceDots).toHaveLength(5);
  });

  test('renders empty state when no data', () => {
    renderTable([]);
    expect(screen.getByText(/No standings data yet/i)).toBeInTheDocument();
  });
});

describe('StandingsTable scroll fade', () => {
  // jsdom has no layout, so give the scroller the sizes a phone would.
  const layout = (el, { scrollWidth, clientWidth, scrollLeft = 0 }) => {
    Object.defineProperty(el, 'scrollWidth', { configurable: true, value: scrollWidth });
    Object.defineProperty(el, 'clientWidth', { configurable: true, value: clientWidth });
    el.scrollLeft = scrollLeft;
  };

  test('the fade sits outside the scrolling box, so it can’t scroll into the middle of the table', () => {
    renderTable();
    const fade = screen.getByTestId('scroll-fade');
    const scroller = screen.getByRole('table').parentElement;
    expect(scroller).toHaveClass('table-scroll-wrapper');
    expect(scroller.contains(fade)).toBe(false);
    expect(fade.parentElement).toBe(scroller.parentElement);
  });

  test('shows while more columns are off to the right; hides at the end or when the table fits', () => {
    renderTable();
    const fade = screen.getByTestId('scroll-fade');
    const scroller = screen.getByRole('table').parentElement;

    layout(scroller, { scrollWidth: 660, clientWidth: 380 });
    fireEvent.scroll(scroller);
    expect(fade).toHaveAttribute('data-visible', 'true');

    layout(scroller, { scrollWidth: 660, clientWidth: 380, scrollLeft: 280 });
    fireEvent.scroll(scroller);
    expect(fade).toHaveAttribute('data-visible', 'false');

    layout(scroller, { scrollWidth: 660, clientWidth: 380, scrollLeft: 120 });
    fireEvent.scroll(scroller);
    expect(fade).toHaveAttribute('data-visible', 'true');

    // A wide window: everything fits, so no fade over the last column.
    layout(scroller, { scrollWidth: 1000, clientWidth: 1000 });
    fireEvent(window, new Event('resize'));
    expect(fade).toHaveAttribute('data-visible', 'false');
  });
});

describe('StandingsTable doubles rows', () => {
  const pl = (id, name) => ({ user_id: id, display_name: name, avatar_url: `/${id}.png` });
  const pairs = [
    // Players listed high id first: the link still goes low → high.
    { key: '2-7', user_ids: [2, 7], players: [pl(7, 'Mike'), pl(2, 'Andrew')], gp: 4, wins: 3, losses: 1, pts: 6, win_pct: 75, plus_minus: 9, streak: 'W2', last5: ['W', 'W'] },
    { key: '3-4', user_ids: [3, 4], players: [pl(3, 'Sam'), pl(4, 'Jo')], gp: 4, wins: 1, losses: 3, pts: 2, win_pct: 25, plus_minus: -9, streak: 'L1', last5: ['L'] },
  ];

  test('each team is one link to its team page', () => {
    render(
      <MemoryRouter>
        <StandingsTable data={pairs} type="2v2" />
      </MemoryRouter>
    );
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute('href', '/teams/2/7');
    expect(links[0]).toHaveTextContent('Mike&Andrew');
    expect(links[1]).toHaveAttribute('href', '/teams/3/4');
  });

  test('falls back to the players when the row has no user_ids', () => {
    const [{ user_ids, ...row }] = pairs;
    render(
      <MemoryRouter>
        <StandingsTable data={[row]} type="2v2" />
      </MemoryRouter>
    );
    expect(screen.getByRole('link')).toHaveAttribute('href', '/teams/2/7');
  });
});
