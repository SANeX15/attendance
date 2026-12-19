import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { PasswordModal } from './PasswordModal.jsx';

export function Users({ currentUser, onBack }) {
  const [users, setUsers] = useState([]);
  const [roleFilter, setRoleFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Create user form
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('student');
  const [password, setPassword] = useState('');
  const [creating, setCreating] = useState(false);

  // CSV import
  const [csvText, setCsvText] = useState('');
  const [importing, setImporting] = useState(false);
  const [importSkipped, setImportSkipped] = useState([]);

  // One-time password dialog
  const [modalData, setModalData] = useState(null);

  // Confirm reset device dialog
  const [resetDeviceTarget, setResetDeviceTarget] = useState(null);
  const [resettingDevice, setResettingDevice] = useState(false);

  const loadUsers = useCallback(async (filter) => {
    setLoading(true);
    setError('');
    try {
      const data = await api.listUsers(filter);
      setUsers(data.users || []);
    } catch (err) {
      setError(err.message || 'Failed to load users');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadUsers(roleFilter);
  }, [loadUsers, roleFilter]);

  async function handleCreateUser(e) {
    e.preventDefault();
    setError('');
    setCreating(true);
    try {
      const payload = {
        name: name.trim(),
        email: email.trim(),
        role,
        ...(password ? { password } : {}),
      };
      const data = await api.createUser(payload);
      setName('');
      setEmail('');
      setPassword('');
      await loadUsers(roleFilter);
      if (data.generatedPassword) {
        setModalData({
          title: 'User Created',
          entries: [{ email: data.user.email, password: data.generatedPassword }],
        });
      }
    } catch (err) {
      setError(err.message || 'Failed to create user');
    } finally {
      setCreating(false);
    }
  }

  async function handleImport(e) {
    e.preventDefault();
    setError('');
    setImportSkipped([]);
    setImporting(true);
    try {
      const data = await api.importUsers(csvText);
      setCsvText('');
      setImportSkipped(data.skipped || []);
      await loadUsers(roleFilter);
      if (data.created && data.created.length > 0) {
        setModalData({
          title: `Imported ${data.created.length} Student(s)`,
          entries: data.created.map((u) => ({ email: u.email, password: u.password })),
        });
      }
    } catch (err) {
      setError(err.message || 'CSV import failed');
    } finally {
      setImporting(false);
    }
  }

  async function handleResetPassword(userId) {
    setError('');
    try {
      const data = await api.resetUserPassword(userId);
      setModalData({
        title: 'Password Reset',
        entries: [{ email: data.email, password: data.password }],
      });
    } catch (err) {
      setError(err.message || 'Failed to reset password');
    }
  }

  async function handleConfirmResetDevice() {
    if (!resetDeviceTarget) return;
    setError('');
    setResettingDevice(true);
    try {
      await api.resetUserDevice(resetDeviceTarget.id);
      setUsers((prev) =>
        prev.map((u) => (u.id === resetDeviceTarget.id ? { ...u, device_bound: false } : u))
      );
      setResetDeviceTarget(null);
    } catch (err) {
      setError(err.message || 'Failed to reset device');
    } finally {
      setResettingDevice(false);
    }
  }

  async function handleDeleteUser(userId) {
    setError('');
    try {
      await api.deleteUser(userId);
      setUsers((prev) => prev.filter((u) => u.id !== userId));
    } catch (err) {
      setError(err.message || 'Failed to delete user');
    }
  }

  return (
    <div className="stack">
      <PasswordModal
        title={modalData?.title}
        entries={modalData?.entries}
        onClose={() => setModalData(null)}
      />

      {resetDeviceTarget && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card">
            <h2>Reset Bound Device</h2>
            <p>
              Unlink the phone bound to <strong>{resetDeviceTarget.name}</strong> (
              {resetDeviceTarget.email})? Their next login will bind a new phone.
            </p>
            <div className="row-wrap">
              <button
                className="btn btn-primary btn-sm"
                type="button"
                disabled={resettingDevice}
                onClick={handleConfirmResetDevice}
              >
                {resettingDevice ? 'Resetting...' : 'Reset Device'}
              </button>
              <button
                className="btn btn-ghost btn-sm"
                type="button"
                disabled={resettingDevice}
                onClick={() => setResetDeviceTarget(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="card">
        <div className="space-between">
          <h1>Manage Users</h1>
          <button className="btn btn-ghost btn-sm" onClick={onBack}>
            Back
          </button>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        <form className="stack" onSubmit={handleCreateUser}>
          <h2>Create User</h2>
          <div className="field">
            <label>Name</label>
            <input value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
          <div className="field">
            <label>Email</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>
          <div className="row">
            <div className="field" style={{ flex: 1 }}>
              <label>Role</label>
              <select value={role} onChange={(e) => setRole(e.target.value)}>
                <option value="student">student</option>
                <option value="teacher">teacher</option>
                <option value="admin">admin</option>
              </select>
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label>Password (optional)</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Random if blank"
              />
            </div>
          </div>
          <button className="btn btn-primary btn-sm" type="submit" disabled={creating}>
            {creating ? 'Creating...' : 'Create User'}
          </button>
        </form>
      </div>

      <div className="card">
        <h2>Import Students (CSV)</h2>
        <p className="muted">Paste lines as &quot;name,email&quot; (header optional).</p>
        <form className="stack" onSubmit={handleImport}>
          <textarea
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            placeholder={'name,email\nAlice,alice@sanex.local\nBob,bob@sanex.local'}
            required
          />
          <button className="btn btn-primary btn-sm" type="submit" disabled={importing}>
            {importing ? 'Importing...' : 'Import Students'}
          </button>
        </form>

        {importSkipped.length > 0 && (
          <div className="alert alert-warning">
            <div>Skipped {importSkipped.length} row(s):</div>
            {importSkipped.map((s) => (
              <div key={`${s.line}-${s.row}`} className="mono">
                Line {s.line}: {s.reason}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card">
        <div className="space-between">
          <h2>Users ({users.length})</h2>
          <select
            aria-label="Filter by role"
            style={{ width: 'auto', minWidth: 120 }}
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
          >
            <option value="">All roles</option>
            <option value="student">student</option>
            <option value="teacher">teacher</option>
            <option value="admin">admin</option>
          </select>
        </div>

        {loading ? (
          <p className="muted">Loading users...</p>
        ) : users.length === 0 ? (
          <p className="muted">No users found.</p>
        ) : (
          <div className="stack">
            {users.map((u) => (
              <div className="list-item" key={u.id}>
                <div className="space-between">
                  <strong>{u.name}</strong>
                  <span className="role-pill">{u.role}</span>
                </div>
                <div className="muted">{u.email}</div>
                <div className="muted">
                  Bound device: {u.device_bound ? 'Yes' : 'No'}
                </div>
                <div className="row-wrap">
                  <button
                    className="btn btn-ghost btn-sm"
                    type="button"
                    onClick={() => handleResetPassword(u.id)}
                  >
                    Reset Password
                  </button>
                  {u.role === 'student' && u.device_bound && (
                    <button
                      className="btn btn-ghost btn-sm"
                      type="button"
                      onClick={() => setResetDeviceTarget(u)}
                    >
                      Reset device
                    </button>
                  )}
                  <button
                    className="btn btn-danger btn-sm"
                    type="button"
                    disabled={u.id === currentUser.id}
                    onClick={() => handleDeleteUser(u.id)}
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
