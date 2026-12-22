import React, { useState, useRef, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useLeaguePath } from '../contexts/LeagueContext';
import { pluralName } from '../lib/gameScoring';

/**
 * Horizontal scroller with a "more this way →" fade on its right edge. The
 * fade sits OUTSIDE the scrolling box so it stays on the visible edge; inside
 * it (the old ::after) it scrolled along with the table and left a dark,
 * hard-edged band across the middle columns. It hides when nothing is left
 * to the right: scrolled to the end, or the table fits.
 */
function ScrollFade({ className, children }) {
  const ref = useRef(null);
  const [moreRight, setMoreRight] = useState(false);
  const [scrollbar, setScrollbar] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const update = () => {
      setMoreRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
      // Keep the fade off a classic (non-overlay) scrollbar along the bottom.
      setScrollbar(Math.max(0, el.offsetHeight - el.clientHeight - el.clientTop * 2));
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    // The table's width changes with its rows (names, nicknames), not just the window.
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    if (ro) { ro.observe(el); if (el.firstElementChild) ro.observe(el.firstElementChild); }
    return () => {
      el.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      if (ro) ro.disconnect();
    };
  }, []);
  return (
    <div className="relative">
      <div ref={ref} className={`table-scroll-wrapper ${className || ''}`}>{children}</div>
      <div aria-hidden="true" data-testid="scroll-fade" data-visible={moreRight ? 'true' : 'false'}
        className="table-scroll-fade" style={{ bottom: scrollbar }} />
    </div>
  );
}

function Last5Dots({ last5 }) {
  const recent = [...last5].slice(0, 5).reverse(); // oldest → left, most recent → right
  const empty = Math.max(0, 5 - recent.length);
  return (
    <div className="flex gap-1" data-testid="last5-dots">
      {Array.from({ length: empty }).map((_, i) => (
        <div key={`empty-${i}`} className="w-3 h-3 rounded-full bg-white/20" />
      ))}
      {recent.map((result, i) => (
        <div
          key={i}
          className="w-3 h-3 rounded-full"
          style={{ background: result === 'W' ? 'var(--color-win)' : result === 'D' ? 'var(--color-draw)' : 'var(--color-loss)' }}
          title={result}
        />
      ))}
    </div>
  );
}

// Cutthroat is win/loss-only per player (no point margin / streak history), and
// adds runner-up (2nd) + last-place (3rd) finish counts instead.
const CUTTHROAT_COLS = [
  { key: 'rank', label: '#', width: '2rem' },
  { key: 'name', label: 'Player', width: 'auto' },
  { key: 'gp', label: 'GP' },
  { key: 'wins', label: '🏆 1st' },
  { key: 'runner_up', label: '🥈 2nd' },
  { key: 'last_place', label: '🥉 3rd' },
  { key: 'pts', label: 'Pts' },
  { key: 'win_pct', label: 'Win%' },
];

const FULL_COLS = [
  { key: 'rank', label: '#', width: '2rem' },
  { key: 'name', label: 'Player', width: 'auto' },
  { key: 'gp', label: 'GP' },
  { key: 'wins', label: 'W' },
  { key: 'losses', label: 'L' },
  { key: 'pts', label: 'Pts' },
  { key: 'win_pct', label: 'Win%' },
  { key: 'plus_minus', label: '+/-' },
  { key: 'streak', label: 'Streak' },
  { key: 'last5', label: 'Last 5' },
];

// Stored games' free-for-all: finishing places instead of a win/loss margin.
const FFA_COLS = [
  { key: 'rank', label: '#', width: '2rem' },
  { key: 'name', label: 'Player', width: 'auto' },
  { key: 'gp', label: 'GP' },
  { key: 'wins', label: '🥇 1st' },
  { key: 'seconds', label: '🥈 2nd' },
  { key: 'thirds', label: '🥉 3rd' },
  { key: 'pts', label: 'Pts' },
  { key: 'win_pct', label: 'Win%' },
  { key: 'avg_place', label: 'Avg place', lowFirst: true },
  { key: 'avg_score', label: 'Avg score' },
  { key: 'streak', label: 'Streak' },
  { key: 'last5', label: 'Last 5' },
];

/** A stored game's own columns (🦨), straight after Win%. */
const withSpecials = (cols, game) => cols.flatMap((c) => (c.key === 'win_pct'
  ? [c, ...game.specials.filter((s) => s.column).map((s) => ({
    key: `stat:${s.key}`, stat: s.key, label: s.emoji, title: `${pluralName(s.name)} given`,
  }))]
  : [c]));

