import React, { useState, useEffect } from 'react';
import { usersApi, oddsApi } from '../api';
import OddsBar from '../components/OddsBar';
import UpgradeModal from '../components/UpgradeModal';
import { useLeague } from '../contexts/LeagueContext';
import { sportFormats, formatLabel, POOL_VARIANT_LABELS } from '../sports';

// Pool odds are per game. Cutthroat is three players, so it isn't a matchup here.
const POOL_GAMES = ['eight_ball', 'nine_ball', 'straight_pool'];

export default function Odds() {
  const { leagueId, sport } = useLeague();
  // Only the formats this sport plays (partners-only → 2v2, no toggle).
  const formats = sportFormats(sport);
  const [players, setPlayers] = useState([]);
  const [gameType, setGameType] = useState(formats[0]);
  const isPool = sport === 'pool';
  const [variant, setVariant] = useState(POOL_GAMES[0]);
  // The sport loads asynchronously — snap to a format it actually plays.
  useEffect(() => {
    if (!formats.includes(gameType)) { setGameType(formats[0]); setResult(null); }
  }, [formats.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const [t1p1, setT1p1] = useState('');
  const [t1p2, setT1p2] = useState('');
  const [t2p1, setT2p1] = useState('');
  const [t2p2, setT2p2] = useState('');
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [proGated, setProGated] = useState(false);

  useEffect(() => { usersApi.list().then(setPlayers); }, []);

  // All selected IDs except the one currently held by this slot
  const takenExcept = (ownValue) =>
    new Set([t1p1, t1p2, t2p1, t2p2].filter((v) => v && v !== ownValue).map(Number));

  // When a slot changes, clear any other slot that had the same player
  const setAndDedup = (setter, newVal) => {
    if (!newVal) { setter(''); setResult(null); return; }
    if (t1p1 === newVal && setter !== setT1p1) setT1p1('');
    if (t1p2 === newVal && setter !== setT1p2) setT1p2('');
    if (t2p1 === newVal && setter !== setT2p1) setT2p1('');
    if (t2p2 === newVal && setter !== setT2p2) setT2p2('');
    setter(newVal);
    setResult(null);
  };

  const handleCalculate = async () => {
    const team1 = gameType === '1v1' ? [parseInt(t1p1)] : [parseInt(t1p1), parseInt(t1p2)];
    const team2 = gameType === '1v1' ? [parseInt(t2p1)] : [parseInt(t2p1), parseInt(t2p2)];

    if (team1.some(isNaN) || team2.some(isNaN)) {
      setError('Select all players');
      return;
    }

    setError(null);
    setLoading(true);
    try {
      const data = await oddsApi.calculate({ type: gameType, team1, team2, ...(isPool ? { variant } : {}) });
      setResult(data);
    } catch (e) {
      if (e.response?.data?.upgrade) { setProGated(true); return; }
      setError(e.response?.data?.error || 'Calculation failed');
    } finally {
      setLoading(false);
    }
  };

  const getTeamLabel = (ids) => {
    return ids.map((id) => players.find((p) => p.id === parseInt(id))?.display_name).filter(Boolean).join(' & ');
  };

  const PlayerSelect = ({ value, setter, label }) => {
    const taken = takenExcept(value);
    return (
      <select
        value={value}
        onChange={(e) => setAndDedup(setter, e.target.value)}
        className="px-3 py-2 rounded-xl border font-ui text-sm flex-1"
        style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-text-primary)' }}
      >
        <option value="">{label}</option>
        {players.map((p) => (
          <option key={p.id} value={p.id} disabled={taken.has(p.id)}>
            {p.display_name} (Elo {Math.round(p.elo_rating)})
          </option>
        ))}
      </select>
    );
  };

  if (!formats.length) {
    return (
      <div className="card max-w-xl mx-auto text-center py-12 font-ui" style={{ color: 'var(--color-text-secondary)' }}>
        Odds compare two sides, and this league doesn't play a two-sided format.
      </div>
    );
  }

  if (proGated) {
    return (
      <div className="max-w-sm mx-auto mt-16 text-center">
        <UpgradeModal open leagueId={leagueId} feature="Matchup Odds" onClose={() => {}} />
        <div className="text-4xl mb-3">🎲</div>
        <h1 className="font-display text-2xl mb-2" style={{ color: 'var(--color-text-primary)' }}>Matchup Odds is a Pro feature</h1>
        <p className="text-sm font-ui" style={{ color: 'var(--color-text-secondary)' }}>
          Upgrade this league to unlock win probability calculations.
        </p>
      </div>
    );
  }

  return (
    <div className="max-w-xl mx-auto">
      <h1 className="font-display text-4xl mb-2" style={{ color: 'var(--color-text-primary)' }}>
        Matchup Odds
      </h1>
      <p className="font-ui mb-6" style={{ color: 'var(--color-text-secondary)' }}>
        Calculate predicted win probability for any matchup based on Elo ratings, plus the head-to-head record.
      </p>

      <div className="card">
        {/* Which pool game: each has its own odds */}
        {isPool && (
        <div className="flex rounded-full overflow-hidden border mb-3 w-fit" style={{ borderColor: 'var(--color-border)' }}>
          {POOL_GAMES.map((v) => (
            <button key={v} onClick={() => { setVariant(v); setResult(null); }}
              className="px-4 py-1.5 font-ui font-semibold text-sm transition-colors"
              style={{ background: variant === v ? 'var(--color-primary)' : 'var(--color-surface)', color: variant === v ? 'white' : 'var(--color-text-secondary)' }}>
              {POOL_VARIANT_LABELS[v].label}
            </button>
          ))}
        </div>
        )}

        {/* Type toggle (only when the sport plays more than one format) */}
        {formats.length > 1 && (
        <div className="flex rounded-full overflow-hidden border mb-5 w-fit" style={{ borderColor: 'var(--color-border)' }}>
          {formats.map((t) => (
            <button key={t} onClick={() => { setGameType(t); setResult(null); }}
              className="px-6 py-1.5 font-ui font-semibold text-sm transition-colors"
              style={{ background: gameType === t ? 'var(--color-primary)' : 'var(--color-surface)', color: gameType === t ? 'white' : 'var(--color-text-secondary)' }}>
              {formatLabel(sport, t)}
            </button>
          ))}
        </div>
        )}

        {/* Team 1 */}
        <div className="mb-4">
          <div className="text-sm font-ui font-bold mb-2 uppercase tracking-wide" style={{ color: 'var(--color-primary)' }}>Team 1</div>
          <div className="flex gap-2 flex-wrap">
            <PlayerSelect value={t1p1} setter={setT1p1} label="Player 1" />
            {gameType === '2v2' && <PlayerSelect value={t1p2} setter={setT1p2} label="Player 2" />}
          </div>
        </div>

        <div className="text-center font-display text-2xl mb-4" style={{ color: 'var(--color-text-secondary)' }}>vs</div>

        {/* Team 2 */}
        <div className="mb-5">
          <div className="text-sm font-ui font-bold mb-2 uppercase tracking-wide" style={{ color: 'var(--color-secondary)' }}>Team 2</div>
          <div className="flex gap-2 flex-wrap">
            <PlayerSelect value={t2p1} setter={setT2p1} label="Player 1" />
            {gameType === '2v2' && <PlayerSelect value={t2p2} setter={setT2p2} label="Player 2" />}
          </div>
        </div>

        {error && <div className="text-sm font-ui mb-3 p-2 rounded-xl" style={{ background: '#FEE2E2', color: 'var(--color-danger)' }}>{error}</div>}

        <button
          onClick={handleCalculate}
          disabled={loading}
          className="btn btn-primary w-full"
        >
          {loading ? 'Calculating...' : '🎲 Calculate Odds'}
        </button>
      </div>

      {result && (
        <div className="mt-5">
          <OddsBar
            odds={result}
            team1Label={getTeamLabel([t1p1, t1p2])}
            team2Label={getTeamLabel([t2p1, t2p2])}
          />
        </div>
      )}
    </div>
  );
}
