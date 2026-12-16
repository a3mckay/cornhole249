import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { usersApi } from '../api';
import { useAuth } from '../hooks/useAuth';
import { safeLocalPath } from '../lib/safePath';

const MAX_LENGTH = 40; // matches the server's PATCH /api/users/:id limit

/**
 * ChooseName — first stop after creating an account with Google. Google only
 * gives us the person's full name, so they choose how they'll appear (display
 * name, pre-filled from Google) and can add a nickname, then carry on to
 * ?next= (league creation by default).
 */
export default function ChooseName() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const next = safeLocalPath(searchParams.get('next'), '/leagues/new');
  const { user, loading, setUser } = useAuth();

  const [displayName, setDisplayName] = useState('');
  const [nickname, setNickname] = useState('');
  const [prefilled, setPrefilled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (user && !prefilled) {
      setDisplayName(user.display_name || '');
      setNickname(user.nickname || '');
      setPrefilled(true);
    }
  }, [user, prefilled]);

  if (loading) {
    return (
      <div className="max-w-sm mx-auto mt-20 text-center">
        <p className="font-ui text-sm" style={{ color: 'var(--color-text-secondary)' }}>Loading…</p>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="max-w-sm mx-auto mt-20 card text-center p-8">
        <h1 className="font-display text-2xl mb-2" style={{ color: 'var(--color-text-primary)' }}>Sign in first</h1>
        <p className="font-ui text-sm mb-6" style={{ color: 'var(--color-text-secondary)' }}>
          You need to be signed in to choose your name.
        </p>
        <Link to="/login" className="btn btn-primary text-sm">Go to sign in</Link>
      </div>
    );
  }

  const handleSubmit = async (e) => {
    e.preventDefault();
    const name = displayName.trim();
    if (!name) { setError('Display name cannot be empty.'); return; }
    setSaving(true);
    setError('');
    try {
      const updated = await usersApi.update(user.id, {
        display_name: name,
        nickname: nickname.trim() || null,
      });
      setUser((u) => u && ({ ...u, display_name: updated.display_name, nickname: updated.nickname }));
      navigate(next, { replace: true });
    } catch (err) {
      setError(err.response?.data?.error || 'Could not save your name. Please try again.');
      setSaving(false);
    }
  };

  const inputStyle = { background: 'var(--color-bg)', borderColor: 'var(--color-border)', color: 'var(--color-text-primary)' };

  return (
    <div className="max-w-sm mx-auto mt-16 card p-8">
      <div className="text-center mb-6">
        <div className="text-4xl mb-3">👋</div>
        <h1 className="font-display text-2xl mb-1" style={{ color: 'var(--color-text-primary)' }}>
          What should we call you?
        </h1>
        <p className="font-ui text-sm" style={{ color: 'var(--color-text-secondary)' }}>
          This is how you'll appear on standings and scorecards. We filled in your name from Google. Keep it or change it.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <div>
          <label htmlFor="choose-display-name" className="block text-xs font-ui font-semibold mb-1" style={{ color: 'var(--color-text-secondary)' }}>
            Display Name
          </label>
          <input
            id="choose-display-name"
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            maxLength={MAX_LENGTH}
            autoComplete="nickname"
            className="w-full px-3 py-2 rounded-xl border font-ui text-sm"
            style={inputStyle}
            autoFocus
          />
        </div>
        <div>
          <label htmlFor="choose-nickname" className="block text-xs font-ui font-semibold mb-1" style={{ color: 'var(--color-text-secondary)' }}>
            Nickname <span className="font-normal opacity-60">(optional)</span>
          </label>
          <input
            id="choose-nickname"
            type="text"
            value={nickname}
            onChange={(e) => setNickname(e.target.value)}
            maxLength={MAX_LENGTH}
            placeholder='e.g. "The Closer"'
            autoComplete="off"
            className="w-full px-3 py-2 rounded-xl border font-ui text-sm"
            style={inputStyle}
          />
        </div>

        {error && (
          <div className="text-sm font-ui p-2 rounded-lg" style={{ background: '#FEE2E2', color: 'var(--color-danger)' }}>
            ⚠️ {error}
          </div>
        )}

        <button type="submit" disabled={saving} className="btn btn-primary w-full disabled:opacity-60">
          {saving ? 'Saving…' : 'Continue'}
        </button>
        <p className="text-xs font-ui text-center" style={{ color: 'var(--color-text-secondary)' }}>
          You can change these any time from <strong>Edit profile</strong> in the account menu.
        </p>
      </form>
    </div>
  );
}
