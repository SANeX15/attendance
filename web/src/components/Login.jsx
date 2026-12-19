import { useState } from 'react';
import { api, DEVICE_MISMATCH_MSG } from '../api.js';

export function Login({ onSuccess, notice = '' }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const data = await api.login(email.trim(), password);
      onSuccess(data.user);
    } catch (err) {
      if (err.data?.error === 'device_mismatch') {
        setError(DEVICE_MISMATCH_MSG);
      } else {
        setError(err.message || 'Login failed');
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="card">
      <div>
        <h1>Sign In</h1>
        <p className="muted">Enter your SANeX email and password.</p>
      </div>

      {(error || notice) && <div className="alert alert-error">{error || notice}</div>}

      <form className="stack" onSubmit={handleSubmit}>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="student1@sanex.local"
          />
        </div>

        <div className="field">
          <label htmlFor="password">Password</label>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
          />
        </div>

        <button className="btn btn-primary" type="submit" disabled={loading}>
          {loading ? 'Signing in...' : 'Authenticate'}
        </button>
      </form>

      <p className="muted">First login links this account to this phone.</p>
    </div>
  );
}
