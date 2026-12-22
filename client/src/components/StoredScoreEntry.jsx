import React from 'react';
import { ScoreInput } from './EuchreScoreEntry';
import { scoreError, specialsFor, placesFor, placeLabel } from '../lib/gameScoring';

// Result entry for games stored in the database (Cribbage, …). One row per
// player, or per pair for partners: who, their score, and any extra stats. The
// winner, places and special results are worked out from the scores as you type.
//
// Form state lives in lib/gameEntry.js. `renderPicker(sideIndex, memberIndex)`
// draws the player dropdown; without it the names are fixed (editing a saved
// game, or logging one inside a series).

const MAX_TYPED = 99999;

function StatToggle({ stat, value, onChange, who }) {
  const on = !!value;
  if (stat.kind === 'counter') {
    return (
      <div className="flex items-center gap-2">
        <span className="text-sm font-ui" style={{ color: 'var(--color-text-secondary)' }}>{stat.emoji} {stat.name}</span>
        <ScoreInput size="sm" value={value || 0} emptyValue={0} max={stat.max ?? 999} label={`${who}: ${stat.name}`} onChange={onChange} />
      </div>
    );
  }
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={`${who}: ${stat.name}`}
      onClick={() => onChange(on ? 0 : 1)}
      className="px-3 py-1.5 rounded-full border-2 text-sm font-ui font-semibold transition-colors"
      style={{
        borderColor: on ? 'var(--color-secondary)' : 'var(--color-border)',
        background: on ? 'color-mix(in srgb, var(--color-secondary) 18%, transparent)' : 'transparent',
        color: on ? 'var(--color-text-primary)' : 'var(--color-text-secondary)',
      }}
    >
      {on ? '✓' : '+'} {stat.emoji} {stat.name}
    </button>
  );
}

