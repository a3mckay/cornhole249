import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { statsApi } from '../api';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Cell } from 'recharts';
import UpgradeModal from '../components/UpgradeModal';
import { useLeague, useLeaguePath } from '../contexts/LeagueContext';
import GameStatLeaders from '../components/GameStatLeaders';
import { recordText } from '../lib/record';
import { sportFormats, recordTypes, formatLabel, getSport, customGame } from '../sports';

const CURRENT_YEAR = new Date().getFullYear();

const WEATHER_EMOJI = {
  'Clear': '☀️',
  'Partly Cloudy': '⛅',
  'Overcast': '☁️',
  'Rain': '🌧️',
  'Heavy Rain': '🌧️',
  'Drizzle': '🌦️',
  'Snow': '❄️',
  'Thunderstorm': '⛈️',
  'Fog': '🌫️',
};

function getWeatherEmoji(condition) {
  if (!condition) return '🌡️';
  if (WEATHER_EMOJI[condition]) return WEATHER_EMOJI[condition];
  if (condition.toLowerCase().includes('rain')) return '🌧️';
  if (condition.toLowerCase().includes('cloud')) return '⛅';
  return '🌡️';
}

export default function Stats() {
  const { leagueId, sport } = useLeague();
  const lp = useLeaguePath();
  // Format toggles follow the sport: a partners-only sport has one format, so
  // its All/1v1/2v2 filter and the rivalries toggle disappear.
  // `formats` is everything the league logs; rivalries need two sides.
  const formats = recordTypes(sport);
  const rivalFormats = sportFormats(sport);
  const multiFormat = formats.length > 1;
  const game = customGame(sport);
  const [showUpgrade, setShowUpgrade] = useState(false);
  const [seasonMode, setSeasonMode] = useState('current'); // 'current' | 'alltime'
  const [gameType, setGameType] = useState('all'); // 'all' or one of `formats` — filters Rankings + Streaks
  const [performers, setPerformers] = useState(null);
  const [streaks, setStreaks] = useState([]);
  const [pointDiff, setPointDiff] = useState([]);
  const [clutch, setClutch] = useState([]);
  const [venueKings, setVenueKings] = useState([]);
  const [eloLeaders, setEloLeaders] = useState([]);
  const [weatherPerformers, setWeatherPerformers] = useState([]);
  const [rivals, setRivals] = useState([]);
  const [rivalsType, setRivalsType] = useState(rivalFormats[0]);
  // The sport loads asynchronously — snap the toggles back to a valid format.
  useEffect(() => {
    if (!rivalFormats.includes(rivalsType)) setRivalsType(rivalFormats[0]);
    if (gameType !== 'all' && !formats.includes(gameType)) setGameType('all');
  }, [formats.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const [loading, setLoading] = useState(true);
  const [proGated, setProGated] = useState(false);
  // Euchre: partnerships' loner / euchre totals (season-filtered).
  const hasLonersEuchres = !!getSport(sport).lonersEuchres;
  const [teamCounts, setTeamCounts] = useState([]);
  const [countSort, setCountSort] = useState('loners'); // 'loners' | 'euchres'

  const season = seasonMode === 'current' ? CURRENT_YEAR : undefined;
  const seasonParam = season ? { season } : {};
  // Rankings + Streaks also honor the game-type toggle; other cards stay all-games.
  const typeParam = gameType === 'all' ? {} : { type: gameType };

  useEffect(() => {
    setLoading(true);
    // Reset state so stale data from a previous season doesn't linger
    setPerformers(null);
    setStreaks([]);
    setPointDiff([]);
    setClutch([]);
    setVenueKings([]);
    Promise.all([
      statsApi.performers({ ...seasonParam, ...typeParam }).catch((e) => { if (e.response?.data?.upgrade) setProGated(true); return null; }),
      statsApi.streaks({ ...seasonParam, ...typeParam }).catch(() => []),
      statsApi.pointDiff(seasonParam).catch(() => []),
      statsApi.clutch(seasonParam).catch(() => []),
      statsApi.venueKings(seasonParam).catch(() => []),
      statsApi.eloLeaders().catch(() => []),
      statsApi.weatherPerformers().catch(() => []),
    ]).then(([p, st, pd, c, vk, elo, wp]) => {
      setPerformers(p);
      setStreaks(st);
      setPointDiff(pd);
      setClutch(c);
      setVenueKings(vk);
      setEloLeaders(elo);
      setWeatherPerformers(wp);
    }).finally(() => setLoading(false));
  }, [seasonMode, gameType]);

  // Fetched on its own: the sport (which decides whether it exists) loads async.
  useEffect(() => {
    setTeamCounts([]);
    if (!hasLonersEuchres) return;
    statsApi.lonersEuchres(seasonParam).catch(() => []).then(setTeamCounts);
  }, [seasonMode, hasLonersEuchres]); // eslint-disable-line react-hooks/exhaustive-deps

  // Rivals fetched independently — not season-filtered, but re-fetches on type change
  useEffect(() => {
    setRivals([]);
    if (!rivalsType) return;
    statsApi.rivals({ type: rivalsType }).catch(() => []).then(setRivals);
  }, [rivalsType]);

  // Sorted performers for ranking card
  const allPerformers = performers
    ? [...(performers.top || []), ...(performers.bottom || [])].reduce((acc, p) => {
        if (!acc.find((x) => x.user_id === p.user_id)) acc.push(p);
        return acc;
      }, []).sort((a, b) => b.win_pct - a.win_pct)
    : [];

  // Streak leaders
  const topWinStreak = streaks.length > 0
    ? streaks.reduce((best, s) => (!best || s.max_win_streak > best.max_win_streak ? s : best), null)
    : null;
  const activeStreaks = [...streaks].sort((a, b) => Math.abs(b.current_streak) - Math.abs(a.current_streak));

  // Partnerships with anything logged, most of the chosen count first.
  const otherCount = countSort === 'loners' ? 'euchres' : 'loners';
  const countLeaders = teamCounts
    .filter((t) => t.loners + t.euchres > 0)
    .sort((a, b) => b[countSort] - a[countSort] || b[otherCount] - a[otherCount] || a.gp - b.gp);

  if (proGated) {
    return (
      <div className="max-w-sm mx-auto mt-16 text-center">
        <UpgradeModal open leagueId={leagueId} feature="Stats" onClose={() => {}} />
        <div className="text-4xl mb-3">📊</div>
        <h1 className="font-display text-2xl mb-2" style={{ color: 'var(--color-text-primary)' }}>Stats is a Pro feature</h1>
        <p className="text-sm font-ui" style={{ color: 'var(--color-text-secondary)' }}>
          Upgrade this league to unlock deep analytics.
        </p>
      </div>
    );
  }

  return (
    <div>
      <UpgradeModal open={showUpgrade} onClose={() => setShowUpgrade(false)} feature="Stats" leagueId={leagueId} />
      <h1 className="font-display text-4xl mb-4" style={{ color: 'var(--color-text-primary)' }}>
        League Stats
      </h1>

      {/* Season + game-type toggles */}
      <div className="flex gap-2 mb-6 flex-wrap">
        <div className="flex rounded-full overflow-hidden border" style={{ borderColor: 'var(--color-border)' }}>
          {[
            { key: 'current', label: `${CURRENT_YEAR}` },
            { key: 'alltime', label: 'All Time' },
          ].map(({ key, label }) => (
            <button
              key={key}
              onClick={() => setSeasonMode(key)}
              className="px-5 py-1.5 font-ui font-semibold text-sm transition-colors"
              style={{
                background: seasonMode === key ? 'var(--color-primary)' : 'var(--color-surface)',
                color: seasonMode === key ? '#fff' : 'var(--color-text-secondary)',
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {multiFormat && (
        <div className="flex rounded-full overflow-hidden border" style={{ borderColor: 'var(--color-border)' }}>
          {[
            { key: 'all', label: 'All' },
            ...formats.map((f) => ({ key: f, label: formatLabel(sport, f) })),
          ].map(({ key, label }) => (
            <button
              key={key}
              onClick={() => setGameType(key)}
              className="px-4 py-1.5 font-ui font-semibold text-sm transition-colors"
              style={{
                background: gameType === key ? 'var(--color-primary)' : 'var(--color-surface)',
                color: gameType === key ? '#fff' : 'var(--color-text-secondary)',
              }}
            >
              {label}
            </button>
          ))}
        </div>
        )}
      </div>
      {gameType !== 'all' && (
        <p className="font-ui text-xs -mt-4 mb-6" style={{ color: 'var(--color-text-secondary)' }}>
          Showing {formatLabel(sport, gameType)} only — applies to Player Rankings{game ? `, Streaks & ${game.displayName} Leaders` : ' & Streaks'}.
        </p>
      )}

      {loading ? (
        <div className="text-center py-20 font-ui" style={{ color: 'var(--color-text-secondary)' }}>Loading stats...</div>
      ) : (
        <div className="grid lg:grid-cols-2 gap-6">

          {/* 1. Player Rankings */}
          <div className="card">
            <h2 className="font-display text-2xl mb-4" style={{ color: 'var(--color-text-primary)' }}>
              🏅 Player Rankings
            </h2>
            {allPerformers.length === 0 ? (
              <div className="text-sm font-ui" style={{ color: 'var(--color-text-secondary)' }}>No data yet</div>
            ) : (
              <div className="flex flex-col gap-2">
                {allPerformers.map((p, i) => (
                  <Link key={p.user_id} to={lp(`players/${p.user_id}`)} className="flex items-center gap-3 hover:opacity-80">
                    <span className="text-lg w-7 text-center">
                      {i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : <span className="font-ui text-sm" style={{ color: 'var(--color-text-secondary)' }}>{i + 1}</span>}
                    </span>
                    <img
                      src={p.avatar_url}
                      alt={p.display_name}
                      className="w-8 h-8 rounded-full border"
                      style={{ borderColor: 'var(--color-border)' }}
                      onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${p.display_name}`; }}
                    />
                    <div className="flex-1 min-w-0">
                      <span className="font-ui font-semibold text-sm" style={{ color: 'var(--color-text-primary)' }}>{p.display_name}</span>
                      <span className="text-xs ml-2" style={{ color: 'var(--color-text-secondary)' }}>
                        {p.gp}GP · {recordText(p, ' · ')}
                      </span>
                    </div>
                    <span
                      className="font-display text-lg"
                      style={{ color: p.win_pct >= 50 ? 'var(--color-primary)' : 'var(--color-danger)' }}
                    >
                      {p.win_pct}%
                    </span>
                  </Link>
                ))}
              </div>
            )}
          </div>

          {/* 2. Streaks */}
          <div className="card">
            <h2 className="font-display text-2xl mb-4" style={{ color: 'var(--color-text-primary)' }}>
              🔥 Streaks
            </h2>
            {streaks.length === 0 ? (
              <div className="text-sm font-ui" style={{ color: 'var(--color-text-secondary)' }}>No data yet</div>
            ) : (
              <>
                {topWinStreak && (
                  <div className="mb-4">
                    <div className="text-xs font-ui font-semibold uppercase mb-2" style={{ color: 'var(--color-text-secondary)' }}>
                      Longest Win Streak
                    </div>
                    <Link to={lp(`players/${topWinStreak.user_id}`)} className="flex items-center gap-3 hover:opacity-80">
                      <img
                        src={topWinStreak.avatar_url}
                        alt={topWinStreak.display_name}
                        className="w-9 h-9 rounded-full border"
                        style={{ borderColor: 'var(--color-border)' }}
                        onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${topWinStreak.display_name}`; }}
                      />
                      <div className="flex-1">
                        <span className="font-ui font-semibold" style={{ color: 'var(--color-text-primary)' }}>{topWinStreak.display_name}</span>
                      </div>
                      <span className="font-display text-2xl" style={{ color: 'var(--color-win)' }}>
                        🔥 {topWinStreak.max_win_streak}
                      </span>
                    </Link>
                  </div>
                )}
                <div className="border-t pt-3" style={{ borderColor: 'var(--color-border)' }}>
                  <div className="text-xs font-ui font-semibold uppercase mb-2" style={{ color: 'var(--color-text-secondary)' }}>
                    Active Streaks
                  </div>
                  <div className="flex flex-col gap-2">
                    {activeStreaks.filter(s => s.current_streak !== 0).map((s) => {
                      const isWin = s.current_streak > 0;
                      const count = Math.abs(s.current_streak);
                      return (
                        <Link key={s.user_id} to={lp(`players/${s.user_id}`)} className="flex items-center gap-3 hover:opacity-80">
                          <img
                            src={s.avatar_url}
                            alt={s.display_name}
                            className="w-7 h-7 rounded-full border"
                            style={{ borderColor: 'var(--color-border)' }}
                            onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${s.display_name}`; }}
                          />
                          <span className="flex-1 font-ui text-sm" style={{ color: 'var(--color-text-primary)' }}>{s.display_name}</span>
                          <span
                            className="font-ui font-bold text-sm px-2 py-0.5 rounded-full"
                            style={{
                              background: isWin ? 'var(--color-win)' : 'var(--color-loss)',
                              color: '#fff',
                            }}
                          >
                            {isWin ? 'W' : 'L'}{count}
                          </span>
                        </Link>
                      );
                    })}
                    {activeStreaks.filter(s => s.current_streak !== 0).length === 0 && (
                      <div className="text-sm font-ui" style={{ color: 'var(--color-text-secondary)' }}>No active streaks</div>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Stored games: skunk / 29-hand leaders */}
          {game && <GameStatLeaders cfg={game} season={season} type={typeParam.type} />}

          {/* Loners & Euchres — partnership totals (euchre only) */}
          {hasLonersEuchres && (
            <div className="card">
              <div className="flex items-center justify-between gap-2 mb-1 flex-wrap">
                <h2 className="font-display text-2xl" style={{ color: 'var(--color-text-primary)' }}>
                  🐺 Loners & 🛡️ Euchres
                </h2>
                <div className="flex rounded-full overflow-hidden border" style={{ borderColor: 'var(--color-border)' }}>
                  {[{ key: 'loners', label: '🐺 Loners' }, { key: 'euchres', label: '🛡️ Euchres' }].map(({ key, label }) => (
                    <button
                      key={key}
                      onClick={() => setCountSort(key)}
                      aria-pressed={countSort === key}
                      className="px-3 py-1 font-ui font-semibold text-xs transition-colors"
                      style={{
                        background: countSort === key ? 'var(--color-primary)' : 'var(--color-surface)',
                        color: countSort === key ? '#fff' : 'var(--color-text-secondary)',
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="text-xs font-ui mb-3" style={{ color: 'var(--color-text-secondary)' }}>
                Partnership totals. Loners = lone hands made · Euchres = times they stopped the callers.
              </div>
              {countLeaders.length === 0 ? (
                <div className="text-sm font-ui" style={{ color: 'var(--color-text-secondary)' }}>
                  No loners or euchres logged yet. Add them with “+ Add loners & euchres” when you log a game.
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center gap-2 text-xs font-ui font-semibold uppercase" style={{ color: 'var(--color-text-secondary)' }}>
                    <span className="flex-1">Team</span>
                    <span className="w-10 text-center">🐺</span>
                    <span className="w-10 text-center">🛡️</span>
                  </div>
                  {countLeaders.map((t, i) => {
                    const [p1, p2] = [...t.players].sort((a, b) => a.user_id - b.user_id);
                    const name = t.players.map((p) => p.display_name).join(' & ');
                    return (
                      <div key={t.key} className="flex items-center gap-2" data-testid="loners-euchres-row">
                        <span className="font-display text-lg w-5 text-center" style={{ color: 'var(--color-text-secondary)' }}>{i + 1}</span>
                        <Link to={lp(`teams/${p1.user_id}/${p2.user_id}`)} className="flex items-center gap-2 flex-1 min-w-0 hover:opacity-80">
                          <span className="flex -space-x-2 shrink-0">
                            {t.players.map((p) => (
                              <img key={p.user_id} src={p.avatar_url} alt={p.display_name}
                                className="w-7 h-7 rounded-full border" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}
                                onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${p.display_name}`; }} />
                            ))}
                          </span>
                          <span className="min-w-0">
                            <span className="block font-ui font-semibold text-sm leading-tight break-words" style={{ color: 'var(--color-text-primary)' }}>{name}</span>
                            <span className="block text-xs font-ui" style={{ color: 'var(--color-text-secondary)' }}>{t.gp} GP</span>
                          </span>
                        </Link>
                        {['loners', 'euchres'].map((k) => (
                          <span key={k} className="w-10 shrink-0 text-center font-display text-xl"
                            aria-label={`${t[k]} ${k}`}
                            style={{ color: countSort === k ? 'var(--color-primary)' : 'var(--color-text-secondary)' }}>
                            {t[k]}
                          </span>
                        ))}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* 3. Avg Point Differential */}
          {pointDiff.length > 0 && (
            <div className="card">
              <h2 className="font-display text-2xl mb-4" style={{ color: 'var(--color-text-primary)' }}>
                📊 Avg Point Differential
              </h2>
              <div className="h-48">
                <ResponsiveContainer>
                  <BarChart data={pointDiff} layout="vertical">
                    <XAxis type="number" tick={{ fontFamily: 'Nunito', fontSize: 11 }} />
                    <YAxis type="category" dataKey="display_name" tick={{ fontFamily: 'Nunito', fontSize: 11 }} width={70} />
                    <Tooltip contentStyle={{ fontFamily: 'Nunito', borderRadius: 12 }} />
                    <Bar dataKey="avg_diff" name="Avg +/-">
                      {pointDiff.map((entry) => (
                        <Cell key={entry.user_id} fill={entry.avg_diff >= 0 ? 'var(--color-primary)' : 'var(--color-danger)'} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          {/* 4. Clutch Factor */}
          {clutch.length > 0 && (
            <div className="card">
              <h2 className="font-display text-2xl mb-4" style={{ color: 'var(--color-text-primary)' }}>
                🎯 Clutch Factor
              </h2>
              <div className="text-xs font-ui mb-3" style={{ color: 'var(--color-text-secondary)' }}>
                Win% in games decided by ≤{game ? game.scoring.close : 3} points (min 2 close games)
              </div>
              <div className="flex flex-col gap-2">
                {clutch.map((c, i) => (
                  <Link key={c.user_id} to={lp(`players/${c.user_id}`)} className="flex items-center gap-2 hover:opacity-80">
                    <span className="font-display text-xl w-6 text-center" style={{ color: 'var(--color-text-secondary)' }}>{i + 1}</span>
                    <img
                      src={c.avatar_url}
                      alt={c.display_name}
                      className="w-7 h-7 rounded-full border"
                      style={{ borderColor: 'var(--color-border)' }}
                      onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${c.display_name}`; }}
                    />
                    <span className="flex-1 font-ui font-semibold text-sm" style={{ color: 'var(--color-text-primary)' }}>{c.display_name}</span>
                    <span className="text-xs font-ui" style={{ color: 'var(--color-text-secondary)' }}>{c.gp} close games</span>
                    <span className="font-display text-xl" style={{ color: 'var(--color-primary)' }}>{c.win_pct}%</span>
                  </Link>
                ))}
              </div>
            </div>
          )}

          {/* 5. Venue Kings */}
          {venueKings.length > 0 && (
            <div className="card">
              <h2 className="font-display text-2xl mb-4" style={{ color: 'var(--color-text-primary)' }}>
                👑 Venue Kings
              </h2>
              <div className="flex flex-col gap-3">
                {venueKings.map((v) => (
                  <div key={v.venue_id} className="flex items-center gap-3">
                    <div className="flex-1 min-w-0">
                      <span className="font-ui font-semibold text-sm" style={{ color: 'var(--color-text-primary)' }}>
                        {v.venue_name}
                      </span>
                      <span className="text-xs ml-2" style={{ color: 'var(--color-text-secondary)' }}>
                        {v.total_games} games
                      </span>
                    </div>
                    {v.king && (
                      <Link to={lp(`players/${v.king.user_id}`)} className="flex items-center gap-1.5 hover:opacity-80">
                        <img
                          src={v.king.avatar_url}
                          alt={v.king.display_name}
                          className="w-6 h-6 rounded-full border"
                          style={{ borderColor: 'var(--color-border)' }}
                          onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${v.king.display_name}`; }}
                        />
                        <span className="font-ui font-semibold text-sm" style={{ color: 'var(--color-secondary)' }}>
                          {v.king.display_name} 👑
                        </span>
                        <span className="text-xs font-ui" style={{ color: 'var(--color-text-secondary)' }}>
                          ({v.king.wins} wins)
                        </span>
                      </Link>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 6. Elo Rankings */}
          {eloLeaders.length > 0 && (
            <div className="card">
              <h2 className="font-display text-2xl mb-4" style={{ color: 'var(--color-text-primary)' }}>
                📈 Elo Rankings
              </h2>
              <div className="flex flex-col gap-2">
                {eloLeaders.map((u, i) => (
                  <Link key={u.id} to={lp(`players/${u.id}`)} className="flex items-center gap-3 hover:opacity-80">
                    <span className="font-ui text-sm w-5 text-center" style={{ color: 'var(--color-text-secondary)' }}>{i + 1}</span>
                    <img
                      src={u.avatar_url}
                      alt={u.display_name}
                      className="w-8 h-8 rounded-full border"
                      style={{ borderColor: 'var(--color-border)' }}
                      onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${u.display_name}`; }}
                    />
                    <div className="flex-1">
                      <span className="font-ui font-semibold text-sm" style={{ color: 'var(--color-text-primary)' }}>{u.display_name}</span>
                      <span className="text-xs ml-2" style={{ color: 'var(--color-text-secondary)' }}>{u.gp} GP</span>
                    </div>
                    <span className="font-display text-xl" style={{ color: 'var(--color-primary)' }}>
                      {Math.round(u.elo_rating)}
                    </span>
                  </Link>
                ))}
              </div>
            </div>
          )}

          {/* 7. Weather Performance — outdoor sports only */}
          {getSport(sport).outdoor !== false && weatherPerformers.length > 0 && (
            <div className="card">
              <h2 className="font-display text-2xl mb-4" style={{ color: 'var(--color-text-primary)' }}>
                🌤️ Weather Performance
              </h2>
              <div className="flex flex-col gap-4">
                {weatherPerformers.map((w) => (
                  <div key={w.condition}>
                    <div className="flex items-center gap-2 mb-1.5">
                      <span className="text-lg">{getWeatherEmoji(w.condition)}</span>
                      <span className="font-ui font-semibold text-sm" style={{ color: 'var(--color-text-primary)' }}>{w.condition}</span>
                    </div>
                    <div className="flex flex-col gap-1 pl-7">
                      {w.players.slice(0, 1).map((p) => (
                        <Link key={p.user_id} to={lp(`players/${p.user_id}`)} className="flex items-center gap-2 hover:opacity-80">
                          <img
                            src={p.avatar_url}
                            alt={p.display_name}
                            className="w-6 h-6 rounded-full border"
                            style={{ borderColor: 'var(--color-border)' }}
                            onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${p.display_name}`; }}
                          />
                          <span className="font-ui text-sm flex-1" style={{ color: 'var(--color-text-primary)' }}>{p.display_name}</span>
                          <span className="font-ui font-bold text-sm" style={{ color: 'var(--color-primary)' }}>{p.win_pct}%</span>
                          <span className="text-xs font-ui" style={{ color: 'var(--color-text-secondary)' }}>{p.gp} GP</span>
                        </Link>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 8. Top Rivalries (needs a two-sided format) */}
          {rivalFormats.length > 0 && (
          <div className="card">
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-display text-2xl" style={{ color: 'var(--color-text-primary)' }}>
                ⚔️ Top Rivalries
              </h2>
              {rivalFormats.length > 1 && (
              <div className="flex rounded-full overflow-hidden border" style={{ borderColor: 'var(--color-border)' }}>
                {rivalFormats.map((t) => (
                  <button
                    key={t}
                    onClick={() => setRivalsType(t)}
                    className="px-3 py-1 font-ui font-semibold text-xs transition-colors"
                    style={{
                      background: rivalsType === t ? 'var(--color-primary)' : 'var(--color-surface)',
                      color: rivalsType === t ? '#fff' : 'var(--color-text-secondary)',
                    }}
                  >
                    {formatLabel(sport, t)}
                  </button>
                ))}
              </div>
              )}
            </div>
            <div className="flex flex-col gap-4">
              {rivals.slice(0, 5).map((r, i) => {
                // Render by data shape, not the toggle. When the toggle flips,
                // rivalsType updates a render before the refetch replaces
                // `rivals`, so the array can briefly hold the other type's
                // shape. Keying off the row itself avoids reading undefined.
                const is1v1 = !!(r.player1 && r.player2);
                const is2v2 = Array.isArray(r.team1) && Array.isArray(r.team2);
                if (!is1v1 && !is2v2) return null;
                return (
                <div key={i}>
                  {is1v1 ? (
                    <>
                      <div className="flex items-center gap-2 mb-1">
                        <img
                          src={r.player1.avatar_url}
                          alt={r.player1.display_name}
                          className="w-7 h-7 rounded-full border"
                          style={{ borderColor: 'var(--color-border)' }}
                          onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${r.player1.display_name}`; }}
                        />
                        <Link to={lp(`players/${r.player1.id}`)} className="font-ui font-semibold text-sm hover:underline" style={{ color: 'var(--color-text-primary)' }}>
                          {r.player1.display_name}
                        </Link>
                        <span className="text-xs font-ui" style={{ color: 'var(--color-text-secondary)' }}>vs</span>
                        <img
                          src={r.player2.avatar_url}
                          alt={r.player2.display_name}
                          className="w-7 h-7 rounded-full border"
                          style={{ borderColor: 'var(--color-border)' }}
                          onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${r.player2.display_name}`; }}
                        />
                        <Link to={lp(`players/${r.player2.id}`)} className="font-ui font-semibold text-sm hover:underline" style={{ color: 'var(--color-text-primary)' }}>
                          {r.player2.display_name}
                        </Link>
                        <span className="ml-auto text-xs font-ui" style={{ color: 'var(--color-text-secondary)' }}>{r.games_played} games</span>
                      </div>
                      <div className="flex h-4 rounded-full overflow-hidden">
                        <div style={{ width: `${Math.round((r.p1_wins / r.games_played) * 100)}%`, background: 'var(--color-primary)' }} />
                        <DrawnBar games={r.games_played} decided={r.p1_wins + r.p2_wins} />
                        <div style={{ flex: 1, background: 'var(--color-secondary)' }} />
                      </div>
                      <div className="flex justify-between text-xs font-ui mt-0.5" style={{ color: 'var(--color-text-secondary)' }}>
                        <span>{r.p1_wins}W</span>
                        <Link to={lp('stats')} className="underline" style={{ color: 'var(--color-primary)' }}>H2H →</Link>
                        <span>{r.p2_wins}W</span>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex items-center gap-2 mb-1 flex-wrap">
                        <div className="flex items-center gap-1">
                          {r.team1.map((p) => (
                            <img key={p.user_id} src={p.avatar_url} alt={p.display_name}
                              className="w-6 h-6 rounded-full border" style={{ borderColor: 'var(--color-border)' }}
                              onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${p.display_name}`; }} />
                          ))}
                          <span className="font-ui font-semibold text-sm" style={{ color: 'var(--color-text-primary)' }}>
                            {r.team1.map((p) => p.display_name).join(' & ')}
                          </span>
                        </div>
                        <span className="text-xs font-ui" style={{ color: 'var(--color-text-secondary)' }}>vs</span>
                        <div className="flex items-center gap-1">
                          {r.team2.map((p) => (
                            <img key={p.user_id} src={p.avatar_url} alt={p.display_name}
                              className="w-6 h-6 rounded-full border" style={{ borderColor: 'var(--color-border)' }}
                              onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${p.display_name}`; }} />
                          ))}
                          <span className="font-ui font-semibold text-sm" style={{ color: 'var(--color-text-primary)' }}>
                            {r.team2.map((p) => p.display_name).join(' & ')}
                          </span>
                        </div>
                        <span className="ml-auto text-xs font-ui" style={{ color: 'var(--color-text-secondary)' }}>{r.games_played} games</span>
                      </div>
                      <div className="flex h-4 rounded-full overflow-hidden">
                        <div style={{ width: `${Math.round((r.team1_wins / r.games_played) * 100)}%`, background: 'var(--color-primary)' }} />
                        <DrawnBar games={r.games_played} decided={r.team1_wins + r.team2_wins} />
                        <div style={{ flex: 1, background: 'var(--color-secondary)' }} />
                      </div>
                      <div className="flex justify-between text-xs font-ui mt-0.5" style={{ color: 'var(--color-text-secondary)' }}>
                        <span>{r.team1_wins}W</span>
                        <span>{r.team2_wins}W</span>
                      </div>
                    </>
                  )}
                </div>
                );
              })}
              {rivals.length === 0 && (
                <div className="text-sm font-ui" style={{ color: 'var(--color-text-secondary)' }}>Not enough games yet</div>
              )}
            </div>
          </div>
          )}

        </div>
      )}
    </div>
  );
}

/** The drawn share of a rivalry, between the two sides' wins. */
function DrawnBar({ games, decided }) {
  const drawn = games - decided;
  if (drawn <= 0) return null;
  return <div title={`${drawn} drawn`} style={{ width: `${Math.round((drawn / games) * 100)}%`, background: 'var(--color-draw)' }} />;
}
