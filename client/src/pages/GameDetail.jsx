import React, { useState, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { gamesApi, oddsApi, venuesApi } from '../api';
import { useAuth } from '../hooks/useAuth';
import WeatherBadge from '../components/WeatherBadge';
import CommentSection from '../components/CommentSection';
import OddsBar from '../components/OddsBar';
import ShareButton from '../components/ShareButton';
import { variantLabel, getSport, earlyLossNote, EIGHT_BALL_END_CONDITIONS, sportFormats } from '../sports';
import { useLeaguePath, useLeague } from '../contexts/LeagueContext';

export default function GameDetail() {
  const { id } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const lp = useLeaguePath();
  const { sport, raceToTarget, leagueName } = useLeague();
  const isOutdoor = getSport(sport).outdoor !== false;
  const [game, setGame] = useState(null);
  const [odds, setOdds] = useState(null);
  const [loading, setLoading] = useState(true);
  const [deleting, setDeleting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState('');
  const [editVenues, setEditVenues] = useState([]);
  const [editFields, setEditFields] = useState({});

  useEffect(() => {
    gamesApi.get(id).then((g) => {
      setGame(g);
      // Fetch retroactive odds
      const team1 = g.participants.filter((p) => p.team === 1).map((p) => p.user_id);
      const team2 = g.participants.filter((p) => p.team === 2).map((p) => p.user_id);
      oddsApi.calculate({ type: g.game_type, team1, team2 })
        .then(setOdds)
        .catch(() => {});
    }).catch(() => navigate(lp('games'))).finally(() => setLoading(false));
  }, [id]);

  const handleDelete = async () => {
    if (!confirm('Delete this game? This cannot be undone.')) return;
    setDeleting(true);
    await gamesApi.delete(id);
    navigate(lp('games'));
  };

  // Convert a UTC ISO string ("2026-05-21T00:00:00.000Z") into a datetime-local
  // input value in the BROWSER's local timezone. Slicing the ISO string was
  // wrong: it stripped the Z and the input then interpreted the value as
  // local time, silently shifting played_at forward by the local TZ offset
  // on every save (EDT: +4 hours per edit).
  const isoToLocalInput = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const openEdit = () => {
    const t1 = game.participants.filter((p) => p.team === 1);
    const t2 = game.participants.filter((p) => p.team === 2);
    const loser = game.participants.find((p) => !p.is_winner && p.balls_remaining != null);
    setEditFields({
      played_at: isoToLocalInput(game.played_at),
      venue_id: game.venue_id || '',
      t1_score: t1[0]?.score ?? '',
      t2_score: t2[0]?.score ?? '',
      balls_remaining: loser?.balls_remaining ?? '',
      eight_ball_end_condition: game.eight_ball_end_condition || '',
    });
    venuesApi.list().then(setEditVenues).catch(() => {});
    setEditError('');
    setEditing(true);
  };

  const handleEditSave = async () => {
    const t1s = parseInt(editFields.t1_score);
    const t2s = parseInt(editFields.t2_score);
    if (isNaN(t1s) || isNaN(t2s) || t1s < 0 || t2s < 0) {
      setEditError('Scores must be non-negative integers');
      return;
    }
    if (t1s > 99 || t2s > 99) {
      setEditError('Score seems too high');
      return;
    }
    if (t1s === t2s) {
      setEditError('Games cannot end in a tie');
      return;
    }
    setEditSaving(true);
    setEditError('');
    try {
      const updated = await gamesApi.update(id, {
        played_at: editFields.played_at ? new Date(editFields.played_at).toISOString() : undefined,
        venue_id: editFields.venue_id || null,
        t1_score: t1s,
        t2_score: t2s,
        // Correct the ball margin for 8-ball (server applies it to the loser).
        ...(game.game_variant === 'eight_ball'
          ? {
            balls_remaining: editFields.balls_remaining === '' ? null : parseInt(editFields.balls_remaining),
            eight_ball_end_condition: editFields.eight_ball_end_condition || null,
          }
          : {}),
      });
      setGame({ ...game, ...updated });
      // Reload the full game to get fresh participants
      const full = await gamesApi.get(id);
      setGame(full);
      setEditing(false);
    } catch (err) {
      setEditError(err.response?.data?.error || 'Failed to save');
    } finally {
      setEditSaving(false);
    }
  };

  if (loading) return <div className="text-center py-20 font-ui" style={{ color: 'var(--color-text-secondary)' }}>Loading...</div>;
  if (!game) return null;

  const team1 = game.participants.filter((p) => p.team === 1);
  const team2 = game.participants.filter((p) => p.team === 2);
  // Use first player's score — in 2v2, all teammates share the same team score
  const t1Score = team1[0]?.score ?? 0;
  const t2Score = team2[0]?.score ?? 0;
  const t1Won = team1[0]?.is_winner === 1;
  const weather = game.weather || (game.weather_json ? JSON.parse(game.weather_json) : null);

  // Rack-scored = there's a meaningful numeric score to show. Points sports
  // (cornhole) always are; rack sports (pool) only when the league plays
  // race-to-N. Cutthroat is pure win/loss. Otherwise show "Winner" + the
  // loser's balls-left-on-table instead of a number.
  const isCutthroat = game.game_variant === 'cutthroat';
  const rackScored = getSport(sport).scoreModel === 'points'
    || (raceToTarget != null && !isCutthroat);
  // Loser's balls left on the table (only captured for 8-ball today).
  const loserParticipant = t1Won ? team2[0] : team1[0];
  const loserBalls = loserParticipant?.balls_remaining;

  const teamLabel = (players) => players.map((p) => p.display_name).join(' & ');

  // Score cell: a number for rack/points games; "Winner" + the loser's
  // balls-left for win/loss-only games (single 8-ball, cutthroat, …).
  const renderScore = (isWinner) => {
    const color = isWinner ? '#16a34a' : 'var(--color-text-secondary)';
    if (rackScored) {
      const score = isWinner === t1Won ? t1Score : t2Score;
      return <div className="font-display text-5xl mt-2" style={{ color }}>{score}</div>;
    }
    if (isWinner) {
      return <div className="font-display text-lg sm:text-2xl mt-2 leading-tight" style={{ color }}>Winner</div>;
    }
    // Loser of a win/loss game — the margin of victory is shown on its own line
    // below the matchup, so nothing extra goes under the loser here.
    return null;
  };

  // 8-ball foul loss (early 8 / scratch on the 8) replaces the margin line.
  const earlyLoss = earlyLossNote(game.eight_ball_end_condition, teamLabel(t1Won ? team2 : team1), loserBalls);
  // Margin of victory for 8-ball = the balls the loser still had on the table.
  const marginBalls = !rackScored && !earlyLoss ? loserBalls : null;

  // Cutthroat finish badge for the two losers (2nd/3rd). null when unrecorded
  // (legacy games) or non-cutthroat.
  const placementBadge = (placement) => {
    if (placement === 2) return '🥈 2nd';
    if (placement === 3) return '🥉 3rd';
    return null;
  };
  // Losers ranked by finish (recorded placement first, then anything unranked).
  const rankedLosers = isCutthroat
    ? [...team2].sort((a, b) => (a.placement ?? 99) - (b.placement ?? 99))
    : team2;

  return (
    <div className="max-w-2xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-6">
        <div>
          <Link to={lp('games')} className="text-sm font-ui hover:underline mb-1 block" style={{ color: 'var(--color-text-secondary)' }}>
            ← Games
          </Link>
          <h1 className="font-display text-3xl" style={{ color: 'var(--color-text-primary)' }}>
            Game #{game.league_game_number ?? game.id}
          </h1>
          <div className="flex items-center gap-2 mt-1">
            {/* For cutthroat the type IS the variant, so the 🔪 variant badge
                below already says it — don't render a redundant "cutthroat" chip. */}
            {game.game_type !== 'cutthroat' && sportFormats(sport).length > 1 && (
              <span className="px-2 py-0.5 rounded-full text-xs font-ui font-bold"
                style={{ background: game.game_type === '1v1' ? '#DBEAFE' : '#F3E8FF', color: game.game_type === '1v1' ? '#1E40AF' : '#7E22CE' }}>
                {game.game_type}
              </span>
            )}
            {variantLabel(game.game_variant) && (
              <span className="px-2 py-0.5 rounded-full text-xs font-ui font-bold"
                style={{ background: 'color-mix(in srgb, var(--color-primary) 12%, transparent)', color: 'var(--color-primary)' }}>
                {variantLabel(game.game_variant)}
              </span>
            )}
            <span className="text-sm font-ui" style={{ color: 'var(--color-text-secondary)' }}>
              {new Date(game.played_at).toLocaleDateString('en-CA', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2 items-center sm:flex-shrink-0">
          <ShareButton
            imageUrl={`/og/game/${game.id}.png`}
            shareUrl={typeof window !== 'undefined' ? `${window.location.origin}${lp(`games/${game.id}`)}` : ''}
            title={`Game #${game.league_game_number ?? game.id} — ${leagueName || 'Games249'}`}
            text={`${teamLabel(team1)} ${t1Score}–${t2Score} ${teamLabel(team2)}`}
            entityType="game"
          />
          {!!user?.is_admin && (
            <>
              <button onClick={openEdit} className="btn btn-ghost text-sm">✏️ Edit</button>
              <button onClick={handleDelete} disabled={deleting} className="btn btn-danger text-sm">
                {deleting ? 'Deleting...' : '🗑️ Delete'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Scoreboard */}
      <div className="card mb-5">
        <div className="grid grid-cols-3 text-center items-center gap-2">
          {/* Team 1 */}
          <div className={`px-2 py-4 rounded-xl ${t1Won ? 'bg-green-50' : ''}`}>
            <div className="flex justify-center gap-1 mb-2">
              {team1.map((p) => (
                <Link key={p.user_id} to={lp(`players/${p.user_id}`)}>
                  <img src={p.avatar_url} alt={p.display_name} className="w-10 h-10 rounded-full border-2"
                    style={{ borderColor: t1Won ? '#16a34a' : 'var(--color-border)' }}
                    onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${p.display_name}`; }} />
                </Link>
              ))}
            </div>
            <div className="font-ui font-semibold text-sm" style={{ color: 'var(--color-text-primary)' }}>
              {team1.map((p) => p.display_name).join(' & ')}
            </div>
            {renderScore(t1Won)}
            {t1Won && <div className="text-2xl mt-1">🏆</div>}
          </div>

          {/* VS */}
          <div>
            <div className="font-display text-3xl" style={{ color: 'var(--color-text-secondary)' }}>vs</div>
            <div className="text-xs font-ui mt-1" style={{ color: 'var(--color-text-secondary)' }}>
              Season {game.season}
            </div>
          </div>

          {/* Team 2 — cutthroat shows each loser with their 2nd/3rd finish;
              everything else keeps the grouped-team layout. */}
          <div className={`px-2 py-4 rounded-xl ${!t1Won ? 'bg-green-50' : ''}`}>
            {isCutthroat ? (
              <div className="flex flex-col gap-3">
                {rankedLosers.map((p) => {
                  const badge = placementBadge(p.placement);
                  return (
                    <div key={p.user_id} className="flex flex-col items-center">
                      <Link to={lp(`players/${p.user_id}`)}>
                        <img src={p.avatar_url} alt={p.display_name} className="w-10 h-10 rounded-full border-2"
                          style={{ borderColor: 'var(--color-border)' }}
                          onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${p.display_name}`; }} />
                      </Link>
                      <div className="font-ui font-semibold text-sm mt-1" style={{ color: 'var(--color-text-primary)' }}>
                        {p.display_name}
                      </div>
                      {badge && (
                        <div className="text-xs font-ui font-bold mt-0.5" style={{ color: 'var(--color-text-secondary)' }}>
                          {badge}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <>
                <div className="flex justify-center gap-1 mb-2">
                  {team2.map((p) => (
                    <Link key={p.user_id} to={lp(`players/${p.user_id}`)}>
                      <img src={p.avatar_url} alt={p.display_name} className="w-10 h-10 rounded-full border-2"
                        style={{ borderColor: !t1Won ? '#16a34a' : 'var(--color-border)' }}
                        onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${p.display_name}`; }} />
                    </Link>
                  ))}
                </div>
                <div className="font-ui font-semibold text-sm" style={{ color: 'var(--color-text-primary)' }}>
                  {team2.map((p) => p.display_name).join(' & ')}
                </div>
                {renderScore(!t1Won)}
                {!t1Won && <div className="text-2xl mt-1">🏆</div>}
              </>
            )}
          </div>
        </div>

        {earlyLoss && (
          <div className="flex justify-center mt-4 pt-3 border-t" style={{ borderColor: 'var(--color-border)' }}>
            <span
              className="px-3 py-1 rounded-full text-sm font-ui font-semibold"
              style={{ background: 'rgba(185,64,64,0.10)', color: 'var(--color-danger)' }}
            >
              {earlyLoss}
            </span>
          </div>
        )}

        {marginBalls != null && (
          <div className="text-center mt-4 pt-3 border-t text-sm font-ui" style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}>
            Margin of victory:{' '}
            <span className="font-semibold" style={{ color: 'var(--color-text-primary)' }}>
              {marginBalls} ball{marginBalls === 1 ? '' : 's'}
            </span>
          </div>
        )}
      </div>

      {/* Meta cards */}
      <div className="grid sm:grid-cols-2 gap-4 mb-5">
        {/* Weather — outdoor sports only (indoor leagues like pool hide it) */}
        {isOutdoor && (
          weather ? (
            <div>
              <h3 className="font-display text-lg mb-2" style={{ color: 'var(--color-text-primary)' }}>Weather</h3>
              <WeatherBadge weather={weather} size="lg" />
            </div>
          ) : (
            <div className="card text-sm font-ui" style={{ color: 'var(--color-text-secondary)' }}>
              🌡️ Weather unavailable
            </div>
          )
        )}

        {/* Venue */}
        {game.venue_name && (
          <div className="card">
            <h3 className="font-display text-lg mb-1" style={{ color: 'var(--color-text-primary)' }}>Venue</h3>
            <div className="font-ui font-semibold" style={{ color: 'var(--color-text-primary)' }}>📍 {game.venue_name}</div>
          </div>
        )}
      </div>

      {/* Retroactive Odds */}
      {odds && (
        <div className="mb-5">
          <h3 className="font-display text-lg mb-2" style={{ color: 'var(--color-text-primary)' }}>
            Pre-Game Odds
          </h3>
          <OddsBar odds={odds} team1Label={teamLabel(team1)} team2Label={teamLabel(team2)} />
        </div>
      )}

      {/* Admin Edit Panel */}
      {editing && (
        <div className="card mb-5" style={{ borderColor: 'var(--color-secondary)', borderWidth: 2 }}>
          <h3 className="font-display text-lg mb-4" style={{ color: 'var(--color-text-primary)' }}>✏️ Edit Game</h3>
          <div className="flex flex-col gap-3">
            <div>
              <label className="block text-xs font-ui font-semibold mb-1" style={{ color: 'var(--color-text-secondary)' }}>Date & Time</label>
              <input
                type="datetime-local"
                value={editFields.played_at}
                onChange={(e) => setEditFields((f) => ({ ...f, played_at: e.target.value }))}
                className="w-full px-3 py-2 rounded-xl border font-ui text-sm"
                style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-text-primary)' }}
              />
            </div>
            <div>
              <label className="block text-xs font-ui font-semibold mb-1" style={{ color: 'var(--color-text-secondary)' }}>Venue</label>
              <select
                value={editFields.venue_id}
                onChange={(e) => setEditFields((f) => ({ ...f, venue_id: e.target.value }))}
                className="w-full px-3 py-2 rounded-xl border font-ui text-sm"
                style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-text-primary)' }}
              >
                <option value="">No venue</option>
                {editVenues.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-ui font-semibold mb-1" style={{ color: 'var(--color-primary)' }}>
                  {teamLabel(team1)} Score
                </label>
                <input
                  type="number" min="0" max="99"
                  value={editFields.t1_score}
                  onChange={(e) => setEditFields((f) => ({ ...f, t1_score: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl border font-ui text-center text-xl font-bold"
                  style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-primary)' }}
                />
              </div>
              <div>
                <label className="block text-xs font-ui font-semibold mb-1" style={{ color: 'var(--color-secondary)' }}>
                  {teamLabel(team2)} Score
                </label>
                <input
                  type="number" min="0" max="99"
                  value={editFields.t2_score}
                  onChange={(e) => setEditFields((f) => ({ ...f, t2_score: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl border font-ui text-center text-xl font-bold"
                  style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-secondary)' }}
                />
              </div>
            </div>
            {game.game_variant === 'eight_ball' && (
              <div>
                <label className="block text-xs font-ui font-semibold mb-1" style={{ color: 'var(--color-text-secondary)' }}>
                  🎱 Did the loser foul on the 8?
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {[{ key: '', label: 'No — normal finish' }, ...EIGHT_BALL_END_CONDITIONS].map((c) => (
                    <button
                      key={c.key || 'none'}
                      type="button"
                      onClick={() => setEditFields((f) => ({
                        ...f,
                        eight_ball_end_condition: c.key,
                        // Scratching on the 8 means only the 8 was left
                        ...(c.key === 'scratch' ? { balls_remaining: '0' } : {}),
                      }))}
                      className="p-2 rounded-lg border-2 text-xs font-ui transition-all"
                      style={{
                        background: editFields.eight_ball_end_condition === c.key ? 'color-mix(in srgb, var(--color-primary) 12%, transparent)' : 'var(--color-surface)',
                        borderColor: editFields.eight_ball_end_condition === c.key ? 'var(--color-primary)' : 'var(--color-border)',
                        color: 'var(--color-text-primary)',
                      }}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {game.game_variant === 'eight_ball' && (
              <div>
                <label className="block text-xs font-ui font-semibold mb-1" style={{ color: 'var(--color-text-secondary)' }}>
                  🎱 Margin of victory — loser's balls left (0–7, blank to clear)
                </label>
                <input
                  type="number" min="0" max="7"
                  value={editFields.balls_remaining}
                  onChange={(e) => setEditFields((f) => ({ ...f, balls_remaining: e.target.value }))}
                  placeholder="e.g. 3"
                  className="w-full px-3 py-2 rounded-xl border font-ui text-sm"
                  style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-text-primary)' }}
                />
              </div>
            )}
            {editError && (
              <div className="text-sm font-ui p-2 rounded-lg" style={{ background: '#FEE2E2', color: 'var(--color-danger)' }}>
                ⚠️ {editError}
              </div>
            )}
            <div className="flex gap-2">
              <button onClick={() => setEditing(false)} className="btn btn-ghost flex-1">Cancel</button>
              <button onClick={handleEditSave} disabled={editSaving} className="btn btn-primary flex-1">
                {editSaving ? 'Saving...' : '💾 Save Changes'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Comments */}
      <div className="card">
        <CommentSection gameId={game.id} comments={game.comments || []} />
      </div>
    </div>
  );
}
