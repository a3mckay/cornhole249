import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { gamesApi, venuesApi, usersApi, matchesApi } from '../api';
import GameCard from '../components/GameCard';
import DateStrip from '../components/DateStrip';
import { useAuth } from '../hooks/useAuth';
import { useLeaguePath, useLeague } from '../contexts/LeagueContext';
import { recordTypes, formatLabel, customGame } from '../sports';
import { gameSides, hasScores, placeLabel } from '../lib/gameScoring';

const CURRENT_YEAR = new Date().getFullYear();
const SEASONS = Array.from({ length: CURRENT_YEAR - 2023 }, (_, i) => CURRENT_YEAR - i);

function PendingGamesBanner({ user }) {
  const cfg = customGame(useLeague().sport);
  const scored = !cfg || hasScores(cfg);
  const [pending, setPending] = useState([]);
  const [actioning, setActioning] = useState(null);

  useEffect(() => {
    if (!user) return;
    gamesApi.pending().then(setPending).catch(() => {});
  }, [user]);

  if (!pending.length) return null;

  const actionable = pending.filter((g) => g.can_approve);

  const handleApprove = async (id) => {
    setActioning(id);
    try {
      await gamesApi.approve(id);
      setPending((prev) => prev.filter((g) => g.id !== id));
    } catch (_) {}
    finally { setActioning(null); }
  };

  const handleDispute = async (id) => {
    setActioning(id);
    try {
      await gamesApi.dispute(id);
      setPending((prev) => prev.map((g) => g.id === id ? { ...g, status: 'disputed', can_approve: false } : g));
    } catch (_) {}
    finally { setActioning(null); }
  };

  return (
    <div
      className="rounded-2xl p-4 mb-6 flex flex-col gap-3"
      style={{ background: '#FEF3C7', border: '1px solid #FDE68A' }}
    >
      <div className="flex items-center gap-2">
        <span className="font-display text-base" style={{ color: '#92400E' }}>
          ⏳ {actionable.length > 0 ? `${actionable.length} game${actionable.length !== 1 ? 's' : ''} awaiting your approval` : `${pending.length} pending game${pending.length !== 1 ? 's' : ''}`}
        </span>
      </div>
      {pending.map((g) => {
        const t1 = g.participants.filter((p) => p.team === 1);
        const t2 = g.participants.filter((p) => p.team === 2);
        const { sides: [one, two], winner } = gameSides(g, cfg);
        const t1Score = cfg ? one.score : t1[0]?.score ?? '?';
        const t2Score = cfg ? two.score : t2[0]?.score ?? '?';
        const t1Names = cfg ? one.name : t1.map((p) => p.display_name).join(' & ');
        const t2Names = cfg ? two.name : t2.map((p) => p.display_name).join(' & ');
        const outcome = scored ? `${t1Score} – ${t2Score}` : winner === 0 ? 'Draw' : `${winner === 1 ? t1Names : t2Names} won`;
        const places = g.game_type === 'ffa'
          ? [...g.participants].sort((a, b) => a.placement - b.placement)
          : null;
        return (
          <div key={g.id} className="rounded-xl p-3 flex items-center justify-between gap-3" style={{ background: 'rgba(255,255,255,0.7)' }}>
            <div className="flex-1 min-w-0">
              <div className="font-ui text-sm font-semibold" style={{ color: '#78350F' }}>
                {places ? places.map((p) => p.display_name).join(', ') : (
                  <>{t1Names} <span className="font-normal opacity-70">vs</span> {t2Names}</>
                )}
              </div>
              <div className="font-ui text-sm tabular-nums" style={{ color: '#92400E' }}>
                {places ? places.map((p) => (scored ? p.score : placeLabel(p.placement))).join(' · ') : outcome}
                {g.status === 'disputed' && <span className="ml-2 text-xs font-semibold text-red-700">Disputed</span>}
              </div>
            </div>
            {g.can_approve && (
              <div className="flex gap-1.5 flex-shrink-0">
                <button
                  onClick={() => handleApprove(g.id)}
                  disabled={actioning === g.id}
                  className="text-xs font-ui font-semibold px-3 py-1.5 rounded-lg text-white disabled:opacity-50"
                  style={{ background: '#15803D' }}
                >
                  {actioning === g.id ? '…' : 'Approve'}
                </button>
                <button
                  onClick={() => handleDispute(g.id)}
                  disabled={actioning === g.id}
                  className="text-xs font-ui font-semibold px-3 py-1.5 rounded-lg disabled:opacity-50"
                  style={{ background: 'var(--color-danger)', color: 'white' }}
                >
                  Dispute
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export default function Games() {
  const { user } = useAuth();
  const lp = useLeaguePath();
  const { sport } = useLeague();
  // Format filter only makes sense when the sport plays more than one format.
  const formats = recordTypes(sport);
  const [games, setGames] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [venues, setVenues] = useState([]);
  const [players, setPlayers] = useState([]);

  const [filters, setFilters] = useState({ type: '', season: '', venue_id: '', user_id: '' });
  const [selectedDate, setSelectedDate] = useState(null);
  const [gameDates, setGameDates] = useState([]);
  const [openMatches, setOpenMatches] = useState([]);

  useEffect(() => {
    Promise.all([venuesApi.list(), usersApi.list(), gamesApi.dates()])
      .then(([v, u, dates]) => { setVenues(v); setPlayers(u); setGameDates(dates); });
    matchesApi.list({ status: 'open' }).then(setOpenMatches).catch(() => {});
  }, []);

  useEffect(() => {
    setLoading(true);
    const params = {
      page,
      limit: 12,
      ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)),
      ...(selectedDate ? { date: selectedDate } : {}),
    };
    gamesApi.list(params)
      .then((d) => { setGames(d.games); setTotal(d.total); })
      .finally(() => setLoading(false));
  }, [page, filters, selectedDate]);

  const handleFilter = (key, val) => {
    setFilters((f) => ({ ...f, [key]: val }));
    setPage(1);
  };

  const handleDateSelect = (date) => {
    setSelectedDate(date);
    setPage(1);
  };

  const totalPages = Math.ceil(total / 12);

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="font-display text-4xl" style={{ color: 'var(--color-text-primary)' }}>
          Game History
        </h1>
        {user && (
          <Link to={lp('games/new')} className="btn btn-primary">+ Log a Game</Link>
        )}
      </div>

      <PendingGamesBanner user={user} />

      {/* Open matches (WS-G) — in-progress series with a live running score. */}
      {openMatches.length > 0 && (
        <div className="mb-5">
          <div className="text-sm font-ui font-bold mb-2 uppercase tracking-wide" style={{ color: 'var(--color-text-secondary)' }}>🏆 Matches in progress</div>
          <div className="flex gap-3 overflow-x-auto pb-1">
            {openMatches.map((m) => {
              const s1 = (m.side1_players || []).map((p) => p.display_name).join(' & ') || 'Side 1';
              const s2 = (m.side2_players || []).map((p) => p.display_name).join(' & ') || 'Side 2';
              return (
                <Link key={m.id} to={lp(`matches/${m.id}`)}
                  className="flex-shrink-0 w-56 card card-hover p-3" style={{ background: 'var(--color-surface)' }}>
                  <div className="text-xs font-ui font-semibold mb-1" style={{ color: 'var(--color-primary)' }}>{m.format_label || `First to ${m.target_wins}`}</div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-ui text-sm truncate" style={{ color: 'var(--color-text-primary)' }}>{s1}</span>
                    <span className="font-display text-lg flex-shrink-0" style={{ color: 'var(--color-text-primary)' }}>{m.progress?.side1_wins ?? 0}–{m.progress?.side2_wins ?? 0}</span>
                    <span className="font-ui text-sm truncate text-right" style={{ color: 'var(--color-text-primary)' }}>{s2}</span>
                  </div>
                </Link>
              );
            })}
          </div>
        </div>
      )}

      {/* Date strip */}
      <div className="mb-5">
        <DateStrip gameDates={gameDates} selectedDate={selectedDate} onSelect={handleDateSelect} />
      </div>

      {/* Filters */}
      <div className="flex gap-3 flex-wrap mb-5">
        {formats.length > 1 && (
        <select value={filters.type} onChange={(e) => handleFilter('type', e.target.value)}
          className="px-3 py-1.5 rounded-full border text-sm font-ui"
          style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-text-primary)' }}>
          <option value="">All Types</option>
          {formats.map((f) => <option key={f} value={f}>{formatLabel(sport, f)}</option>)}
        </select>
        )}
        <select value={filters.season} onChange={(e) => handleFilter('season', e.target.value)}
          className="px-3 py-1.5 rounded-full border text-sm font-ui"
          style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-text-primary)' }}>
          <option value="">All Seasons</option>
          {SEASONS.map((s) => <option key={s} value={s}>Season {s}</option>)}
        </select>
        <select value={filters.venue_id} onChange={(e) => handleFilter('venue_id', e.target.value)}
          className="px-3 py-1.5 rounded-full border text-sm font-ui"
          style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-text-primary)' }}>
          <option value="">All Venues</option>
          {venues.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
        <select value={filters.user_id} onChange={(e) => handleFilter('user_id', e.target.value)}
          className="px-3 py-1.5 rounded-full border text-sm font-ui"
          style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-text-primary)' }}>
          <option value="">All Players</option>
          {players.map((p) => <option key={p.id} value={p.id}>{p.display_name}</option>)}
        </select>
        {(filters.type || filters.season || filters.venue_id || filters.user_id) && (
          <button
            onClick={() => { setFilters({ type: '', season: '', venue_id: '', user_id: '' }); setPage(1); }}
            className="px-3 py-1.5 rounded-full border text-sm font-ui font-semibold transition-colors hover:bg-red-50"
            style={{ borderColor: 'var(--color-danger)', color: 'var(--color-danger)' }}
          >
            ✕ Clear
          </button>
        )}
        {selectedDate && (
          <div
            className="px-3 py-1.5 rounded-full border text-sm font-ui font-semibold"
            style={{ borderColor: 'var(--color-primary)', color: 'var(--color-primary)', background: 'color-mix(in srgb, var(--color-primary) 7%, transparent)' }}
          >
            📅 {new Date(selectedDate + 'T12:00:00').toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' })}
          </div>
        )}
      </div>

      {/* Total */}
      <div className="text-sm font-ui mb-3" style={{ color: 'var(--color-text-secondary)' }}>
        {total} games found
      </div>

      {/* Grid */}
      {loading ? (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1,2,3,4,5,6].map((i) => <div key={i} className="card h-36 animate-pulse" style={{ background: 'var(--color-border)' }} />)}
        </div>
      ) : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {games.map((g) => <GameCard key={g.id} game={g} />)}
          {games.length === 0 && (
            <div className="col-span-full card text-center py-12 font-ui" style={{ color: 'var(--color-text-secondary)' }}>
              No games match your filters.
            </div>
          )}
        </div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex justify-center gap-2 mt-6">
          <button disabled={page === 1} onClick={() => setPage((p) => p - 1)} className="btn btn-ghost" style={{ opacity: page === 1 ? 0.4 : 1 }}>← Prev</button>
          <span className="flex items-center font-ui font-semibold" style={{ color: 'var(--color-text-secondary)' }}>
            {page} / {totalPages}
          </span>
          <button disabled={page === totalPages} onClick={() => setPage((p) => p + 1)} className="btn btn-ghost" style={{ opacity: page === totalPages ? 0.4 : 1 }}>Next →</button>
        </div>
      )}
    </div>
  );
}
