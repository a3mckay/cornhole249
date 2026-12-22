import React, { useState, useEffect } from 'react';
import { useParams, Link } from 'react-router-dom';
import { houseApi } from '../api';
import { useAuth } from '../hooks/useAuth';
import { leaguePath } from '../contexts/LeagueContext';
import { getSport, DEFAULT_SPORT, useStoredSports } from '../sports';

// Cross-sport "house" landing. /house/:ownerId = all leagues that user owns;
// your own /house = every league you belong to. Aggregated across every sport.
// Rankings are built on each player's PERCENTILE within a sport (ELO isn't
// comparable across sports), then averaged — so a future ping-pong/crokinole league flows in automatically.
//
// Sport-agnostic by design: this page renders whatever sports the API reports
// in `data.sports`; adding a sport needs zero changes here.

// Emoji + name come from the live sport registry (no hardcoded per-sport map).
function sportEmoji(s) {
  return getSport(s).emoji;
}
function sportLabel(s) {
  return `${sportEmoji(s)} ${getSport(s).displayName}`;
}

// Identity heuristic: the real name (display_name) always leads — we never show
// a bare nickname as someone's identity. The nickname rides along as a small
// secondary label (<Nick>), matching GameCard/StandingsTable. Nickname-only
// falls back to display_name; display_name is required so this is rare.
function playerName(p) {
  return p?.display_name || p?.nickname || `Player ${p?.user_id}`;
}

function Nick({ p }) {
  if (!p?.nickname || !p?.display_name) return null;
  return <span className="ml-1 text-xs opacity-60" style={{ color: 'var(--color-text-secondary)' }}>"{p.nickname}"</span>;
}

// "Enter that league" target → the league's Home screen. Uses the dedicated
// `home` route (/home for cornhole249, /l/:slug/home otherwise) which renders
// Home.jsx directly — so it no longer loops back to this House hub the way a
// bare "/" would for multi-sport users.
function enterLeague(slug) {
  return leaguePath(slug, 'home');
}

// Front-door tiles: the viewer's own leagues, grouped into sport sections.
// This is what makes House a hub (pick a sport → enter that league) rather than
// a stats-only page. Sourced from the live client sport registry for emoji/name.
function NewLeagueButton() {
  return (
    <Link to="/leagues/new" className="btn btn-primary text-sm whitespace-nowrap flex-shrink-0">
      + New league
    </Link>
  );
}

