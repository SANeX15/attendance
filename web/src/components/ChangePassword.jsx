import { useState } from 'react';
import { api } from '../api.js';

export function ChangePassword({ onBack }) {
  const [current, setCurrent] = useState('');
  const [nextPass, setNextPass] = useState('');
  const [confirm, setConfirm] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (nextPass.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    if (nextPass !== confirm) {
      setError('New passwords do not match.');
      return;
    }

    setSaving(true);
    try {
      await api.changePassword(current, nextPass);
      setCurrent('');
      setNextPass('');
      setConfirm('');
      setSuccess('Password updated.');
    } catch (err) {
      setError(err.message || 'Failed to change password');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="card">
      <div className="space-between">
        <h1>Change Password</h1>
        <button className="btn btn-ghost btn-sm" onClick={onBack}>
          Back
        </button>
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {success && <div className="alert alert-success">{success}</div>}

      <form className="stack" onSubmit={handleSubmit}>
        <div className="field">
          <label htmlFor="curr-pw">Current Password</label>
          <input
            id="curr-pw"
            type="password"
            autoComplete="current-password"
            required
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="new-pw">New Password (min 8 chars)</label>
          <input
            id="new-pw"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            value={nextPass}
            onChange={(e) => setNextPass(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="conf-pw">Confirm New Password</label>
          <input
            id="conf-pw"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </div>
        <button className="btn btn-primary" type="submit" disabled={saving}>
          {saving ? 'Updating...' : 'Update Password'}
        </button>
      </form>
    </div>
  );
}
