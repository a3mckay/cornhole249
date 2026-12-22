import React from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { leaguePath } from '../contexts/LeagueContext';
import { useAuth } from '../hooks/useAuth';
import { getSport, useStoredSports } from '../sports';

// Line-drawn sport icons for the bar, in the same style as the tab icons
// below so they follow its colours (cream idle, gold active). An emoji keeps
// its own colours — a black ♠️ vanished on euchre's dark oxblood bar.
const SPORT_TAB_SVGS = {
  spade: (
    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} strokeLinejoin="round">
      <path d="M12 3C9.5 6.2 5 8.9 5 12.6C5 14.9 6.8 16.6 8.9 16.6C10.1 16.6 11.1 16.1 11.8 15.3L10.6 21H13.4L12.2 15.3C12.9 16.1 13.9 16.6 15.1 16.6C17.2 16.6 19 14.9 19 12.6C19 8.9 14.5 6.2 12 3Z" />
    </svg>
  ),
};

const TAB_DEFS = [
  {
    key: 'games',
    label: 'Games',
    icon: (
      <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <circle cx="9" cy="12" r="2.5" />
      </svg>
    ),
  },
  {
    key: 'standings',
    label: 'Standings',
    icon: (
      <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M3 17h4v4H3zM10 11h4v10h-4zM17 7h4v14h-4z" />
      </svg>
    ),
  },
  {
    key: 'stats',
    label: 'Stats',
    icon: (
      <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
      </svg>
    ),
  },
  {
    key: 'trash-talk',
    label: 'Trash 🍺',
    icon: (
      <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M8 10h.01M12 10h.01M16 10h.01M21 12c0 4.418-4.03 8-9 8a9.86 9.86 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
      </svg>
    ),
  },
];

export default function BottomNav() {
  const { pathname } = useLocation();
  const { leagues } = useAuth();
  useStoredSports(); // a stored game's icon arrives after the first render

  // BottomNav renders globally — OUTSIDE the per-route LeagueProvider — so
  // useLeague() would always hand back the default cornhole249 context, sending
  // every tab back to cornhole regardless of which league you're in. Derive the
  // current league from the URL instead (same approach as Navbar): /l/:slug/*
  // is a non-cornhole league; anything else is cornhole249.
  const currentSlug = pathname.match(/^\/l\/([^/]+)/)?.[1] ?? 'cornhole249';
  const currentLeague = (leagues || []).find((l) => l.slug === currentSlug);
  const sport = currentLeague?.sport || 'cornhole';

  // The bottom nav is LEAGUE-scoped (Games/Standings/Stats/Trash all live inside
  // a league). The House hub sits above any league, so the nav makes no sense
  // there — hide it. House renders at /house* and, for multi-sport users, at "/"
  // (mirrors RootRoute's sportCount>=2 rule; single-sport users keep Home + nav).
  const sportCount = new Set((leagues || []).map((l) => l.sport || 'cornhole')).size;
  const onHouse = pathname.startsWith('/house') || (pathname === '/' && sportCount >= 2);
  if (onHouse) return null;
  // Per-sport icon overrides (registry). Today only the Games tab swaps: pool
  // shows the 🎱 emoji, euchre a line-drawn spade ({ svg: 'spade' }) that takes
  // the bar's colours. Falls back to the built-in cornhole-board icon.
  const sportIcons = getSport(sport).icons || {};
  const overrideIcon = (override) => {
    if (override && typeof override === 'object' && SPORT_TAB_SVGS[override.svg]) return SPORT_TAB_SVGS[override.svg];
    if (typeof override === 'string') return <span className="text-xl leading-none" aria-hidden="true">{override}</span>;
    return null;
  };
  const tab = (t) => {
    const icon = overrideIcon(sportIcons[t.key]);
    return { ...t, to: leaguePath(currentSlug, t.key), icon: icon || t.icon };
  };
  // Games/Standings flank the left; Stats/Trash the right; Home sits raised in
  // the middle (a FAB-style tab) and returns to the league home screen.
  const left = [tab(TAB_DEFS[0]), tab(TAB_DEFS[1])];
  const right = [tab(TAB_DEFS[2]), tab(TAB_DEFS[3])];

  const renderTab = (t) => (
    <NavLink
      key={t.key}
      to={t.to}
      className={({ isActive }) =>
        `flex-1 flex flex-col items-center justify-center py-2 gap-0.5 text-xs font-ui font-semibold transition-colors ${
          isActive ? 'text-white' : 'text-amber-100/50 hover:text-amber-100/80'
        }`
      }
    >
      {({ isActive }) => (
        <>
          <span style={{ color: isActive ? 'var(--color-secondary)' : undefined }}>{t.icon}</span>
          <span style={{ fontSize: '10px' }}>{t.label}</span>
        </>
      )}
    </NavLink>
  );

  return (
    <nav
      className="lg:hidden fixed bottom-0 left-0 right-0 z-40 flex items-end border-t"
      style={{
        backgroundColor: 'var(--color-navbar)',
        borderColor: 'rgba(255,255,255,0.1)',
        paddingBottom: 'env(safe-area-inset-bottom)',
      }}
    >
      {left.map(renderTab)}

      {/* Raised center Home button — returns to the current league's home screen. */}
      <NavLink to={leaguePath(currentSlug, 'home')} className="flex-1 flex flex-col items-center justify-end pb-1.5" aria-label="Home">
        {({ isActive }) => (
          <>
            <span
              className="flex items-center justify-center rounded-full shadow-lg transition-transform"
              style={{
                width: 54, height: 54, marginTop: -22, marginBottom: 3,
                background: isActive ? 'var(--color-secondary)' : 'var(--color-primary)',
                color: '#fff', border: '4px solid var(--color-navbar)',
              }}
            >
              <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.9}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 11.5l9-8 9 8M5.5 9.5V20a1 1 0 001 1H10v-5.5h4V21h3.5a1 1 0 001-1V9.5" />
              </svg>
            </span>
            <span className="font-ui font-semibold" style={{ fontSize: '10px', color: isActive ? 'var(--color-secondary)' : 'rgba(255,243,199,0.7)' }}>Home</span>
          </>
        )}
      </NavLink>

      {right.map(renderTab)}
    </nav>
  );
}
