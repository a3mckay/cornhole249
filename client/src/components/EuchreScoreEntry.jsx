import React, { useState } from 'react';
import { TARGET, MAX_WIN, MAX_LOSE, validateEuchreResult, gameFlourish } from '../lib/euchre';

// Euchre result entry (EUCHRE_PLAN.md §2.4): tap the winning team, set the
// losing team's points (0–9), and the winning score defaults to 10 (bump to
// 11–13 after a late march or loner). Loners / euchres per team are optional.
//
// value = { winner: 'team1'|'team2'|null, loserPoints, winnerPoints,
//           t1Loners, t1Euchres, t2Loners, t2Euchres }

export const EMPTY_EUCHRE = {
  winner: null, loserPoints: 0, winnerPoints: TARGET,
  t1Loners: 0, t1Euchres: 0, t2Loners: 0, t2Euchres: 0,
};

/** Team totals for a value (null until a winner is picked). */
export function euchreScores(v) {
  if (!v.winner) return null;
  const t1Won = v.winner === 'team1';
  return {
    t1Score: t1Won ? v.winnerPoints : v.loserPoints,
    t2Score: t1Won ? v.loserPoints : v.winnerPoints,
  };
}

/** Error message for the current entry, or null when it can be saved. */
export function euchreEntryError(v, names) {
  const scores = euchreScores(v);
  if (!scores) return 'Pick the winning team';
  return validateEuchreResult({
    ...scores,
    t1Loners: v.t1Loners, t1Euchres: v.t1Euchres, t2Loners: v.t2Loners, t2Euchres: v.t2Euchres,
  }, names);
}

export function Stepper({ value, onChange, min, max, label, size = 'lg' }) {
  const big = size === 'lg';
  const btn = `${big ? 'w-11 h-11 text-2xl' : 'w-8 h-8 text-lg'} rounded-full border-2 font-display flex items-center justify-center transition-opacity disabled:opacity-30`;
  return (
    <div className="flex items-center gap-3" role="group" aria-label={label}>
      <button type="button" aria-label={`Decrease ${label}`} className={btn}
        style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-primary)', background: 'var(--color-surface)' }}
        disabled={value <= min} onClick={() => onChange(Math.max(min, value - 1))}>−</button>
      <span className={`font-display tabular-nums text-center ${big ? 'text-4xl w-12' : 'text-xl w-7'}`}
        style={{ color: 'var(--color-text-primary)' }} aria-live="polite">{value}</span>
      <button type="button" aria-label={`Increase ${label}`} className={btn}
        style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-primary)', background: 'var(--color-surface)' }}
        disabled={value >= max} onClick={() => onChange(Math.min(max, value + 1))}>+</button>
    </div>
  );
}

