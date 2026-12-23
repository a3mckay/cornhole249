import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { standingsApi } from '../api';
import { useLeaguePath } from '../contexts/LeagueContext';
import { pluralName } from '../lib/gameScoring';

/** Stats page card for a stored game: who leads each special result and stat. */
export default function GameStatLeaders({ cfg, season, type }) {
  const lp = useLeaguePath();
  const [rows, setRows] = useState([]);
  const boards = [...cfg.specials, ...cfg.stats];
  const [key, setKey] = useState(boards[0]?.key);
  const board = boards.find((b) => b.key === key) || boards[0];

  useEffect(() => {
    let stale = false;
    standingsApi.players({ ...(season ? { season } : {}), ...(type ? { type } : {}) })
      .catch(() => [])
      .then((r) => { if (!stale) setRows(r); });
    return () => { stale = true; };
  }, [season, type]);

  if (!board) return null;
  const leaders = rows
    .map((r) => ({ ...r, n: r.stats?.[board.key] || 0 }))
    .filter((r) => r.n > 0)
    .sort((a, b) => b.n - a.n || a.gp - b.gp)
    .slice(0, 8);

  return (
    <div className="card">
      <h2 className="font-display text-2xl mb-3" style={{ color: 'var(--color-text-primary)' }}>
        {cfg.emoji} {cfg.displayName} Leaders
      </h2>
      <div className="flex flex-wrap gap-2 mb-4">
        {boards.map((b) => (
          <button key={b.key} type="button" onClick={() => setKey(b.key)} aria-pressed={board.key === b.key}
            className="px-3 py-1 rounded-full border font-ui font-semibold text-xs transition-colors"
            style={{
              borderColor: 'var(--color-border)',
              background: board.key === b.key ? 'var(--color-primary)' : 'var(--color-surface)',
              color: board.key === b.key ? '#fff' : 'var(--color-text-secondary)',
            }}>
            {b.emoji} {pluralName(b.name)}
          </button>
        ))}
      </div>
      {leaders.length === 0 ? (
        <div className="text-sm font-ui" style={{ color: 'var(--color-text-secondary)' }}>None yet.</div>
      ) : (
        <div className="flex flex-col gap-2">
          {leaders.map((r, i) => (
            <Link key={r.user_id} to={lp(`players/${r.user_id}`)} className="flex items-center gap-2 hover:opacity-80" data-testid="stat-leader">
              <span className="font-display text-xl w-6 text-center" style={{ color: 'var(--color-text-secondary)' }}>{i + 1}</span>
              <img src={r.avatar_url} alt="" className="w-7 h-7 rounded-full border" style={{ borderColor: 'var(--color-border)' }}
                onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${r.display_name}`; }} />
              <span className="flex-1 min-w-0 truncate font-ui font-semibold text-sm" style={{ color: 'var(--color-text-primary)' }}>{r.display_name}</span>
              <span className="text-xs font-ui" style={{ color: 'var(--color-text-secondary)' }}>{r.gp} GP</span>
              <span className="font-display text-xl w-10 text-right" style={{ color: 'var(--color-primary)' }}>{r.n}</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
