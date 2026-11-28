'use client';

import { useEffect, useState } from 'react';
import api from '@/lib/api';
import { BookOpenIcon, EyeIcon, EyeOffIcon } from '@/components/icons';
import TeamSelect from '@/components/TeamSelect';
import { isPhone, FULL_PAGE_KEY, VIEWER_MODE_KEY } from '@/lib/device';
import { getPairToken } from '@/lib/remote';

const TEAMS = [
  { value: 'media', label: 'Media' },
  { value: 'worship', label: 'Worship' },
  { value: 'admin', label: 'Admin' },
  { value: 'guest', label: 'Guest', hint: 'View only — no password' },
];

export default function LoginPage() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const isGuest = username === 'guest';

  // Preselect the last team used on this device (after mount to avoid an SSR mismatch).
  useEffect(() => {
    const last = localStorage.getItem('sat-last-team');
    if (last && TEAMS.some((t) => t.value === last)) setUsername(last);
  }, []);

  const handleTeamChange = (value: string) => {
    setUsername(value);
    setPassword('');
    setShowPw(false);
    setError('');
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await api.post('/auth/login', { username, password: isGuest ? '' : password });
      localStorage.setItem('sat-token', res.data.token);
      localStorage.setItem('sat-role', res.data.role);
      localStorage.setItem('sat-last-team', username);
      // Sign-in offers the phone choice (Remote control / Songbook) again —
      // unless this phone is still paired: then it goes straight back to the
      // remote. (A pair belongs to one team account; if a different team signs
      // in, the server rejects the pair and the phone forgets it then.)
      if (!getPairToken()) localStorage.removeItem(VIEWER_MODE_KEY);
      sessionStorage.removeItem(FULL_PAGE_KEY);
      // Only same-site paths: "/viewer" ok; "//evil.com", "/\evil.com" and "https://…" are not
      // (browsers treat a backslash after the leading slash like a second slash).
      const next = new URLSearchParams(window.location.search).get('next') || '';
      const safeNext = next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '';
      window.location.href = safeNext || (isPhone() ? '/viewer' : '/');
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Login failed — check the connection.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-surface text-ink flex items-center justify-center p-6">
      <form onSubmit={submit} className="w-full max-w-sm bg-surface-raised border border-edge rounded-2xl p-8 space-y-5 fade-swap">
        <div className="flex flex-col items-center gap-3 mb-2">
          <div className="w-12 h-12 rounded-xl bg-accent/10 border border-accent/20 flex items-center justify-center">
            <BookOpenIcon className="w-6 h-6 text-accent-hover" />
          </div>
          <div className="text-center">
            <h1 className="text-lg font-bold">SAT Worship Display</h1>
            <p className="text-xs text-ink-mute mt-0.5">Sign in with your team account</p>
          </div>
        </div>
        <div>
          <label id="u-label" htmlFor="u" className="block text-sm font-medium text-ink-dim mb-1.5">Team</label>
          <TeamSelect
            id="u"
            labelId="u-label"
            value={username}
            options={TEAMS}
            placeholder="Select your team"
            onChange={handleTeamChange}
            autoFocus
          />
          {/* Lets password managers associate the saved password with the team. */}
          <input type="text" name="username" autoComplete="username" value={username} readOnly hidden />
          {isGuest && (
            <p className="text-xs text-ink-mute mt-1.5">Guest is view-only — no password needed</p>
          )}
        </div>
        {!isGuest && (
          <div>
            <label htmlFor="p" className="block text-sm font-medium text-ink-dim mb-1.5">Password</label>
            <div className="relative">
              <input
                id="p"
                type={showPw ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                className="w-full min-h-12 pl-4 pr-12 py-2.5 bg-surface-input text-ink border border-edge rounded-xl hover:border-edge-strong focus:border-accent focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPw((v) => !v)}
                aria-label={showPw ? 'Hide password' : 'Show password'}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center rounded-lg text-ink-mute hover:text-ink cursor-pointer"
              >
                {showPw ? <EyeOffIcon className="w-4 h-4" /> : <EyeIcon className="w-4 h-4" />}
              </button>
            </div>
          </div>
        )}
        {error && (
          <p role="alert" className="text-danger text-sm bg-danger/10 border border-danger/30 rounded-lg px-3 py-2">{error}</p>
        )}
        <button
          type="submit"
          disabled={loading || !username || (!isGuest && !password)}
          className="w-full h-12 rounded-xl bg-accent-deep hover:bg-accent text-on-accent font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {loading ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}
