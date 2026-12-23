import React from 'react';
import { placeLabel, pluralName } from '../lib/gameScoring';

/**
 * A player's special results and extra stats in a stored game (Cribbage:
 * skunks given and taken, 29 hands), plus their free-for-all finishes.
 */
export default function GameStatTiles({ cfg, stats, places = [] }) {
  const tiles = [
    ...cfg.specials.flatMap((s) => [
      { icon: s.emoji, label: `${pluralName(s.name)} given`, value: stats[s.key] || 0 },
      { icon: '😵', label: `${pluralName(s.name)} taken`, value: stats[`${s.key}:against`] || 0 },
    ]),
    ...cfg.stats.map((s) => ({ icon: s.emoji, label: pluralName(s.name), value: stats[s.key] || 0 })),
  ];
  if (!tiles.length && !places.length) return null;
  return (
    <div className="mt-5 pt-4 border-t" style={{ borderColor: 'var(--color-border)' }}>
      <h3 className="font-display text-lg mb-3" style={{ color: 'var(--color-text-primary)' }}>{cfg.emoji} {cfg.displayName}</h3>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm font-ui">
        {tiles.map((t) => (
          <div key={t.label} className="p-2 rounded-xl text-center" style={{ background: 'rgba(0,0,0,0.04)' }}>
            <div className="text-lg leading-none mb-1">{t.icon}</div>
            <div className="font-display text-xl" style={{ color: 'var(--color-text-primary)' }}>{t.value}</div>
            <div className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>{t.label}</div>
          </div>
        ))}
      </div>
      {places.length > 0 && (
        <p className="font-ui text-sm mt-3" style={{ color: 'var(--color-text-secondary)' }}>
          {cfg.formatLabels.ffa} finishes: {places.map((p) => `${placeLabel(p.place)} ×${p.games}`).join(' · ')}
        </p>
      )}
    </div>
  );
}