function LeagueTiles({ leagues }) {
  // No leagues yet → a clear first step instead of nothing.
  if (!leagues?.length) {
    return (
      <div className="card mb-8 text-center py-8">
        <div className="text-4xl mb-2" aria-hidden="true">🏆</div>
        <h2 className="font-display text-2xl mb-1" style={{ color: 'var(--color-text-primary)' }}>Start your first league</h2>
        <p className="font-ui text-sm mb-4" style={{ color: 'var(--color-text-secondary)' }}>
          Pick a sport, name it, and invite your crew.
        </p>
        <Link to="/leagues/new" className="btn btn-primary">+ Create a league</Link>
      </div>
    );
  }
  const bySport = leagues.reduce((acc, l) => {
    const key = l.sport || DEFAULT_SPORT;
    (acc[key] ||= []).push(l);
    return acc;
  }, {});
  const sportKeys = Object.keys(bySport).sort();

  return (
    <div className="mb-8">
      {/* Creating a league lives right here — it used to be buried in menus. */}
      <div className="flex items-start justify-between gap-3 mb-4">
        <div>
          <h2 className="font-display text-2xl mb-1" style={{ color: 'var(--color-primary)' }}>Your Leagues</h2>
          <p className="font-ui text-sm" style={{ color: 'var(--color-text-secondary)' }}>Pick a sport to jump in.</p>
        </div>
        <NewLeagueButton />
      </div>
      <div className="space-y-4">
        {sportKeys.map((sportKey) => (
          <div key={sportKey}>
            <div className="flex items-center gap-1.5 mb-2 font-ui text-xs font-semibold uppercase tracking-wider"
              style={{ color: 'var(--color-text-secondary)' }}>
              <span aria-hidden="true">{getSport(sportKey).emoji}</span>
              {getSport(sportKey).displayName}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {bySport[sportKey].map((l) => (
                <Link key={l.id} to={enterLeague(l.slug)}
                  className="card flex flex-col items-center justify-center text-center py-5 hover:shadow-card-hover transition-shadow">
                  <span className="text-3xl mb-1" aria-hidden="true">{getSport(sportKey).emoji}</span>
                  <span className="font-ui font-semibold text-sm" style={{ color: 'var(--color-text-primary)' }}>{l.name}</span>
                </Link>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Board({ title, blurb, children }) {
  return (
    <div className="card mb-6">
      <h2 className="font-display text-2xl mb-1" style={{ color: 'var(--color-primary)' }}>{title}</h2>
      {blurb && <p className="font-ui text-sm mb-4" style={{ color: 'var(--color-text-secondary)' }}>{blurb}</p>}
      {children}
    </div>
  );
}

export default function House() {
  const { ownerId: ownerIdParam } = useParams();
  const { user, leagues, refreshLeagues } = useAuth();
  const ownerId = ownerIdParam || user?.id;
  // Tiles are the viewer's personal front door — only show on your own house.
  const isOwnHouse = !ownerIdParam || String(ownerIdParam) === String(user?.id);
  const tiles = isOwnHouse ? <LeagueTiles leagues={leagues} /> : null;

  // Leagues someone else added you to (admin add, approved join request) since
  // the app loaded aren't in the cached list yet — refresh it on every visit.
  // Effect below keys on the league ids, so an unchanged list doesn't refetch.
  useEffect(() => {
    if (isOwnHouse && user) refreshLeagues().catch(() => {});
  }, [isOwnHouse, user?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const leagueKey = (leagues || []).map((l) => l.id).sort((a, b) => a - b).join(',');

  useStoredSports(); // names and icons of stored games load separately
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!ownerId) { setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    // Your own house covers every league you're in (owned or not) — a plain
    // member owns nothing, so the owner-keyed endpoint would be empty for them.
    // Re-run when the league list changes so a newly joined league shows up.
    (isOwnHouse ? houseApi.mine() : houseApi.overview(ownerId))
      .then((d) => { if (!cancelled) { setData(d); setError(null); } })
      .catch((e) => { if (!cancelled) setError(e.response?.data?.error || 'Could not load house stats'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [ownerId, isOwnHouse, leagueKey]);

  if (!ownerId) {
    return <div className="max-w-3xl mx-auto card text-center font-ui">Sign in to see your house standings.</div>;
  }
  // `!data` too: on a fresh load of /house the user arrives after the first
  // render, so there's one render with an owner but no fetch started yet —
  // destructuring null data there blanked the whole page.
  if (loading || (!data && !error)) {
    return <div className="max-w-3xl mx-auto card text-center font-ui" style={{ color: 'var(--color-text-secondary)' }}>Loading house…</div>;
  }
  if (error) {
    return <div className="max-w-3xl mx-auto card text-center font-ui" style={{ color: 'var(--color-text-secondary)' }}>{error}</div>;
  }

  const { owner, sports = [], rankings = [], best_at_everything = [], jack_of_all_trades = [], signature_sport = [] } = data;

  if (!sports.length) {
    return (
      <div className="max-w-3xl mx-auto">
        <h1 className="font-display text-4xl mb-4" style={{ color: 'var(--color-text-primary)' }}>🏠 {playerName(owner)}'s House</h1>
        {tiles}
        <div className="card text-center font-ui" style={{ color: 'var(--color-text-secondary)' }}>
          No games logged across this house's leagues yet. Cross-sport boards appear once games are played.
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto">
      <h1 className="font-display text-4xl mb-1" style={{ color: 'var(--color-text-primary)' }}>🏠 {playerName(owner)}'s House</h1>
      <p className="font-ui mb-6" style={{ color: 'var(--color-text-secondary)' }}>
        Combined standings across {sports.length} sport{sports.length === 1 ? '' : 's'}:{' '}
        {sports.map(sportLabel).join(' · ')}. Ranked by average win % across the sports each player plays.
      </p>

      {tiles}

      {/* House rankings */}
      <Board title="House Rankings" blurb="Average win % across every sport a player plays.">
        <div className="space-y-1">
          {rankings.map((r) => (
            <div key={r.user_id} className="flex items-center justify-between py-2 px-3 rounded-lg font-ui"
              style={{ background: 'var(--color-surface)' }}>
              <div className="flex items-center gap-3">
                <span className="font-display text-lg w-6 text-center" style={{ color: 'var(--color-primary)' }}>{r.rank}</span>
                <span style={{ color: 'var(--color-text-primary)' }}>{playerName(r)}<Nick p={r} /></span>
                <span className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                  {Object.entries(r.per_sport || {}).map(([s, p]) => `${sportEmoji(s)} ${p}%`).join('  ')}
                </span>
              </div>
              <span className="font-display text-lg" style={{ color: 'var(--color-text-primary)' }}>{r.avg_win_pct}%</span>
            </div>
          ))}
        </div>
      </Board>

      {/* Best at everything — only meaningful for ≥2-sport players */}
      {best_at_everything.length > 0 && (
        <Board title="🏆 Best at Everything" blurb="No weak spots — ranked by win % in each player's weakest sport.">
          <ol className="space-y-1 font-ui">
            {best_at_everything.map((r, i) => (
              <li key={r.user_id} className="flex items-center justify-between py-1.5 px-3 rounded-lg" style={{ background: 'var(--color-surface)' }}>
                <span style={{ color: 'var(--color-text-primary)' }}>{i + 1}. {playerName(r)}<Nick p={r} /></span>
                <span style={{ color: 'var(--color-text-secondary)' }}>weakest {sportLabel(r.weakest_sport)} {r.min_win_pct}%</span>
              </li>
            ))}
          </ol>
        </Board>
      )}

      {/* Jack of all trades — breadth: winning records across multiple sports */}
      {jack_of_all_trades.length > 0 && (
        <Board title="🃏 Jack of All Trades" blurb="Winning records across the most sports (2+ sports).">
          <ol className="space-y-1 font-ui">
            {jack_of_all_trades.map((r, i) => (
              <li key={r.user_id} className="flex items-center justify-between py-1.5 px-3 rounded-lg" style={{ background: 'var(--color-surface)' }}>
                <span style={{ color: 'var(--color-text-primary)' }}>{i + 1}. {playerName(r)}<Nick p={r} /></span>
                <span style={{ color: 'var(--color-text-secondary)' }}>winning in {r.winning_sports} of {r.sports_played} sports</span>
              </li>
            ))}
          </ol>
        </Board>
      )}

      {/* Signature sport — each player's single strongest sport */}
      {signature_sport.length > 0 && (
        <Board title="🎯 Signature Sport" blurb="Each player's strongest sport by win rate (2+ sports).">
          <ol className="space-y-1 font-ui">
            {signature_sport.map((r) => (
              <li key={r.user_id} className="flex items-center justify-between py-1.5 px-3 rounded-lg" style={{ background: 'var(--color-surface)' }}>
                <span style={{ color: 'var(--color-text-primary)' }}>{playerName(r)}<Nick p={r} /></span>
                <span style={{ color: 'var(--color-text-secondary)' }}>{sportLabel(r.sport)} · {r.win_pct}%</span>
              </li>
            ))}
          </ol>
        </Board>
      )}

      <p className="text-center font-ui text-xs mt-4" style={{ color: 'var(--color-text-secondary)' }}>
        <Link to="/" style={{ color: 'var(--color-primary)' }}>← Back</Link>
      </p>
    </div>
  );
}
