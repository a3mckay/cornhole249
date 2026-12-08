import React, { useState, useEffect } from 'react';
import { usersApi } from '../api';
import { standingsApi } from '../api';
import PlayerCard from '../components/PlayerCard';

// Cards show each player's record for the CURRENT season across every game
// they played in this league (any format, any partner) — it used to be
// hardcoded to the 2025 season and 1v1 games only.
const CURRENT_SEASON = new Date().getFullYear();

export default function Players() {
  const [players, setPlayers] = useState([]);
  const [standings, setStandings] = useState({});
  const [loading, setLoading] = useState(true);
  const season = CURRENT_SEASON;

  useEffect(() => {
    Promise.all([
      usersApi.list(),
      standingsApi.players({ season }),
    ]).then(([users, s]) => {
      setPlayers(users);
      const map = {};
      s.forEach((row) => { map[row.user_id] = row; });
      setStandings(map);
    }).finally(() => setLoading(false));
  }, []);

  if (loading) return (
    <div className="grid sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
      {[1,2,3,4,5,6,7,8].map((i) => (
        <div key={i} className="card h-40 animate-pulse" style={{ background: 'var(--color-border)' }} />
      ))}
    </div>
  );

  return (
    <div>
      <h1 className="font-display text-4xl mb-1" style={{ color: 'var(--color-text-primary)' }}>
        Players
      </h1>
      <p className="font-ui text-sm mb-6" style={{ color: 'var(--color-text-secondary)' }}>
        Records are for the {season} season, across every game played in this league.
      </p>
      <div className="grid sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
        {players.map((p) => (
          <PlayerCard
            key={p.id}
            player={p}
            stats={standings[p.id]}
          />
        ))}
      </div>
    </div>
  );
}