/** A stored game's columns: a D column if draws can happen, nothing that needs scores if there are none. */
const colsFor = (game, type, named) => withSpecials(type === 'ffa' ? FFA_COLS : FULL_COLS, game)
  .filter((c) => game.scoreModel !== 'result' || !['plus_minus', 'avg_score'].includes(c.key))
  .flatMap((c) => (game.scoring.ties && c.key === (type === 'ffa' ? 'wins' : 'losses')
    ? [c, type === 'ffa' ? { key: 'draws', label: 'T-1st', title: 'Shared first' } : { key: 'draws', label: 'D', title: 'Draws' }]
    : [c]))
  .filter((c) => !named || !c.stat)
  .map((c) => (named && c.key === 'name' ? { ...c, label: 'Team' } : c));

const valueOf = (row, key) => (key.startsWith('stat:') ? row.stats?.[key.slice(5)] : row[key]) ?? 0;

const signed = (n) => (n > 0 ? `+${n}` : n);

/** Everything right of the name, by column. */
function Cell({ col, row }) {
  const base = 'px-3 py-2 tabular-nums';
  const value = valueOf(row, col.key);
  switch (col.key) {
    case 'wins': return <td className={`${base} text-green-300 font-semibold`}>{value}</td>;
    case 'losses':
    case 'last_place': return <td className={`${base} text-red-300`}>{value}</td>;
    case 'pts': return <td className={`${base} font-bold text-amber-300`}>{value}</td>;
    case 'win_pct': return <td className={base}>{value}%</td>;
    case 'plus_minus':
      return <td className={`${base} font-semibold`} style={{ color: value > 0 ? '#86efac' : value < 0 ? '#fca5a5' : undefined }}>{signed(value)}</td>;
    case 'streak': return <td className="px-3 py-2"><StreakBadge streak={row.streak} /></td>;
    case 'last5': return <td className="px-3 py-2"><Last5Dots last5={row.last5 || []} /></td>;
    default: return <td className={base} title={col.title}>{value}</td>;
  }
}

