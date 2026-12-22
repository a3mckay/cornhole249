import React from 'react';
import { useLeague } from '../contexts/LeagueContext';

// Rules page for a stored game, built from its definition: the rules sections
// (already filled in for this league's formats and game length) and whichever
// house rules its admins have ticked. Plain text only, never HTML.
export default function StoredGameRules({ game }) {
  const { houseRules = {} } = useLeague();
  const active = game.houseRules.filter((r) => houseRules[r.key]);
  const formats = game.gameTypes.map((t) => game.formatLabels[t]).join(' · ');

  return (
    <div className="max-w-2xl mx-auto">
      <div className="card mb-8" style={{ background: '#FDFAF5', border: '2px solid #C8B89A', boxShadow: '5px 5px 0px #C8B89A' }}>
        <div className="text-center mb-6">
          <div className="text-4xl mb-2">{game.emoji}</div>
          <h1 className="font-display text-5xl" style={{ color: 'var(--color-text-primary)' }}>{game.displayName} Rules</h1>
          <p className="font-ui mt-2" style={{ color: 'var(--color-text-secondary)' }}>
            {formats}{game.scoring.target ? ` · to ${game.scoring.target}` : ''}
          </p>
        </div>

        {game.rules.map((section) => (
          <div key={section.heading} className="mb-6">
            <h2 className="font-display text-2xl mb-2" style={{ color: 'var(--color-primary)' }}>{section.heading}</h2>
            <ul className="font-ui flex flex-col gap-2 list-disc pl-5" style={{ color: 'var(--color-text-primary)' }}>
              {section.items.map((item) => <li key={item}>{item}</li>)}
            </ul>
          </div>
        ))}

        {game.houseRules.length > 0 && (
          <div>
            <h2 className="font-display text-2xl mb-2" style={{ color: 'var(--color-primary)' }}>This league's house rules</h2>
            {active.length ? (
              <div className="flex flex-col gap-3">
                {active.map((r) => (
                  <div key={r.key} className="p-3 rounded-xl font-ui" style={{ background: 'rgba(0,0,0,0.03)', color: 'var(--color-text-primary)' }}>
                    <div className="font-semibold mb-0.5">{r.label}</div>
                    <div className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>{r.text}</div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="font-ui" style={{ color: 'var(--color-text-secondary)' }}>
                None. League admins can turn house rules on in League Settings.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
