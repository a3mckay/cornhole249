import React from 'react';

// Small flourish chips under a team or player (euchre: 🐺 Loner ×N, 🛡️ Euchred
// them ×N; stored games: 🌟 29 hand).
export function TeamChips({ chips }) {
  if (!chips || !chips.length) return null;
  return (
    <div className="flex flex-wrap gap-1 mt-0.5">
      {chips.map((c) => (
        <span key={c} className="px-1.5 py-0.5 rounded-full text-[11px] font-ui font-semibold whitespace-nowrap"
          style={{ background: 'color-mix(in srgb, var(--color-primary) 10%, transparent)', color: 'var(--color-primary)' }}>
          {c}
        </span>
      ))}
    </div>
  );
}