export default function StoredScoreEntry({ cfg, gameType, sides, onChange, nameOf, renderPicker }) {
  const pairs = gameType === '2v2';
  const isFfa = gameType === 'ffa';
  const { winMin, winMax } = cfg.scoring;
  // Games won on an exact score get a one-tap button for it.
  const winScore = winMin != null && winMin === winMax ? winMin : null;

  const setSide = (i, patch) => onChange(sides.map((s, n) => (n === i ? { ...s, ...patch } : s)));
  const markWinner = (i) => onChange(sides.map((s, n) => {
    if (n === i) return { ...s, score: winScore };
    return s.score === winScore ? { ...s, score: '' } : s;
  }));
  const setStat = (i, m, key, value) => setSide(i, {
    stats: sides[i].stats.map((st, n) => (n === m ? { ...st, [key]: value } : st)),
  });

  const sideName = (side, i) => side.players.map(nameOf).filter(Boolean).join(' & ')
    || (pairs ? `Team ${i + 1}` : `Player ${i + 1}`);

  const scores = sides.map((s) => s.score);
  const complete = scores.every((n) => n !== '' && n != null);
  const error = complete ? scoreError(cfg, scores, gameType) : null;
  const places = complete && !error ? placesFor(scores) : null;
  const order = places && sides.map((_, i) => i).sort((a, b) => places[a] - places[b]);
  const worst = (i) => (places[i] === 1 ? null : specialsFor(cfg, scores[i])[0]);

  return (
    <div className="mb-4">
      {sides.map((side, i) => (
        // Rows are positions on the form, so the index is their identity.
        // eslint-disable-next-line react/no-array-index-key
        <div key={i} className="p-3 rounded-2xl border mb-3" style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}>
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-ui font-bold uppercase tracking-wide" style={{ color: 'var(--color-primary)' }}>
              {pairs ? `Team ${i + 1}` : `Player ${i + 1}`}
            </span>
            {isFfa && renderPicker && sides.length > cfg.ffa.min && (
              <button type="button" onClick={() => onChange(sides.filter((_, n) => n !== i))}
                className="text-xs font-ui underline" style={{ color: 'var(--color-text-secondary)' }}>
                Remove
              </button>
            )}
          </div>

          {renderPicker ? (
            <div className="flex gap-2 flex-wrap">
              {side.players.map((_, m) => (
                // eslint-disable-next-line react/no-array-index-key
                <div key={m} className="flex-1 min-w-[140px]">{renderPicker(i, m)}</div>
              ))}
            </div>
          ) : (
            <div className="font-display text-lg leading-tight" style={{ color: 'var(--color-text-primary)' }}>{sideName(side, i)}</div>
          )}

          <div className="flex items-center gap-3 mt-3">
            <ScoreInput value={side.score} max={MAX_TYPED} label={`${sideName(side, i)} score`} onChange={(n) => setSide(i, { score: n })} />
            {winScore != null && (
              <button
                type="button"
                onClick={() => markWinner(i)}
                aria-pressed={side.score === winScore}
                aria-label={`${sideName(side, i)} won with ${winScore}`}
                className="h-14 px-4 rounded-xl border-2 font-display text-lg transition-colors"
                style={{
                  borderColor: side.score === winScore ? 'var(--color-primary)' : 'var(--color-border)',
                  background: side.score === winScore ? 'color-mix(in srgb, var(--color-primary) 10%, transparent)' : 'transparent',
                  color: 'var(--color-text-primary)',
                }}
              >
                🏆 {winScore}
              </button>
            )}
          </div>

          {cfg.stats.length > 0 && (
            <div className="flex gap-2 flex-wrap mt-3">
              {side.players.flatMap((id, m) => cfg.stats
                .filter((stat) => m === 0 || stat.owner === 'player')
                .map((stat) => {
                  const who = stat.owner === 'player' ? (nameOf(id) || `Player ${pairs ? m + 1 : i + 1}`) : sideName(side, i);
                  return (
                    <div key={`${m}-${stat.key}`} className="flex items-center gap-2">
                      {pairs && stat.owner === 'player' && <span className="text-xs font-ui" style={{ color: 'var(--color-text-secondary)' }}>{who}</span>}
                      <StatToggle stat={stat} who={who} value={side.stats[m]?.[stat.key]} onChange={(v) => setStat(i, m, stat.key, v)} />
                    </div>
                  );
                }))}
            </div>
          )}
        </div>
      ))}

      {isFfa && renderPicker && sides.length < cfg.ffa.max && (
        <button type="button" onClick={() => onChange([...sides, { players: [''], score: '', stats: [{}] }])}
          className="w-full text-sm font-ui font-semibold py-2 rounded-xl border-2 border-dashed mb-3"
          style={{ borderColor: 'var(--color-border)', color: 'var(--color-primary)' }}>
          + Add a player
        </button>
      )}

      {order && (
        <div className="px-3 py-2 rounded-xl text-sm font-ui" data-testid="live-result"
          style={{ background: 'color-mix(in srgb, var(--color-primary) 8%, transparent)', border: '1px solid color-mix(in srgb, var(--color-primary) 20%, transparent)', color: 'var(--color-text-primary)' }}>
          {order.map((i) => {
            const special = worst(i);
            return (
              <div key={sideName(sides[i], i)} className="flex items-center justify-between gap-2 py-0.5">
                <span className="min-w-0 truncate">
                  {isFfa ? placeLabel(places[i]) : (places[i] === 1 ? '🏆' : '')} <strong>{sideName(sides[i], i)}</strong>
                </span>
                <span className="flex items-center gap-2 flex-shrink-0">
                  {special && <span className="font-semibold" style={{ color: 'var(--color-primary)' }}>{special.emoji} {special.name}</span>}
                  <span className="font-display text-base tabular-nums">{scores[i]}</span>
                </span>
              </div>
            );
          })}
        </div>
      )}
      {error && (
        <div className="text-sm font-ui p-2 rounded-lg" role="alert" style={{ background: '#FEE2E2', color: 'var(--color-danger)' }}>
          {error}
        </div>
      )}
    </div>
  );
}
