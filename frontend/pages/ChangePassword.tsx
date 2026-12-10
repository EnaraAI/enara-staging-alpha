import React, { useState } from 'react';
import { CircleAlert, KeyRound } from 'lucide-react';
import { changeMyPassword, type SessionUser } from '../services/apiService';
import { EnaraLogo } from '../components/brand/EnaraLogo';
import './Login.css';

// First sign-in after a school admin made the account (or gave it a new
// password): the person chooses their own password before anything else, so
// the admin never keeps knowing it. Same look as the sign-in page.
export const ChangePassword: React.FC<{ email?: string; onDone: (user: SessionUser) => void; onSignOut: () => void }> = ({ email, onDone, onSignOut }) => {
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!current) return setError('Type the password your school gave you.');
    if (password.length < 8) return setError('Use at least 8 characters for your new password.');
    if (password !== confirm) return setError('The two new passwords are not the same.');
    if (password === current) return setError('Choose a password different from the one your school gave you.');
    setBusy(true);
    try {
      onDone(await changeMyPassword(current, password));
    } catch (err) {
      setError((err as Error).message || 'Something went wrong. Try again.');
      setBusy(false);
    }
  };

  return (
    <div className="enara-signin" style={{ gridTemplateColumns: "minmax(0, 440px)", justifyContent: "center" }}>
      <div className="si-aura" aria-hidden="true"><i /><i /><i /></div>
      <form className="si-card" onSubmit={submit} noValidate style={{ margin: '0 auto' }} aria-label="Choose your own password">
        <div className="si-top"><div className="si-brand"><EnaraLogo className="si-logo" /></div></div>
        <div className="si-head">
          <h2>Choose your own password</h2>
          <p>{email ? `${email}: your` : 'Your'} school set a temporary password for you. Choose your own before you continue.</p>
        </div>
        {error && <div className="si-alert err" role="alert"><CircleAlert size={18} /><span>{error}</span></div>}
        <div className="si-field">
          <label htmlFor="cp-current">Temporary password</label>
          <div className="si-input"><KeyRound size={18} /><input id="cp-current" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></div>
        </div>
        <div className="si-field">
          <label htmlFor="cp-pass">New password</label>
          <div className="si-input"><KeyRound size={18} /><input id="cp-pass" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} aria-describedby="cp-pass-hint" /></div>
          <p className="si-hint" id="cp-pass-hint">At least 8 characters. Only you will know it.</p>
        </div>
        <div className="si-field">
          <label htmlFor="cp-confirm">Type it again</label>
          <div className="si-input"><KeyRound size={18} /><input id="cp-confirm" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></div>
        </div>
        <button type="submit" className="si-submit" disabled={busy}>{busy ? <span className="si-spin" /> : 'Save and continue'}</button>
        <button type="button" className="si-link" onClick={onSignOut} style={{ marginTop: 12 }}>Sign out</button>
      </form>
    </div>
  );
};
