import React from 'react';
import { TeamChips } from './TeamChips';
import { placeLabel, statChips, hasScores } from '../lib/gameScoring';

/** A free-for-all result: one row per player, best finish first. */
export default function PlacesList({ participants, cfg, renderName }) {
  const rows = [...participants].sort((a, b) => a.placement - b.placement);
  return (
    <div className="flex flex-col gap-1.5" data-testid="places-list">
      {rows.map((p) => (
        <div key={p.user_id ?? p.display_name} className={`flex items-center gap-2 px-3 py-2 rounded-xl ${p.placement === 1 ? 'bg-green-50 border border-green-200' : ''}`}>
          <span className="w-12 flex-shrink-0 font-ui font-bold text-xs whitespace-nowrap" style={{ color: 'var(--color-text-secondary)' }}>{placeLabel(p.placement)}</span>
          <img src={p.avatar_url} alt="" className="w-8 h-8 rounded-full border-2 border-white object-cover flex-shrink-0"
            onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${p.display_name}`; }} />
          <div className="flex-1 min-w-0">
            <div className="font-ui font-semibold text-sm truncate" style={{ color: 'var(--color-text-primary)' }}>
              {renderName ? renderName(p) : p.display_name}
            </div>
            {cfg && <TeamChips chips={statChips(cfg, [p])} />}
          </div>
          {(!cfg || hasScores(cfg)) && <span className={`text-2xl font-display tabular-nums ${p.placement === 1 ? 'text-green-700' : ''}`}
            style={{ color: p.placement === 1 ? undefined : 'var(--color-text-secondary)' }}>{p.score}</span>}
        </div>
      ))}
    </div>
  );
}