// showSkunks: euchre adds a 🦨 column (wins where the other team never scored).
// game: a stored game's config, for its places view and its own columns.
export default function StandingsTable({ data, type = '1v1', cutthroat = false, showSkunks = false, game = null }) {
  let COLS = FULL_COLS;
  if (cutthroat) COLS = CUTTHROAT_COLS;
  else if (game) COLS = colsFor(game, type, type === 'team' && game.team?.named);
  else if (showSkunks) {
    COLS = FULL_COLS.flatMap((c) => (c.key === 'plus_minus'
      ? [{ key: 'skunks', label: '🦨', title: 'Skunks: wins where the other team never scored' }, c]
      : [c]));
  }
  // Pair rows (2v2 partnerships) vs individual rows ('1v1', 'players', cutthroat).
  const isPairs = type === '2v2';
  const nameOf = (r) => (isPairs ? r.players?.map((p) => p.display_name).join(' & ') : r.team_id ? r.name : r.display_name) ?? '';
  const lp = useLeaguePath();
  const [sortKey, setSortKey] = useState('pts');
  const [sortDir, setSortDir] = useState('desc');

  // Reset sort when switching between 1v1 and 2v2 so stale state doesn't
  // cause a crash during the brief render with mismatched data type.
  React.useEffect(() => {
    setSortKey('pts');
    setSortDir('desc');
  }, [type]);

  const handleSort = (key) => {
    if (key === sortKey) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortKey(key); setSortDir(COLS.find((c) => c.key === key)?.lowFirst ? 'asc' : 'desc'); }
  };

  const sorted = [...data].sort((a, b) => {
    if (sortKey === 'name') {
      // Guard against mismatched data/type during the brief transitional render
      const [aName, bName] = [nameOf(a), nameOf(b)];
      return sortDir === 'asc' ? aName.localeCompare(bName) : bName.localeCompare(aName);
    }
    if (sortKey === 'streak') {
      const aVal = parseStreak(a.streak);
      const bVal = parseStreak(b.streak);
      return sortDir === 'asc' ? aVal - bVal : bVal - aVal;
    }
    const aVal = valueOf(a, sortKey);
    const bVal = valueOf(b, sortKey);
    return sortDir === 'asc' ? aVal - bVal : bVal - aVal;
  });

  return (
    <ScrollFade className="chalkboard">
      <table className={`w-full text-sm ${game && type === 'ffa' ? 'min-w-[900px]' : 'min-w-[640px]'}`}>
        <thead>
          <tr>
            {COLS.map((col) => (
              <th
                key={col.key}
                className="px-3 py-2 text-left cursor-pointer select-none hover:opacity-80"
                style={{ width: col.width }}
                onClick={() => col.key !== 'last5' && handleSort(col.key)}
              >
                {col.title ? <span role="img" aria-label={col.title}>{col.label}</span> : col.label}
                {sortKey === col.key && (
                  <span className="ml-1 opacity-60">{sortDir === 'asc' ? '↑' : '↓'}</span>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row, i) => {
            const isTopThree = i < 3;
            return (
              <tr
                key={row.team_id || row.user_id || row.key}
                className="border-t border-white/10 transition-colors"
                style={isTopThree ? { background: 'rgba(212,176,23,0.08)' } : undefined}
              >
                <td className="px-3 py-2 font-display text-lg opacity-70">{i + 1}</td>
                <td className="px-3 py-2">
                  {row.team_id ? (
                    <Link to={lp(`teams/${row.team_id}`)} state={{ from: 'standings' }} className="font-semibold hover:opacity-80">
                      {row.name}{i === 0 && ' 👑'}
                    </Link>
                  ) : !isPairs ? (
                    <Link
                      to={lp(`players/${row.user_id}`)}
                      className="flex items-center gap-2 hover:opacity-80"
                    >
                      <img
                        src={row.avatar_url}
                        alt={row.display_name}
                        className="w-7 h-7 rounded-full border border-white/30 object-cover"
                        onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${row.display_name}`; }}
                      />
                      <div>
                        <span className="font-semibold">{row.display_name}</span>
                        {row.nickname && (
                          <span className="ml-1 text-xs opacity-60">"{row.nickname}"</span>
                        )}
                      </div>
                      {isTopThree && i === 0 && <span>👑</span>}
                    </Link>
                  ) : (
                    // The whole pair opens the team's page, as a name opens a
                    // player's (each partner's profile is linked from there).
                    <Link
                      to={teamPath(lp, row)}
                      state={{ from: 'standings' }}
                      className="flex items-center gap-1 hover:opacity-80"
                    >
                      {row.players?.map((p, pi) => (
                        <React.Fragment key={p.user_id}>
                          {pi > 0 && <span className="opacity-50 text-xs mx-0.5">&</span>}
                          <span className="flex items-center gap-1">
                            <img
                              src={p.avatar_url}
                              alt={p.display_name}
                              className="w-6 h-6 rounded-full border border-white/30"
                              onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${p.display_name}`; }}
                            />
                            <span className="text-sm font-semibold">{p.display_name}</span>
                          </span>
                        </React.Fragment>
                      ))}
                    </Link>
                  )}
                </td>
                {COLS.slice(2).map((col) => <Cell key={col.key} col={col} row={row} />)}
              </tr>
            );
          })}
          {sorted.length === 0 && (
            <tr>
              <td colSpan={COLS.length} className="text-center py-8 opacity-50 font-ui">
                No standings data yet
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </ScrollFade>
  );
}

function StreakBadge({ streak }) {
  if (!streak) return null;
  const isWin = streak.startsWith('W');
  const count = parseInt(streak.slice(1)) || 0;
  const isPulsing = isWin && count >= 3;
  return (
    <span
      className={`inline-block px-2 py-0.5 rounded-full text-xs font-ui font-bold ${isPulsing ? 'streak-pulse' : ''}`}
      style={{ background: isWin ? 'var(--color-win)' : streak.startsWith('D') ? 'var(--color-draw)' : 'var(--color-loss)', color: 'white' }}
    >
      {streak}
    </span>
  );
}

/** League path of a pair row's team page; the ids go low → high, as the route expects. */
function teamPath(lp, row) {
  const ids = (row.user_ids || row.players?.map((p) => p.user_id) || []).slice().sort((a, b) => a - b);
  return lp(`teams/${ids[0]}/${ids[1]}`);
}

function parseStreak(streak) {
  if (!streak) return 0;
  const isWin = streak.startsWith('W');
  const count = parseInt(streak.slice(1)) || 0;
  return isWin ? count : streak.startsWith('D') ? 0 : -count;
}
