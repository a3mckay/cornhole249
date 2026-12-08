import React from 'react';
import { useLeague } from '../contexts/LeagueContext';
import { HOUSE_RULES, TARGET, MAX_WIN } from '../lib/euchre';

// Standard partnership euchre (EUCHRE_PLAN.md §2.7) plus the house rules this
// league's admins have ticked in League Settings.

const SECTIONS = [
  {
    h: 'The basics',
    p: 'Four players in two partnerships; partners sit across from each other. A 24-card deck (9, 10, J, Q, K, A of each suit). The dealer gives everyone five cards; the last four form the kitty, with its top card turned face up.',
  },
  {
    h: 'Card ranking',
    p: 'Trump is king. Highest to lowest: the Right Bower (Jack of trump), the Left Bower (the other Jack of the same colour — it counts as trump), then A, K, Q, 10, 9 of trump. In the other suits: A, K, Q, J, 10, 9.',
  },
  {
    h: 'Making trump',
    p: 'Round 1: starting left of the dealer, each player either “orders up” the turned card (the dealer picks it up and discards one) or passes. Round 2: if everyone passed, each player may name any other suit as trump, or pass. If all four pass again, the hand is redealt.',
  },
  {
    h: 'Playing a hand',
    p: 'The player left of the dealer leads. You must follow the led suit if you can (remember the Left Bower is trump, not its printed suit). The highest trump wins the trick; with no trump played, the highest card of the led suit wins. The winner of a trick leads the next.',
  },
  {
    h: 'Going alone',
    p: 'The player who makes trump may go alone — their partner sits the hand out. A lone hand that takes all five tricks is worth 4 points.',
  },
];

const SCORING = [
  { what: 'Makers take 3 or 4 tricks', pts: '1' },
  { what: 'Makers take all 5 (a march)', pts: '2' },
  { what: 'Lone hand takes 3 or 4', pts: '1' },
  { what: 'Lone hand takes all 5', pts: '4' },
  { what: 'Defenders take 3+ (euchred!)', pts: '2 to the defenders' },
];

export default function EuchreRules() {
  const { houseRules = {} } = useLeague();
  const active = HOUSE_RULES.filter((r) => houseRules[r.key]);
  const defendingAlone = !!houseRules.defending_alone;

  return (
    <div className="max-w-2xl mx-auto">
      {/* Paper card */}
      <div
        className="card mb-8"
        style={{
          background: '#FDFAF5',
          border: '2px solid #C8B89A',
          boxShadow: '5px 5px 0px #C8B89A',
          transform: 'rotate(-0.3deg)',
        }}
      >
        <div className="text-center mb-6">
          <div className="text-4xl mb-2">♠️</div>
          <h1 className="font-display text-5xl" style={{ color: 'var(--color-text-primary)' }}>
            Euchre Rules
          </h1>
          <p className="font-ui mt-2" style={{ color: 'var(--color-text-secondary)' }}>
            Partnership euchre · first team to {TARGET} wins
          </p>
        </div>

        <div className="mb-6 p-4 rounded-xl font-ui" style={{ background: 'color-mix(in srgb, var(--color-primary) 8%, transparent)', borderLeft: '4px solid var(--color-primary)', color: 'var(--color-text-primary)' }}>
          Win tricks with your partner. The team that names trump (the “makers”) needs at least three of the five
          tricks — fall short and the other team euchres you.
        </div>

        {SECTIONS.map((s) => (
          <div key={s.h} className="mb-6">
            <h2 className="font-display text-2xl mb-2" style={{ color: 'var(--color-primary)' }}>{s.h}</h2>
            <p className="font-ui" style={{ color: 'var(--color-text-primary)' }}>{s.p}</p>
          </div>
        ))}

        {/* Scoring */}
        <div className="mb-6">
          <h2 className="font-display text-2xl mb-2" style={{ color: 'var(--color-primary)' }}>Scoring</h2>
          <div className="rounded-xl overflow-hidden border" style={{ borderColor: 'var(--color-border)' }}>
            {SCORING.map((row, i) => (
              <div key={row.what} className="flex justify-between gap-3 px-3 py-2 font-ui text-sm"
                style={{ background: i % 2 ? 'transparent' : 'rgba(0,0,0,0.03)', color: 'var(--color-text-primary)' }}>
                <span>{row.what}</span>
                <strong className="whitespace-nowrap">{row.pts}</strong>
              </div>
            ))}
            {defendingAlone && (
              <div className="flex justify-between gap-3 px-3 py-2 font-ui text-sm" style={{ color: 'var(--color-text-primary)' }}>
                <span>A lone defender euchres the makers</span>
                <strong className="whitespace-nowrap">4 to the defender</strong>
              </div>
            )}
          </div>
          <p className="font-ui text-sm mt-2" style={{ color: 'var(--color-text-secondary)' }}>
            First team to {TARGET} points wins the game.
          </p>
        </div>

        {/* House rules */}
        <div className="mb-6">
          <h2 className="font-display text-2xl mb-2" style={{ color: 'var(--color-primary)' }}>This league's house rules</h2>
          {active.length ? (
            <div className="flex flex-col gap-3">
              {active.map((r) => (
                <div key={r.key} className="p-3 rounded-xl font-ui" style={{ background: 'rgba(0,0,0,0.03)', color: 'var(--color-text-primary)' }}>
                  <div className="font-semibold mb-0.5">{r.emoji} {r.label}</div>
                  <div className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>{r.text}</div>
                </div>
              ))}
            </div>
          ) : (
            <p className="font-ui" style={{ color: 'var(--color-text-secondary)' }}>
              None — this league plays standard rules. League admins can turn house rules on in League Settings.
            </p>
          )}
        </div>

        {/* Logging it here */}
        <div className="mb-6">
          <h2 className="font-display text-2xl mb-2" style={{ color: 'var(--color-primary)' }}>Logging a game here</h2>
          <p className="font-ui mb-2" style={{ color: 'var(--color-text-primary)' }}>
            Pick the winning team and enter the losing team's points (0–9). The winners are recorded at {TARGET} —
            bump it up to as much as {MAX_WIN} if they went past {TARGET} on a late march or loner. You can also add how
            many loners each team made and how many times each team euchred the other.
          </p>
          <div className="grid grid-cols-2 gap-2 font-ui text-sm" style={{ color: 'var(--color-text-primary)' }}>
            <div>🦨 <strong>Skunked!</strong> — the losers never scored</div>
            <div>😬 <strong>Nail-biter</strong> — won 10–9</div>
            <div>🐺 <strong>Loner</strong> — lone hands made</div>
            <div>🛡️ <strong>Euchred them</strong> — stopped the callers</div>
          </div>
        </div>

        {/* Rating */}
        <div className="mb-2">
          <h2 className="font-display text-2xl mb-2" style={{ color: 'var(--color-primary)' }}>How it moves your rating</h2>
          <p className="font-ui" style={{ color: 'var(--color-text-primary)' }}>
            Euchre has its own rating, separate from your other sports. A bigger winning margin moves it more: a 10–9
            squeaker nudges it, a 10–5 win moves it further, and a skunk is the biggest swing there is (1.5× a narrow win).
          </p>
        </div>
      </div>
    </div>
  );
}
