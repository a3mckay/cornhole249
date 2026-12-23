import React, { useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { teamsApi } from '../api';
import GameCard from '../components/GameCard';
import { useLeague, useLeaguePath } from '../contexts/LeagueContext';
import { customGame } from '../sports';
import { hasScores } from '../lib/gameScoring';
import { recordText } from '../lib/record';

const primary = { color: 'var(--color-text-primary)' };
const muted = { color: 'var(--color-text-secondary)' };

/** A named team's page: its record, roster, opponents and latest games. */
export default function NamedTeam() {
  const { id } = useParams();
  const lp = useLeaguePath();
  const cfg = customGame(useLeague().sport);
  const fromStandings = useLocation().state?.from === 'standings';
  const [team, setTeam] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let stale = false;
    setTeam(null);
    setError(null);
    teamsApi.get(id)
      .then((t) => { if (!stale) setTeam(t); })
      .catch((e) => { if (!stale) setError(e.response?.data?.error || 'Team not found'); });
    return () => { stale = true; };
  }, [id]);

  if (error) return <div className="text-center py-20 font-ui" style={{ color: 'var(--color-danger)' }}>{error}</div>;
  if (!team) return <div className="text-center py-20 font-ui" style={muted}>Loading...</div>;

  const { overall, seasons, opponents, recent_games: games, members } = team;
  const margin = cfg && hasScores(cfg) && overall.gp > 0;

  return (
    <div className="max-w-4xl mx-auto">
      <Link to={lp(fromStandings ? 'standings?type=team' : 'teams')} className="text-sm font-ui hover:underline mb-4 block" style={muted}>
        ← {fromStandings ? 'Standings' : 'Teams'}
      </Link>

      <div className="card mb-6 text-center sm:text-left">
        <h1 className="font-display text-4xl break-words" style={primary}>{team.name}</h1>
        {team.archived && <div className="font-ui text-sm" style={muted}>No longer playing</div>}
        <div className="mt-2 font-ui text-sm" style={muted}>
          {overall.gp ? `${recordText(overall)} · ${overall.win_pct}% Win Rate · ${overall.gp} game${overall.gp === 1 ? '' : 's'}` : 'No games yet'}
        </div>
        {overall.gp > 0 && (
          <div className="mt-1 font-ui text-sm" style={muted}>
            Streak: {overall.streak}{margin && ` · +/-: ${overall.plus_minus > 0 ? '+' : ''}${overall.plus_minus}`}
          </div>
        )}
      </div>

      {members.length > 0 && (
        <div className="card mb-6">
          <h2 className="font-display text-xl mb-3" style={primary}>Roster</h2>
          <div className="flex flex-wrap gap-x-5 gap-y-3">
            {members.map((m) => (
              <Link key={m.user_id} to={lp(`players/${m.user_id}`)} className="flex items-center gap-2 hover:opacity-80">
                <img src={m.avatar_url} alt="" className="w-8 h-8 rounded-full border" style={{ borderColor: 'var(--color-border)' }}
                  onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${m.display_name}`; }} />
                <span className="font-ui text-sm font-semibold" style={primary}>{m.display_name}</span>
              </Link>
            ))}
          </div>
        </div>
      )}

      {overall.gp > 0 && (
        <div className="grid sm:grid-cols-2 gap-5 mb-6">
          <Records title="By Season" rows={seasons.map((s) => ({ key: s.season, label: s.season, ...s }))} />
          <Records title="Against" rows={opponents.map((o) => ({ key: o.team_id, label: <Link to={lp(`teams/${o.team_id}`)} className="hover:underline">{o.name}</Link>, ...o }))} />
        </div>
      )}

      {games.length > 0 && (
        <>
          <h2 className="font-display text-2xl mb-4" style={primary}>Recent Games</h2>
          <div className="flex flex-col gap-3">{games.map((g) => <GameCard key={g.id} game={g} />)}</div>
        </>
      )}
    </div>
  );
}

function Records({ title, rows }) {
  return (
    <div className="card">
      <h2 className="font-display text-xl mb-3" style={primary}>{title}</h2>
      {rows.map((r) => (
        <div key={r.key} className="flex items-center justify-between gap-3 py-2 border-t text-sm font-ui" style={{ borderColor: 'var(--color-border)' }}>
          <span className="font-semibold min-w-0 break-words" style={primary}>{r.label}</span>
          <span className="flex-shrink-0" style={muted}>{recordText(r)} · {r.win_pct}%</span>
        </div>
      ))}
    </div>
  );
}
