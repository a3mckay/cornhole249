import React, { useState, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { gamesApi, oddsApi, venuesApi } from '../api';
import { useAuth } from '../hooks/useAuth';
import WeatherBadge from '../components/WeatherBadge';
import CommentSection from '../components/CommentSection';
import OddsBar from '../components/OddsBar';
import ShareButton from '../components/ShareButton';
import { variantLabel, getSport, earlyLossNote, EIGHT_BALL_END_CONDITIONS, gameTypes, customGame, formatLabel } from '../sports';
import { useLeaguePath, useLeague } from '../contexts/LeagueContext';
import { lonerChip, euchreChip, gameFlourish, validateEuchreResult } from '../lib/euchre';
import { TeamChips } from '../components/TeamChips';
import PlacesList from '../components/PlacesList';
import StoredScoreEntry from '../components/StoredScoreEntry';
import { sidesFromGame, sidesError, editPayload } from '../lib/gameEntry';
import { specialLines, statChips, gameSides, hasScores, joinNames } from '../lib/gameScoring';
import { ScoreInput, acceptScoreInput } from '../components/EuchreScoreEntry';

export default function GameDetail() {
  const { id } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const lp = useLeaguePath();
  const { sport, raceToTarget, leagueName } = useLeague();
  const isOutdoor = getSport(sport).outdoor !== false;
  const isEuchre = sport === 'euchre';
  const [game, setGame] = useState(null);
  // A game from the database (Cribbage, …), with the settings it was played under.
  const stored = game?.sport_config || customGame(sport);
  const [odds, setOdds] = useState(null);
  const [loading, setLoading] = useState(true);
  const [deleting, setDeleting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState('');
  const [editVenues, setEditVenues] = useState([]);
  const [editFields, setEditFields] = useState({});
  const [editSides, setEditSides] = useState([]);

  useEffect(() => {
    gamesApi.get(id).then((g) => {
      setGame(g);
      if (!['1v1', '2v2', 'cutthroat'].includes(g.game_type)) return; // odds are for one or two a side
      // Fetch retroactive odds
      const team1 = g.participants.filter((p) => p.team === 1).map((p) => p.user_id);
      const team2 = g.participants.filter((p) => p.team === 2).map((p) => p.user_id);
      oddsApi.calculate({ type: g.game_type, team1, team2, ...(g.game_variant && g.game_type !== 'cutthroat' ? { variant: g.game_variant } : {}) })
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
      // Euchre per-team counts (team-owned; 0 = none recorded).
      team1_loners: t1[0]?.loners ?? 0,
      team1_euchres: t1[0]?.euchres ?? 0,
      team2_loners: t2[0]?.loners ?? 0,
      team2_euchres: t2[0]?.euchres ?? 0,
    });
    if (stored) setEditSides(sidesFromGame(stored, game));
    venuesApi.list().then(setEditVenues).catch(() => {});
    setEditError('');
    setEditing(true);
  };

  // Save, then reload the full game to get fresh participants.
  const saveEdit = async (changes) => {
    setEditSaving(true);
    setEditError('');
    try {
      await gamesApi.update(id, {
        played_at: editFields.played_at ? new Date(editFields.played_at).toISOString() : undefined,
        venue_id: editFields.venue_id || null,
        ...changes,
      });
      setGame(await gamesApi.get(id));
      setEditing(false);
    } catch (err) {
      setEditError(err.response?.data?.error || 'Failed to save');
    } finally {
      setEditSaving(false);
    }
  };

  const handleEditSave = async () => {
    if (stored) {
      const err = sidesError(stored, game.game_type, editSides);
      if (err) { setEditError(err); return; }
      await saveEdit(editPayload(game.game_type, editSides));
      return;
    }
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
    if (isEuchre) {
      const err = validateEuchreResult({
        t1Score: t1s, t2Score: t2s,
        t1Loners: editFields.team1_loners, t1Euchres: editFields.team1_euchres,
        t2Loners: editFields.team2_loners, t2Euchres: editFields.team2_euchres,
      }, { team1: teamLabel(team1), team2: teamLabel(team2) });
      if (err) { setEditError(err); return; }
    }
    await saveEdit({
      t1_score: t1s,
      t2_score: t2s,
      // Correct the ball margin for 8-ball (server applies it to the loser).
      ...(game.game_variant === 'eight_ball'
        ? {
          balls_remaining: editFields.balls_remaining === '' ? null : parseInt(editFields.balls_remaining),
          eight_ball_end_condition: editFields.eight_ball_end_condition || null,
        }
        : {}),
      ...(isEuchre
        ? {
          team1_loners: editFields.team1_loners, team1_euchres: editFields.team1_euchres,
          team2_loners: editFields.team2_loners, team2_euchres: editFields.team2_euchres,
        }
        : {}),
    });
  };

  if (loading) return <div className="text-center py-20 font-ui" style={{ color: 'var(--color-text-secondary)' }}>Loading...</div>;
  if (!game) return null;

  const team1 = game.participants.filter((p) => p.team === 1);
  const team2 = game.participants.filter((p) => p.team === 2);
  // Use first player's score — in 2v2, all teammates share the same team score
  // Stored games can end in a draw, have no scores, or name only the teams.
  const { sides: [side1, side2], winner } = gameSides(game, stored);
  const t1Score = side1.score ?? 0;
  const t2Score = side2.score ?? 0;
  const t1Won = stored ? winner === 1 : team1[0]?.is_winner === 1;
  const t2Won = stored ? winner === 2 : !t1Won;
  const isDraw = !!stored && winner === 0;
  const weather = game.weather || (game.weather_json ? JSON.parse(game.weather_json) : null);

  // Rack-scored = there's a meaningful numeric score to show. Points sports
  // (cornhole) always are; rack sports (pool) only when the league plays
  // race-to-N. Cutthroat is pure win/loss. Otherwise show "Winner" + the
  // loser's balls-left-on-table instead of a number.
  const isCutthroat = game.game_variant === 'cutthroat';
  const rackScored = stored ? hasScores(stored) : getSport(sport).scoreModel === 'points'
    || (raceToTarget != null && !isCutthroat);
  // Loser's balls left on the table (only captured for 8-ball today).
  const loserParticipant = t1Won ? team2[0] : team1[0];
  const loserBalls = loserParticipant?.balls_remaining;

  const teamLabel = (players) => players.map((p) => p.display_name).join(' & ');
  const label1 = stored ? side1.name : teamLabel(team1);
  const label2 = stored ? side2.name : teamLabel(team2);
  // Euchre flourishes: per-team chips + whole-game line (🦨 skunk / 😬 nail-biter).
  const teamChips = (team) => (stored ? statChips(stored, team, team === team1 ? side1.stats : side2.stats) : euchreTeamChips(team));
  const euchreTeamChips = (team) => (isEuchre && team[0]
    ? [lonerChip(team[0].loners || 0), euchreChip(team[0].euchres || 0)].filter(Boolean)
    : []);
  const euchreFlourish = isEuchre
    ? gameFlourish(Math.max(t1Score, t2Score), Math.min(t1Score, t2Score), teamLabel(t1Won ? team2 : team1))
    : null;
  const flourishes = stored ? specialLines(stored, game.participants) : [euchreFlourish].filter(Boolean);
  const isFfa = game.game_type === 'ffa';

  // Score cell: a number for rack/points games; "Winner" + the loser's
  // balls-left for win/loss-only games (single 8-ball, cutthroat, …).
  const renderScore = (isWinner, score) => {
    const color = isWinner ? '#16a34a' : 'var(--color-text-secondary)';
    if (rackScored) {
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
            {game.game_type !== 'cutthroat' && gameTypes(sport).length > 1 && (
              <span className="px-2 py-0.5 rounded-full text-xs font-ui font-bold"
                style={{ background: game.game_type === '1v1' ? '#DBEAFE' : '#F3E8FF', color: game.game_type === '1v1' ? '#1E40AF' : '#7E22CE' }}>
                {stored ? formatLabel(sport, game.game_type) : game.game_type}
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
            text={isFfa
              ? game.participants.map((p) => (rackScored ? `${p.display_name} ${p.score}` : `${p.placement}. ${p.display_name}`)).join(' · ')
              : stored && !rackScored
                ? (isDraw ? `${label1} drew with ${label2}` : `${t1Won ? label1 : label2} beat ${t1Won ? label2 : label1}`)
                : `${label1} ${t1Score}–${t2Score} ${label2}`}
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
        {isFfa ? (
          <PlacesList
            participants={game.participants}
            cfg={stored}
            renderName={(p) => <Link to={lp(`players/${p.user_id}`)} className="hover:underline">{p.display_name}</Link>}
          />
        ) : (
        <div className="grid grid-cols-3 text-center items-center gap-2">
          {/* Team 1 */}
          <div className={`px-2 py-4 rounded-xl ${t1Won ? 'bg-green-50' : ''}`}>
            <TeamName side={side1} lp={lp} />
            <div className="flex justify-center flex-wrap gap-1 mb-2">
              {team1.map((p) => (
                <Link key={p.user_id} to={lp(`players/${p.user_id}`)}>
                  <img src={p.avatar_url} alt={p.display_name} className={`${team1.length > 2 ? 'w-7 h-7' : 'w-10 h-10'} rounded-full border-2`}
                    style={{ borderColor: t1Won ? '#16a34a' : 'var(--color-border)' }}
                    onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${p.display_name}`; }} />
                </Link>
              ))}
            </div>
            <div className="font-ui font-semibold text-sm" style={{ color: 'var(--color-text-primary)' }}>
              {joinNames(team1.map((p) => p.display_name))}
            </div>
            {renderScore(t1Won, t1Score)}
            {t1Won && <div className="text-2xl mt-1">🏆</div>}
            <div className="flex justify-center"><TeamChips chips={teamChips(team1)} /></div>
          </div>

          {/* VS */}
          <div>
            <div className="font-display text-3xl" style={{ color: 'var(--color-text-secondary)' }}>{isDraw ? 'Draw' : 'vs'}</div>
            <div className="text-xs font-ui mt-1" style={{ color: 'var(--color-text-secondary)' }}>
              Season {game.season}
            </div>
          </div>

          {/* Team 2 — cutthroat shows each loser with their 2nd/3rd finish;
              everything else keeps the grouped-team layout. */}
          <div className={`px-2 py-4 rounded-xl ${t2Won ? 'bg-green-50' : ''}`}>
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
                <TeamName side={side2} lp={lp} />
                <div className="flex justify-center flex-wrap gap-1 mb-2">
                  {team2.map((p) => (
                    <Link key={p.user_id} to={lp(`players/${p.user_id}`)}>
                      <img src={p.avatar_url} alt={p.display_name} className={`${team2.length > 2 ? 'w-7 h-7' : 'w-10 h-10'} rounded-full border-2`}
                        style={{ borderColor: t2Won ? '#16a34a' : 'var(--color-border)' }}
                        onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${p.display_name}`; }} />
                    </Link>
                  ))}
                </div>
                <div className="font-ui font-semibold text-sm" style={{ color: 'var(--color-text-primary)' }}>
                  {joinNames(team2.map((p) => p.display_name))}
                </div>
                {renderScore(t2Won, t2Score)}
                {t2Won && <div className="text-2xl mt-1">🏆</div>}
                <div className="flex justify-center"><TeamChips chips={teamChips(team2)} /></div>
              </>
            )}
          </div>
        </div>
        )}

        {flourishes.length > 0 && (
          <div className="flex justify-center flex-wrap gap-2 mt-4 pt-3 border-t" style={{ borderColor: 'var(--color-border)' }}>
            {flourishes.map((line) => (
            <span
              key={line}
              className="px-3 py-1 rounded-full text-sm font-ui font-bold"
              style={{ background: 'color-mix(in srgb, var(--color-primary) 12%, transparent)', color: 'var(--color-primary)' }}
            >
              {line}
            </span>
            ))}
          </div>
        )}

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

      {game.rounds?.length > 0 && stored && (
        <RoundsTable game={game} cfg={stored} names={isFfa ? null : [label1, label2]} />
      )}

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
            {stored ? (
              <StoredScoreEntry
                cfg={stored}
                gameType={game.game_type}
                sides={editSides}
                onChange={setEditSides}
                nameOf={(uid) => game.participants.find((p) => p.user_id === uid)?.display_name}
              />
            ) : (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-ui font-semibold mb-1" style={{ color: 'var(--color-primary)' }}>
                  {teamLabel(team1)} Score
                </label>
                <input
                  {...(isEuchre ? { type: 'text', inputMode: 'numeric', pattern: '[0-9]*' } : { type: 'number', min: '0', max: '99' })}
                  aria-label={`${teamLabel(team1)} score`}
                  value={editFields.t1_score}
                  onChange={(e) => {
                    // Euchre scores are typed 0–13: reject anything higher.
                    const v = isEuchre ? acceptScoreInput(e.target.value) : e.target.value;
                    if (v !== null) setEditFields((f) => ({ ...f, t1_score: v }));
                  }}
                  className="w-full px-3 py-2 rounded-xl border font-ui text-center text-xl font-bold"
                  style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-primary)' }}
                />
              </div>
              <div>
                <label className="block text-xs font-ui font-semibold mb-1" style={{ color: 'var(--color-secondary)' }}>
                  {teamLabel(team2)} Score
                </label>
                <input
                  {...(isEuchre ? { type: 'text', inputMode: 'numeric', pattern: '[0-9]*' } : { type: 'number', min: '0', max: '99' })}
                  aria-label={`${teamLabel(team2)} score`}
                  value={editFields.t2_score}
                  onChange={(e) => {
                    // Euchre scores are typed 0–13: reject anything higher.
                    const v = isEuchre ? acceptScoreInput(e.target.value) : e.target.value;
                    if (v !== null) setEditFields((f) => ({ ...f, t2_score: v }));
                  }}
                  className="w-full px-3 py-2 rounded-xl border font-ui text-center text-xl font-bold"
                  style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-secondary)' }}
                />
              </div>
            </div>
            )}
            {isEuchre && (
              <div className="p-3 rounded-xl border" style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}>
                <div className="text-xs font-ui font-semibold mb-2" style={{ color: 'var(--color-text-secondary)' }}>
                  ♠️ Euchre: winners finish on 10–13, losers 0–9. Loners & euchres (optional):
                </div>
                {[{ team: team1, lk: 'team1_loners', ek: 'team1_euchres' }, { team: team2, lk: 'team2_loners', ek: 'team2_euchres' }].map((t) => (
                  <div key={t.lk} className="mb-2 last:mb-0">
                    <div className="font-ui font-semibold text-sm mb-1 truncate" style={{ color: 'var(--color-text-primary)' }}>{teamLabel(t.team)}</div>
                    <div className="flex items-center gap-x-5 gap-y-2 flex-wrap">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-ui w-[5.75rem] whitespace-nowrap" style={{ color: 'var(--color-text-secondary)' }}>🐺 Loners</span>
                        <ScoreInput size="sm" value={Number(editFields[t.lk]) || 0} emptyValue={0} label={`${teamLabel(t.team)} loners`}
                          onChange={(n) => setEditFields((f) => ({ ...f, [t.lk]: n }))} />
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-ui w-[5.75rem] whitespace-nowrap" style={{ color: 'var(--color-text-secondary)' }}>🛡️ Euchres</span>
                        <ScoreInput size="sm" value={Number(editFields[t.ek]) || 0} emptyValue={0} label={`${teamLabel(t.team)} euchres`}
                          onChange={(n) => setEditFields((f) => ({ ...f, [t.ek]: n }))} />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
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
              <button onClick={handleEditSave} disabled={editSaving || (!!stored && !!sidesError(stored, game.game_type, editSides))} className="btn btn-primary flex-1">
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

/** A named team's name, above whoever played for it. */
function TeamName({ side, lp }) {
  if (!side.team) return null;
  return (
    <Link to={lp(`teams/${side.team.id}`)} className="font-display text-lg leading-tight block mb-2 hover:underline break-words" style={{ color: 'var(--color-text-primary)' }}>
      {side.team.name}
    </Link>
  );
}

/** How the score built up: one column per end, leg or hole. */
function RoundsTable({ game, cfg, names }) {
  const { name, plural } = cfg.rounds || { name: 'Round', plural: 'Rounds' };
  const count = Math.max(...game.rounds.map((r) => r.round_no));
  const rows = names
    ? names.map((label, i) => ({ label, of: (r) => r.team === i + 1 }))
    : game.participants.map((p) => ({ label: p.display_name, of: (r) => r.user_id === p.user_id }));
  return (
    <div className="card mb-5">
      <h3 className="font-display text-lg mb-2" style={{ color: 'var(--color-text-primary)' }}>{plural}</h3>
      <div className="overflow-x-auto">
        <table className="font-ui text-sm tabular-nums" data-testid="rounds-table">
          <thead>
            <tr style={{ color: 'var(--color-text-secondary)' }}>
              <th className="text-left pr-3 pb-1 font-semibold">{name}</th>
              {Array.from({ length: count }, (_, i) => <th key={i + 1} className="px-2 pb-1 font-semibold text-center">{i + 1}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, n) => (
              // eslint-disable-next-line react/no-array-index-key
              <tr key={n} className="border-t" style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-primary)' }}>
                <td className="pr-3 py-1.5 font-semibold"><span className="block max-w-[9rem] truncate">{row.label}</span></td>
                {Array.from({ length: count }, (_, i) => (
                  <td key={i + 1} className="px-2 py-1.5 text-center">{game.rounds.find((r) => r.round_no === i + 1 && row.of(r))?.score ?? '–'}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