export default function EuchreScoreEntry({ team1Name, team2Name, value, onChange }) {
  const [showCounts, setShowCounts] = useState(
    value.t1Loners + value.t1Euchres + value.t2Loners + value.t2Euchres > 0
  );
  const set = (patch) => onChange({ ...value, ...patch });
  const loserName = value.winner === 'team1' ? team2Name : team1Name;
  const winnerName = value.winner === 'team1' ? team1Name : team2Name;
  const error = value.winner ? euchreEntryError(value, { team1: team1Name, team2: team2Name }) : null;
  const flourish = value.winner && !error ? gameFlourish(value.winnerPoints, value.loserPoints, loserName) : null;

  const box = { background: 'var(--color-surface)', borderColor: 'var(--color-border)' };

  return (
    <div className="mb-4">
      {/* Who won? */}
      <div className="text-sm font-ui font-bold mb-2 uppercase tracking-wide" style={{ color: 'var(--color-text-secondary)' }}>Who won?</div>
      <div className="grid grid-cols-2 gap-3 mb-4">
        {[{ key: 'team1', label: team1Name }, { key: 'team2', label: team2Name }].map((w) => (
          <button
            key={w.key}
            type="button"
            onClick={() => set({ winner: w.key })}
            className="p-4 rounded-2xl border-2 text-center transition-all font-display text-lg leading-tight"
            style={{
              background: value.winner === w.key ? 'color-mix(in srgb, var(--color-primary) 10%, transparent)' : 'var(--color-surface)',
              borderColor: value.winner === w.key ? 'var(--color-primary)' : 'var(--color-border)',
              color: 'var(--color-text-primary)',
            }}
          >
            {value.winner === w.key && <span className="mr-1">🏆</span>}{w.label}
          </button>
        ))}
      </div>

      {value.winner && (
        <>
          {/* Losing team's points */}
          <div className="p-4 rounded-2xl border mb-3" style={box}>
            <div className="text-sm font-ui font-semibold mb-2" style={{ color: 'var(--color-text-secondary)' }}>
              {loserName} finished with
            </div>
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <Stepper value={value.loserPoints} min={0} max={MAX_LOSE} label="losing team's points"
                onChange={(n) => set({ loserPoints: n })} />
              <span className="text-xs font-ui" style={{ color: 'var(--color-text-secondary)' }}>points (0–{MAX_LOSE})</span>
            </div>
          </div>

          {/* Winning score — usually 10 */}
          <div className="p-4 rounded-2xl border mb-3" style={box}>
            <div className="text-sm font-ui font-semibold mb-2" style={{ color: 'var(--color-text-secondary)' }}>
              {winnerName}'s final score
            </div>
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <Stepper value={value.winnerPoints} min={TARGET} max={MAX_WIN} label="winning score"
                onChange={(n) => set({ winnerPoints: n })} />
              <span className="text-xs font-ui max-w-[11rem]" style={{ color: 'var(--color-text-secondary)' }}>
                Usually {TARGET}. Went past it with a late march or loner? Bump it up (max {MAX_WIN}).
              </span>
            </div>
          </div>

          {/* Optional loners / euchres */}
          {!showCounts ? (
            <button type="button" onClick={() => setShowCounts(true)}
              className="w-full text-sm font-ui font-semibold py-2 rounded-xl border-2 border-dashed mb-3"
              style={{ borderColor: 'var(--color-border)', color: 'var(--color-primary)' }}>
              + Add loners & euchres (optional)
            </button>
          ) : (
            <div className="p-4 rounded-2xl border mb-3" style={box}>
              <div className="text-sm font-ui font-semibold mb-1" style={{ color: 'var(--color-text-secondary)' }}>
                Loners & euchres (optional)
              </div>
              <div className="text-xs font-ui mb-3" style={{ color: 'var(--color-text-secondary)' }}>
                🐺 Loners = lone hands a team made. 🛡️ Euchres = times a team stopped the callers.
              </div>
              {[
                { name: team1Name, lk: 't1Loners', ek: 't1Euchres' },
                { name: team2Name, lk: 't2Loners', ek: 't2Euchres' },
              ].map((t) => (
                <div key={t.lk} className="mb-3 last:mb-0">
                  <div className="font-ui font-semibold text-sm mb-1.5 truncate" style={{ color: 'var(--color-text-primary)' }}>{t.name}</div>
                  <div className="flex items-center gap-x-5 gap-y-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-ui w-[5.75rem] whitespace-nowrap" style={{ color: 'var(--color-text-secondary)' }}>🐺 Loners</span>
                      <Stepper size="sm" value={value[t.lk]} min={0} max={MAX_WIN} label={`${t.name} loners`} onChange={(n) => set({ [t.lk]: n })} />
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-ui w-[5.75rem] whitespace-nowrap" style={{ color: 'var(--color-text-secondary)' }}>🛡️ Euchres</span>
                      <Stepper size="sm" value={value[t.ek]} min={0} max={6} label={`${t.name} euchres`} onChange={(n) => set({ [t.ek]: n })} />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Result preview */}
          <div className="px-3 py-2 rounded-xl text-sm font-ui flex items-center justify-between gap-2 flex-wrap"
            style={{ background: 'color-mix(in srgb, var(--color-primary) 8%, transparent)', border: '1px solid color-mix(in srgb, var(--color-primary) 20%, transparent)', color: 'var(--color-text-primary)' }}>
            <span>
              Result: <strong>{winnerName}</strong> {value.winnerPoints} – {value.loserPoints} {loserName}
            </span>
            {flourish && <span className="font-semibold" style={{ color: 'var(--color-primary)' }}>{flourish}</span>}
          </div>
          {error && (
            <div className="text-sm font-ui p-2 rounded-lg mt-2" role="alert" style={{ background: '#FEE2E2', color: 'var(--color-danger)' }}>
              {error}
            </div>
          )}
        </>
      )}
    </div>
  );
}
