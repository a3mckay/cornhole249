import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { standingsApi, teamsApi } from '../api';
import TeamCard from '../components/TeamCard';
import TeamEditor from '../components/TeamEditor';
import { useAuth } from '../hooks/useAuth';
import { useLeague, useLeaguePath } from '../contexts/LeagueContext';
import { customGame, formatLabel, hasFormat, hasNamedTeams } from '../sports';
import { recordText } from '../lib/record';

const muted = { color: 'var(--color-text-secondary)' };

export default function Teams() {
  const { sport } = useLeague();
  const named = hasNamedTeams(sport);
  return (
    <div>
      <h1 className="font-display text-4xl mb-2" style={{ color: 'var(--color-text-primary)' }}>Teams</h1>
      {named && <NamedTeams />}
      {(!named || hasFormat(sport, '2v2')) && <Pairs heading={named} />}
    </div>
  );
}

/** Everyone who has played doubles together. */
function Pairs({ heading }) {
  const { sport } = useLeague();
  // Stored games name their own pairs format (Cribbage: "Partners").
  const pairs = customGame(sport) ? formatLabel(sport, '2v2') : '2v2';
  const [teams, setTeams] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    standingsApi.twoVtwo({})
      .then((data) => setTeams(data))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div>
      {heading && <h2 className="font-display text-2xl mt-8 mb-2" style={{ color: 'var(--color-text-primary)' }}>{pairs}</h2>}
      <p className="font-ui mb-6" style={muted}>
        {customGame(sport) ? `All-time ${pairs} records` : 'All-time 2v2 partnerships'} sorted by wins.
      </p>

      {loading ? <Skeletons /> : teams.length === 0 ? (
        <div className="text-center py-16 font-ui" style={muted}>
          No {pairs} games recorded yet.
        </div>
      ) : (
        <div className="grid sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
          {teams.map((team) => (
            <TeamCard key={team.key} team={team} />
          ))}
        </div>
      )}
    </div>
  );
}

function Skeletons() {
  return (
    <div className="grid sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
      {[1, 2, 3, 4, 5, 6].map((i) => (
        <div key={i} className="card h-40 animate-pulse" style={{ background: 'var(--color-border)' }} />
      ))}
    </div>
  );
}

/** The league's named teams. Its owner and admins add, edit and remove them. */
function NamedTeams() {
  const { slug } = useLeague();
  const lp = useLeaguePath();
  const { leagues } = useAuth();
  const canManage = ['owner', 'admin'].includes(leagues?.find((l) => l.slug === slug)?.role);
  const [teams, setTeams] = useState(null);
  const [records, setRecords] = useState({});
  const [editing, setEditing] = useState(null); // 'new' | team id
  const [error, setError] = useState('');

  const load = useCallback(() => Promise.all([
    teamsApi.list(canManage ? { all: 1 } : {}),
    standingsApi.teams({}).catch(() => []),
  ]).then(([list, table]) => {
    setTeams(list);
    setRecords(Object.fromEntries(table.map((r) => [r.team_id, r])));
    setError('');
  }).catch(() => { setTeams((t) => t || []); setError('Teams didn’t load. Please refresh the page.'); }), [canManage]);
  useEffect(() => { load(); }, [load]);

  const done = () => { setEditing(null); load(); };
  if (!teams) return <Skeletons />;
  const active = teams.filter((t) => !t.archived);
  const removed = teams.filter((t) => t.archived);

  return (
    <div>
      <div className="flex items-center justify-between gap-3 mb-5">
        <p className="font-ui" style={muted}>All-time records.</p>
        {canManage && editing !== 'new' && (
          <button type="button" onClick={() => setEditing('new')} className="btn btn-primary flex-shrink-0">+ Add a team</button>
        )}
      </div>
      {error && <div role="alert" className="card mb-4 font-ui text-sm" style={{ color: 'var(--color-danger)' }}>{error}</div>}
      {editing === 'new' && <TeamEditor onSaved={done} onCancel={() => setEditing(null)} />}

      {active.length === 0 && editing !== 'new' && !error && (
        <div className="text-center py-16 font-ui" style={muted}>
          No teams yet. {canManage ? 'Add at least two to start logging team games.' : 'A league admin can add them here.'}
        </div>
      )}

      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {active.map((team) => {
          if (editing === team.id) {
            return <div key={team.id} className="sm:col-span-2 lg:col-span-3"><TeamEditor team={team} onSaved={done} onCancel={() => setEditing(null)} /></div>;
          }
          const r = records[team.id];
          return (
            <div key={team.id} className="card" data-testid="named-team">
              <div className="flex items-start justify-between gap-2">
                <Link to={lp(`teams/${team.id}`)} className="font-display text-xl leading-tight hover:underline min-w-0 break-words" style={{ color: 'var(--color-text-primary)' }}>
                  {team.name}
                </Link>
                {canManage && (
                  <button type="button" onClick={() => setEditing(team.id)} aria-label={`Edit ${team.name}`} className="text-sm font-ui underline flex-shrink-0" style={muted}>Edit</button>
                )}
              </div>
              <div className="font-ui text-sm mt-1" style={{ color: 'var(--color-secondary)' }}>
                {r?.gp ? `${recordText(r)} · ${r.win_pct}%` : 'No games yet'}
              </div>
              {team.members.length > 0 && (
                <div className="font-ui text-xs mt-2" style={muted}>{team.members.map((m) => m.display_name).join(', ')}</div>
              )}
            </div>
          );
        })}
      </div>

      {canManage && removed.length > 0 && (
        <div className="mt-8">
          <h2 className="font-display text-lg mb-2" style={muted}>Removed teams</h2>
          <div className="flex flex-col gap-2">
            {removed.map((team) => (
              <div key={team.id} className="flex items-center justify-between gap-3 font-ui text-sm">
                <Link to={lp(`teams/${team.id}`)} className="hover:underline min-w-0 truncate" style={muted}>{team.name}</Link>
                <button type="button" className="underline font-semibold flex-shrink-0" style={{ color: 'var(--color-primary)' }}
                  onClick={() => teamsApi.update(team.id, { archived: false }).then(load).catch(() => setError('That didn’t work. Please try again.'))}>
                  Bring back
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
