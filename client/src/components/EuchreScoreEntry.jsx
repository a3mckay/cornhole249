import React, { useState } from 'react';
import { TARGET, MAX_WIN, MAX_LOSE, validateEuchreResult, gameFlourish } from '../lib/euchre';

// Euchre result entry (EUCHRE_PLAN.md §2.4): tap the winning team, type the
// losing team's points (0–9), and the winning score defaults to 10 (type
// 11–13 after a late march or loner). Loners / euchres per team are optional.
// Every box is typed, not stepped; anything above 13 is rejected as it's typed.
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
  // Typed boxes can be blank, or put the picked winner below the losers —
  // check against the pick before the generic rules (which only see scores).
  if (v.loserPoints === '' || v.loserPoints == null) return "Enter the losing team's points";
  if (v.winnerPoints === '' || v.winnerPoints == null) return 'Enter the winning score';
  if (v.winnerPoints < TARGET) return `The winning team must reach ${TARGET}`;
  if (v.loserPoints > MAX_LOSE) return `The losing team must finish on ${MAX_LOSE} or fewer`;
  return validateEuchreResult({
    ...scores,
    t1Loners: v.t1Loners, t1Euchres: v.t1Euchres, t2Loners: v.t2Loners, t2Euchres: v.t2Euchres,
  }, names);
}

/**
 * What a score box keeps when someone types `raw`: the cleaned digits ('' when
 * cleared), or null to reject the keystroke (not digits, or above `max`).
 * `negative` also allows a minus sign, on its own while the number is typed.
 */
export function acceptScoreInput(raw, max = MAX_WIN, negative = false) {
  const s = String(raw).trim();
  if (negative && s.startsWith('-')) {
    const rest = acceptScoreInput(s.slice(1), max);
    return rest === null ? null : (rest === '0' ? '0' : `-${rest}`);
  }
  if (!/^\d*$/.test(s)) return null;
  if (s === '') return '';
  const n = Number(s);
  return n > max ? null : String(n); // String(n) drops leading zeros: "07" → "7"
}

/**
 * Type-in number box for a euchre score or count. Anything that isn't digits,
 * or is above `max`, is rejected: the box keeps its previous value. A cleared
 * box reports `emptyValue` ('' for scores, so a missing score is flagged; 0
 * for the optional counts) but stays blank while the person types.
 */
export function ScoreInput({ value, onChange, max = MAX_WIN, label, emptyValue = '', size = 'lg', negative = false, disabled = false }) {
  const big = size === 'lg';
  const fromValue = value === '' || value == null ? '' : String(value);
  const [draft, setDraft] = useState(fromValue);
  // Follow the parent when it changes the value itself (e.g. a reset).
  const blank = (t) => t === '' || t === '-';
  const draftValue = blank(draft) ? emptyValue : Number(draft);
  const shown = draftValue === value ? draft : fromValue;
  return (
    <input
      type="text"
      // Number pads on phones often have no minus key.
      inputMode={negative ? 'text' : 'numeric'}
      pattern={negative ? '-?[0-9]*' : '[0-9]*'}
      autoComplete="off"
      disabled={disabled}
      aria-label={label}
      value={shown}
      onFocus={(e) => e.target.select()}
      onChange={(e) => {
        const next = acceptScoreInput(e.target.value, max, negative);
        if (next === null) return;
        setDraft(next);
        onChange(blank(next) ? emptyValue : Number(next));
      }}
      className={`font-display tabular-nums text-center rounded-xl border-2 ${big ? 'text-4xl w-20 h-14' : 'text-xl w-14 h-10'}`}
      style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-primary)', background: 'var(--color-surface)' }}
    />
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
              <ScoreInput value={value.loserPoints} label="Losing team's points"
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
              <ScoreInput value={value.winnerPoints} label="Winning score"
                onChange={(n) => set({ winnerPoints: n })} />
              <span className="text-xs font-ui max-w-[11rem]" style={{ color: 'var(--color-text-secondary)' }}>
                Usually {TARGET}. Went past it with a late march or loner? Type it in (max {MAX_WIN}).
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
                      <ScoreInput size="sm" value={value[t.lk]} emptyValue={0} label={`${t.name} loners`} onChange={(n) => set({ [t.lk]: n })} />
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-ui w-[5.75rem] whitespace-nowrap" style={{ color: 'var(--color-text-secondary)' }}>🛡️ Euchres</span>
                      <ScoreInput size="sm" value={value[t.ek]} emptyValue={0} label={`${t.name} euchres`} onChange={(n) => set({ [t.ek]: n })} />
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
