import React, { useState } from 'react';
import { leaguesApi } from '../api';
import { useLeague } from '../contexts/LeagueContext';

/**
 * League Settings card for a stored game: the formats this league plays and
 * the options the game's creator left adjustable (Cribbage: game length).
 */
export default function GameSettingsCard({ game }) {
  const { slug, updateSportConfig } = useLeague();
  const [draft, setDraft] = useState(game.settings);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const { formats, options } = game.adjustable;
  if (!formats.length && !options.length) return null;

  const change = (patch) => { setDraft((d) => ({ ...d, ...patch })); setSaved(false); setError(''); };
  const toggleFormat = (key) => change({
    formats: draft.formats.includes(key) ? draft.formats.filter((f) => f !== key) : [...draft.formats, key],
  });

  const save = async () => {
    if (formats.length && !draft.formats.length) { setError('Choose at least one format'); return; }
    setSaving(true);
    setError('');
    try {
      const { formats: picked, ...rest } = draft;
      const updated = await leaguesApi.update(slug, {
        sport_settings_json: { ...(formats.length ? { formats: picked } : {}), ...rest },
      });
      updateSportConfig(updated.sport_config);
      setDraft(updated.sport_config.settings);
      setSaved(true);
    } catch (e) {
      setError(e.response?.data?.error || 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  const row = (on) => ({
    borderColor: on ? 'var(--color-primary)' : 'var(--color-border)',
    background: on ? 'color-mix(in srgb, var(--color-primary) 8%, transparent)' : 'var(--color-bg)',
  });

  return (
    <div className="card p-6">
      <h2 className="font-display text-xl mb-4" style={{ color: 'var(--color-text-primary)' }}>{game.emoji} {game.displayName} settings</h2>

      {formats.length > 0 && (
        <fieldset className="mb-5">
          <legend className="font-ui font-semibold text-sm mb-2" style={{ color: 'var(--color-text-primary)' }}>Formats you play</legend>
          <div className="flex flex-col gap-2">
            {formats.map((f) => (
              <label key={f.key} className="flex items-center gap-3 px-3 py-2.5 rounded-xl border cursor-pointer" style={row(draft.formats.includes(f.key))}>
                <input type="checkbox" checked={draft.formats.includes(f.key)} onChange={() => toggleFormat(f.key)} />
                <span className="font-ui text-sm" style={{ color: 'var(--color-text-primary)' }}>
                  <strong>{f.label}</strong>{f.hint && <span style={{ color: 'var(--color-text-secondary)' }}> · {f.hint}</span>}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {options.map((o) => (
        <fieldset key={o.key} className="mb-5">
          <legend className="font-ui font-semibold text-sm" style={{ color: 'var(--color-text-primary)' }}>{o.label}</legend>
          {o.help && <p className="font-ui text-xs mb-2" style={{ color: 'var(--color-text-secondary)' }}>{o.help}</p>}
          <div className="flex flex-col gap-2">
            {o.choices.map((c) => (
              <label key={String(c.value)} className="flex items-center gap-3 px-3 py-2.5 rounded-xl border cursor-pointer" style={row(draft[o.key] === c.value)}>
                <input type="radio" name={o.key} checked={draft[o.key] === c.value} onChange={() => change({ [o.key]: c.value })} />
                <span className="font-ui text-sm" style={{ color: 'var(--color-text-primary)' }}>{c.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ))}

      <div className="flex items-center gap-3">
        <button type="button" onClick={save} disabled={saving} className="btn btn-primary text-sm px-5 py-2 disabled:opacity-50">
          {saving ? 'Saving…' : 'Save game settings'}
        </button>
        {saved && <span className="font-ui text-sm" style={{ color: 'var(--color-primary)' }}>Saved!</span>}
        {error && <span className="font-ui text-sm" role="alert" style={{ color: 'var(--color-danger)' }}>{error}</span>}
      </div>
    </div>
  );
}
