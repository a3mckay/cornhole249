import React, { useState } from 'react';
import { ScoreInput } from './EuchreScoreEntry';
import { judge, specialsFor, placeLabel, hasScores } from '../lib/gameScoring';
import { blankSide, sidesComplete, withPlayers, pickedPlayers } from '../lib/gameEntry';

// Result entry for games stored in the database (Cribbage, …). One row per
// player, pair or team: who, how they did, and any extra stats. The winner,
// places and special results are worked out as you type.
//
// Form state lives in lib/gameEntry.js. `renderPicker(sideIndex, memberIndex)`
// draws the player dropdown; without it the names are fixed (editing a saved
// game, or logging one inside a series). Whole teams are picked from `roster`
// (everyone in the league) and `teams` (its named teams) instead.

const MAX_TYPED = 99999;
const muted = { color: 'var(--color-text-secondary)' };
const field = { background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-text-primary)' };
const chosen = (on) => ({
  borderColor: on ? 'var(--color-primary)' : 'var(--color-border)',
  background: on ? 'color-mix(in srgb, var(--color-primary) 10%, transparent)' : 'transparent',
  color: 'var(--color-text-primary)',
});

function StatToggle({ stat, value, onChange, who }) {
  const on = !!value;
  if (stat.kind === 'counter') {
    return (
      <div className="flex items-center gap-2">
        <span className="text-sm font-ui" style={muted}>{stat.emoji} {stat.name}</span>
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

/** A named team (if the game has them) and who played for it, tapped on or off. */
function TeamPicker({ cfg, index, side, other, teams, roster, taken, nameOf, onChange }) {
  const { named, max } = cfg.team;
  const team = teams.find((t) => t.id === side.teamId);
  const regulars = (team?.members || []).map((m) => m.user_id);
  const shown = [...regulars, ...side.players.filter((id) => !regulars.includes(id))].filter((id) => !taken.has(id));
  const rest = roster.filter((p) => !shown.includes(p.id) && !taken.has(p.id) && !p.frozen_at);
  const full = side.players.length >= max;
  const toggle = (id) => {
    if (!id) return;
    if (side.players.includes(id)) onChange(withPlayers(side, side.players.filter((p) => p !== id)));
    else if (!full) onChange(withPlayers(side, [...side.players, id]));
  };
  const everyone = shown.length > 1 && shown.length <= max && side.players.length < shown.length;

  return (
    <div>
      {named && (
        <select
          aria-label={`Team ${index + 1}`}
          value={side.teamId}
          onChange={(e) => onChange({ ...withPlayers(side, []), teamId: Number(e.target.value) || '' })}
          className="px-3 py-2 rounded-xl border font-ui text-sm w-full mb-2"
          style={field}
        >
          <option value="">Pick a team</option>
          {teams.filter((t) => t.id !== other.teamId).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      )}
      {(!named || side.teamId) && (
        <>
          <div className="flex items-baseline justify-between mb-1">
            <span className="text-xs font-ui font-semibold" style={muted}>
              Who played?{named ? ' (optional)' : ''} {side.players.length > 0 && `${side.players.length} picked`}
            </span>
            {everyone && (
              <button type="button" onClick={() => onChange(withPlayers(side, shown))} className="text-xs font-ui underline" style={{ color: 'var(--color-primary)' }}>
                Everyone
              </button>
            )}
          </div>
          <div className="flex gap-1.5 flex-wrap">
            {shown.map((id) => {
              const on = side.players.includes(id);
              return (
                <button key={id} type="button" aria-pressed={on} disabled={!on && full} onClick={() => toggle(id)}
                  className="px-3 py-1.5 rounded-full border-2 text-sm font-ui font-semibold disabled:opacity-40" style={chosen(on)}>
                  {on ? '✓ ' : ''}{nameOf(id) || team?.members.find((m) => m.user_id === id)?.display_name}
                </button>
              );
            })}
          </div>
          {!full && rest.length > 0 && (
            <select aria-label={`Add a player to team ${index + 1}`} value="" onChange={(e) => toggle(Number(e.target.value))}
              className="px-3 py-2 rounded-xl border font-ui text-sm w-full mt-2" style={field}>
              <option value="">{shown.length ? '+ Add someone else' : '+ Add a player'}</option>
              {rest.map((p) => <option key={p.id} value={p.id}>{p.display_name}</option>)}
            </select>
          )}
        </>
      )}
    </div>
  );
}

/** Ends, legs, holes…: one line per round, one box per side. */
function RoundsGrid({ cfg, sides, names, onChange }) {
  const { name, plural, max } = cfg.rounds;
  const count = sides[0].rounds.length;
  const resize = (n) => onChange(sides.map((s) => ({ ...s, rounds: Array.from({ length: n }, (_, r) => s.rounds[r] ?? '') })));
  const set = (i, r, value) => onChange(sides.map((s, n) => (n === i ? { ...s, rounds: s.rounds.map((v, k) => (k === r ? value : v)) } : s)));
  return (
    <div className="p-3 rounded-2xl border mb-3" style={field}>
      <div className="overflow-x-auto">
        <table className="font-ui text-sm" data-testid="rounds">
          <thead>
            <tr>
              <th className="text-left pr-3 pb-2 font-semibold" style={muted}>{name}</th>
              {names.map((n, i) => (
                // eslint-disable-next-line react/no-array-index-key
                <th key={i} className="px-1 pb-2 font-semibold"><span className="block w-24 truncate">{n}</span></th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: count }, (_, r) => (
              // eslint-disable-next-line react/no-array-index-key
              <tr key={r}>
                <td className="pr-3 py-1" style={muted}>{r + 1}</td>
                {sides.map((s, i) => (
                  // eslint-disable-next-line react/no-array-index-key
                  <td key={i} className="px-1 py-1 text-center">
                    <ScoreInput size="sm" value={s.rounds[r]} max={MAX_TYPED} negative={!!cfg.scoring.negatives}
                      label={`${names[i]}, ${name.toLowerCase()} ${r + 1}`} onChange={(n) => set(i, r, n)} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex gap-4 mt-2 text-sm font-ui font-semibold">
        {count < max && <button type="button" onClick={() => resize(count + 1)} style={{ color: 'var(--color-primary)' }}>+ Add {name.toLowerCase()}</button>}
        {count > 1 && <button type="button" onClick={() => resize(count - 1)} style={muted}>Remove last</button>}
      </div>
      {cfg.rounds.total === 'won' && (
        <p className="text-xs font-ui mt-2" style={muted}>
          The final score is how many {plural.toLowerCase()} each side won. The {cfg.rounds.best === 'low' ? 'lower' : 'higher'} number takes the {name.toLowerCase()}.
        </p>
      )}
    </div>
  );
}

export default function StoredScoreEntry({ cfg, gameType, sides, onChange, nameOf, renderPicker, teams = [], roster = [] }) {
  const pairs = gameType === '2v2';
  const isTeam = gameType === 'team';
  const isFfa = gameType === 'ffa';
  const scored = hasScores(cfg);
  const ordered = cfg.result === 'places' && isFfa; // give everyone a place
  const byRound = !!sides[0]?.rounds;
  const { winMin, winMax, negatives, ties } = cfg.scoring;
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
  // Win/loss only: one tap says who won. More than one winner is a draw.
  const winners = sides.map((s) => s.place === 1);
  const isDraw = winners.filter(Boolean).length > 1;
  const pickWinners = (on) => onChange(sides.map((s, n) => ({ ...s, place: on.some(Boolean) ? (on[n] ? 1 : 2) : '' })));

  const fallback = (i) => (pairs || isTeam ? `Team ${i + 1}` : `Player ${i + 1}`);
  const sideName = (side, i) => {
    const team = side.teamName || teams.find((t) => t.id === side.teamId)?.name;
    if (team) return team;
    const names = side.players.map(nameOf).filter(Boolean);
    return (isTeam && names.length > 2 ? `${names[0]} + ${names.length - 1}` : names.join(' & ')) || fallback(i);
  };
  const names = sides.map(sideName);
  // A whole team's stats would fill the screen, so they open on request.
  const [opened, setOpened] = useState({});
  const statsOpen = (side, i) => !isTeam || opened[i] || side.stats.some((st) => Object.values(st).some(Boolean));

  const verdict = sidesComplete(sides) ? judge(cfg, gameType, sides) : null;
  const { error, scores, places, draw } = verdict || {};
  const order = places && sides.map((_, i) => i).sort((a, b) => places[a] - places[b]);
  const worst = (i) => (places[i] === 1 ? null : specialsFor(cfg, scores[i])[0]);

  const teamStats = isFfa ? [] : cfg.stats.filter((s) => s.owner === 'team');
  const playerStats = isFfa ? cfg.stats : cfg.stats.filter((s) => s.owner === 'player');

  return (
    <div className="mb-4">
      {sides.map((side, i) => (
        // Rows are positions on the form, so the index is their identity.
        // eslint-disable-next-line react/no-array-index-key
        <div key={i} className="p-3 rounded-2xl border mb-3" style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}>
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-ui font-bold uppercase tracking-wide" style={{ color: 'var(--color-primary)' }}>
              {fallback(i)}
            </span>
            {isFfa && renderPicker && sides.length > cfg.ffa.min && (
              <button type="button" onClick={() => onChange(sides.filter((_, n) => n !== i))}
                className="text-xs font-ui underline" style={muted}>
                Remove
              </button>
            )}
          </div>

          {renderPicker && isTeam ? (
            <TeamPicker cfg={cfg} index={i} side={side} other={sides[1 - i]} teams={teams} roster={roster} nameOf={nameOf}
              taken={new Set(pickedPlayers([sides[1 - i]]))} onChange={(s) => setSide(i, s)} />
          ) : renderPicker ? (
            <div className="flex gap-2 flex-wrap">
              {side.players.map((_, m) => (
                // eslint-disable-next-line react/no-array-index-key
                <div key={m} className="flex-1 min-w-[140px]">{renderPicker(i, m)}</div>
              ))}
            </div>
          ) : (
            <div className="font-display text-lg leading-tight" style={{ color: 'var(--color-text-primary)' }}>{names[i]}</div>
          )}

          {scored && !byRound && (
            <div className="flex items-center gap-3 mt-3">
              <ScoreInput value={side.score} max={MAX_TYPED} negative={!!negatives} label={`${names[i]} score`} onChange={(n) => setSide(i, { score: n })} />
              {winScore != null && (
                <button
                  type="button"
                  onClick={() => markWinner(i)}
                  aria-pressed={side.score === winScore}
                  aria-label={`${names[i]} won with ${winScore}`}
                  className="h-14 px-4 rounded-xl border-2 font-display text-lg transition-colors"
                  style={chosen(side.score === winScore)}
                >
                  🏆 {winScore}
                </button>
              )}
            </div>
          )}
          {ordered && (
            <label className="flex items-center gap-2 mt-3 text-sm font-ui" style={muted}>
              Finished
              <select aria-label={`${names[i]} finished`} value={side.place} onChange={(e) => setSide(i, { place: Number(e.target.value) || '' })}
                className="px-3 py-2 rounded-xl border font-ui text-sm" style={field}>
                <option value="">Pick a place</option>
                {sides.map((_, n) => (
                  // eslint-disable-next-line react/no-array-index-key
                  <option key={n} value={n + 1}>{placeLabel(n + 1)}</option>
                ))}
              </select>
            </label>
          )}
          {!scored && !ordered && (
            <button type="button" aria-pressed={winners[i] && !isDraw} aria-label={`${names[i]} won`}
              // In a free-for-all that allows ties, several people can share it.
              onClick={() => pickWinners(isFfa && ties ? winners.map((w, n) => (n === i ? !w : w)) : winners.map((_, n) => n === i))}
              className="h-12 px-4 mt-3 rounded-xl border-2 font-display text-lg transition-colors" style={chosen(winners[i] && (isFfa || !isDraw))}>
              🏆 Won
            </button>
          )}

          {(teamStats.length > 0 || (playerStats.length > 0 && !isTeam)) && (
            <div className="flex gap-2 flex-wrap mt-3">
              {teamStats.map((stat) => (
                <StatToggle key={stat.key} stat={stat} who={names[i]} value={side.teamStats[stat.key]}
                  onChange={(v) => setSide(i, { teamStats: { ...side.teamStats, [stat.key]: v } })} />
              ))}
              {!isTeam && side.players.flatMap((id, m) => playerStats.map((stat) => {
                const who = nameOf(id) || `Player ${pairs ? m + 1 : i + 1}`;
                return (
                  <div key={`${m}-${stat.key}`} className="flex items-center gap-2">
                    {pairs && <span className="text-xs font-ui" style={muted}>{who}</span>}
                    <StatToggle stat={stat} who={who} value={side.stats[m]?.[stat.key]} onChange={(v) => setStat(i, m, stat.key, v)} />
                  </div>
                );
              }))}
            </div>
          )}

          {isTeam && playerStats.length > 0 && side.players.length > 0 && (statsOpen(side, i) ? (
            <div className="mt-3 flex flex-col gap-2">
              {side.players.map((id, m) => (
                <div key={id} className="border-t pt-2" style={{ borderColor: 'var(--color-border)' }}>
                  <div className="text-sm font-ui font-semibold mb-1" style={{ color: 'var(--color-text-primary)' }}>{nameOf(id)}</div>
                  <div className="flex gap-x-4 gap-y-2 flex-wrap">
                    {playerStats.map((stat) => (
                      <StatToggle key={stat.key} stat={stat} who={nameOf(id)} value={side.stats[m]?.[stat.key]} onChange={(v) => setStat(i, m, stat.key, v)} />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <button type="button" onClick={() => setOpened({ ...opened, [i]: true })} aria-label={`Add player stats for ${names[i]}`}
              className="mt-3 text-sm font-ui font-semibold underline" style={{ color: 'var(--color-primary)' }}>
              + Add player stats
            </button>
          ))}
        </div>
      ))}

      {isFfa && renderPicker && sides.length < cfg.ffa.max && (
        <button type="button" onClick={() => onChange([...sides, { ...blankSide(1), rounds: byRound ? sides[0].rounds.map(() => '') : null }])}
          className="w-full text-sm font-ui font-semibold py-2 rounded-xl border-2 border-dashed mb-3"
          style={{ borderColor: 'var(--color-border)', color: 'var(--color-primary)' }}>
          + Add a player
        </button>
      )}

      {!scored && !isFfa && ties && (
        <button type="button" aria-pressed={isDraw} onClick={() => pickWinners(sides.map(() => !isDraw))}
          className="w-full h-12 rounded-xl border-2 font-display text-lg mb-3" style={chosen(isDraw)}>
          🤝 It was a draw
        </button>
      )}

      {cfg.rounds && scored && (
        <>
          {byRound && <RoundsGrid cfg={cfg} sides={sides} names={names} onChange={onChange} />}
          <RoundsSwitch rounds={cfg.rounds} on={byRound}
            onSwitch={() => onChange(sides.map((s) => ({ ...s, rounds: byRound ? null : [''], score: '' })))} />
        </>
      )}

      {order && (
        <div className="px-3 py-2 rounded-xl text-sm font-ui" data-testid="live-result"
          style={{ background: 'color-mix(in srgb, var(--color-primary) 8%, transparent)', border: '1px solid color-mix(in srgb, var(--color-primary) 20%, transparent)', color: 'var(--color-text-primary)' }}>
          {draw && <div className="font-semibold py-0.5" style={{ color: 'var(--color-primary)' }}>🤝 {isFfa ? 'First place is shared' : 'A draw'}</div>}
          {order.map((i) => {
            const special = worst(i);
            return (
              <div key={i} className="flex items-center justify-between gap-2 py-0.5">
                <span className="min-w-0 truncate">
                  {isFfa ? placeLabel(places[i]) : (places[i] === 1 && !draw ? '🏆' : '')} <strong>{names[i]}</strong>
                </span>
                <span className="flex items-center gap-2 flex-shrink-0">
                  {special && <span className="font-semibold" style={{ color: 'var(--color-primary)' }}>{special.emoji} {special.name}</span>}
                  {scored && <span className="font-display text-base tabular-nums">{scores[i]}</span>}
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

function RoundsSwitch({ rounds, on, onSwitch }) {
  const [sure, setSure] = useState(false);
  // Going back to a typed score throws the rounds away, so ask once.
  const go = () => { if (on && !sure) { setSure(true); return; } setSure(false); onSwitch(); };
  return (
    <button type="button" onClick={go} className="text-sm font-ui font-semibold underline mb-3 block" style={{ color: 'var(--color-primary)' }}>
      {!on ? `Enter it ${rounds.name.toLowerCase()} by ${rounds.name.toLowerCase()} instead`
        : sure ? `Tap again to clear the ${rounds.plural.toLowerCase()}` : 'Just type the final score'}
    </button>
  );
}
