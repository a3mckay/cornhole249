import React, { useEffect, useState } from 'react';
import { teamsApi, usersApi } from '../api';

/**
 * Create a named team, or change one's name and roster (league admins only).
 * The roster is optional: it's a shortcut when logging, not a rule about who
 * may play.
 */
export default function TeamEditor({ team = null, onSaved, onCancel }) {
  const [name, setName] = useState(team?.name || '');
  const [members, setMembers] = useState((team?.members || []).map((m) => m.user_id));
  const [players, setPlayers] = useState([]);
  const [saving, setSaving] = useState(false);
  const [sure, setSure] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { usersApi.list().then(setPlayers).catch(() => {}); }, []);

  const run = async (request) => {
    setSaving(true);
    setError('');
    try {
      onSaved(await request());
    } catch (e) {
      setError(e.response?.data?.error || 'That didn’t save. Please try again.');
      setSaving(false);
    }
  };
  const save = (e) => {
    e.preventDefault();
    const data = { name, member_ids: members };
    run(() => (team ? teamsApi.update(team.id, data) : teamsApi.create(data)));
  };
  const toggle = (id) => setMembers((m) => (m.includes(id) ? m.filter((x) => x !== id) : [...m, id]));

  return (
    <form onSubmit={save} className="card mb-6">
      <h2 className="font-display text-xl mb-3" style={{ color: 'var(--color-text-primary)' }}>{team ? 'Edit team' : 'Add a team'}</h2>
      <label className="block text-sm font-ui font-semibold mb-1" style={{ color: 'var(--color-text-secondary)' }} htmlFor="team-name">Team name</label>
      <input id="team-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoComplete="off"
        className="w-full px-3 py-2 rounded-xl border font-ui mb-4"
        style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-text-primary)' }} />

      <div className="text-sm font-ui font-semibold" style={{ color: 'var(--color-text-secondary)' }}>Roster (optional)</div>
      <p className="text-xs font-ui mb-2" style={{ color: 'var(--color-text-secondary)' }}>
        A shortcut for logging games. Anyone in the league can still play for this team.
      </p>
      <div className="flex gap-1.5 flex-wrap mb-4">
        {players.map((p) => {
          const on = members.includes(p.id);
          return (
            <button key={p.id} type="button" aria-pressed={on} onClick={() => toggle(p.id)}
              className="px-3 py-1.5 rounded-full border-2 text-sm font-ui font-semibold"
              style={{
                borderColor: on ? 'var(--color-primary)' : 'var(--color-border)',
                background: on ? 'color-mix(in srgb, var(--color-primary) 10%, transparent)' : 'transparent',
                color: 'var(--color-text-primary)',
              }}>
              {on ? '✓ ' : ''}{p.display_name}
            </button>
          );
        })}
      </div>

      {error && <div role="alert" className="text-sm font-ui p-2 rounded-lg mb-3" style={{ background: '#FEE2E2', color: 'var(--color-danger)' }}>{error}</div>}
      <div className="flex items-center gap-2 flex-wrap">
        <button type="submit" disabled={saving || !name.trim()} className="btn btn-primary">{saving ? 'Saving…' : 'Save'}</button>
        <button type="button" onClick={onCancel} className="btn btn-ghost">Cancel</button>
        {team && !team.archived && (
          <button type="button" disabled={saving} onClick={() => (sure ? run(() => teamsApi.remove(team.id)) : setSure(true))}
            className="ml-auto text-sm font-ui font-semibold underline" style={{ color: 'var(--color-danger)' }}>
            {sure ? 'Tap again to remove' : 'Remove team'}
          </button>
        )}
      </div>
      {sure && (
        <p className="text-xs font-ui mt-2" style={{ color: 'var(--color-text-secondary)' }}>
          Its past results stay. You can bring it back later.
        </p>
      )}
    </form>
  );
}
