import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { PasswordModal } from './PasswordModal.jsx';

export function Groups({ onBack }) {
  const [groups, setGroups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState(null); // { group, affectedClasses, memberCount }
  const [deleting, setDeleting] = useState(false);

  const [selectedGroup, setSelectedGroup] = useState(null);
  const [members, setMembers] = useState([]);
  const [memberEmail, setMemberEmail] = useState('');
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');

  const [csvText, setCsvText] = useState('');
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState(null);
  const [modalData, setModalData] = useState(null);

  const loadGroups = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api.listGroups();
      setGroups(data.groups || []);
    } catch (err) {
      setError(err.message || 'Failed to load groups');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadGroups();
  }, [loadGroups]);

  const loadMembers = useCallback(async (group) => {
    setDetailLoading(true);
    setDetailError('');
    try {
      const data = await api.listGroupMembers(group.id);
      setMembers(data.members || []);
    } catch (err) {
      setDetailError(err.message || 'Failed to load members');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  function handleOpenGroup(group) {
    setSelectedGroup(group);
    setImportResult(null);
    loadMembers(group);
  }

  async function handleCreateGroup(e) {
    e.preventDefault();
    setError('');
    setCreating(true);
    try {
      const data = await api.createGroup(newName.trim());
      setGroups((prev) => [...prev, data.group]);
      setNewName('');
    } catch (err) {
      setError(err.message || 'Failed to create group');
    } finally {
      setCreating(false);
    }
  }

  async function handleRequestDelete(group) {
    setError('');
    try {
      const preview = await api.getGroupDeletePreview(group.id);
      setDeleteTarget({
        group,
        affectedClasses: preview.affectedClasses ?? 0,
        memberCount: preview.memberCount ?? group.member_count ?? 0,
      });
    } catch (err) {
      setError(err.message || 'Failed to load delete preview');
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    setError('');
    try {
      const groupId = deleteTarget.group.id;
      await api.deleteGroup(groupId);
      setGroups((prev) => prev.filter((g) => g.id !== groupId));
      if (selectedGroup?.id === groupId) {
        setSelectedGroup(null);
        setMembers([]);
      }
      setDeleteTarget(null);
    } catch (err) {
      setError(err.message || 'Failed to delete group');
    } finally {
      setDeleting(false);
    }
  }

  async function handleAddMember(e) {
    e.preventDefault();
    if (!selectedGroup) return;
    setDetailError('');
    try {
      await api.addGroupMember(selectedGroup.id, memberEmail.trim());
      setMemberEmail('');
      await Promise.all([loadMembers(selectedGroup), loadGroups()]);
    } catch (err) {
      setDetailError(err.message || 'Failed to add member');
    }
  }

  async function handleRemoveMember(userId) {
    if (!selectedGroup) return;
    setDetailError('');
    try {
      await api.removeGroupMember(selectedGroup.id, userId);
      await Promise.all([loadMembers(selectedGroup), loadGroups()]);
    } catch (err) {
      setDetailError(err.message || 'Failed to remove member');
    }
  }

  async function handleImport(e) {
    e.preventDefault();
    if (!selectedGroup) return;
    setDetailError('');
    setImportResult(null);
    setImporting(true);
    try {
      const data = await api.importGroupMembers(selectedGroup.id, csvText);
      setCsvText('');
      setImportResult(data);
      await Promise.all([loadMembers(selectedGroup), loadGroups()]);
      if (data.created && data.created.length > 0) {
        setModalData({
          title: `Created ${data.created.length} Student(s)`,
          entries: data.created.map((u) => ({ email: u.email, password: u.password })),
        });
      }
    } catch (err) {
      setDetailError(err.message || 'CSV import failed');
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="stack">
      <PasswordModal
        title={modalData?.title}
        entries={modalData?.entries}
        onClose={() => setModalData(null)}
      />

      {deleteTarget && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card">
            <h2>Confirm Group Deletion</h2>
            <p>
              Delete <strong>{deleteTarget.group.name}</strong>? This will unlink it from{' '}
              <strong>{deleteTarget.affectedClasses}</strong> class(es) and remove{' '}
              <strong>{deleteTarget.memberCount}</strong> membership(s). Past attendance is kept.
            </p>
            <div className="row-wrap">
              <button
                className="btn btn-danger btn-sm"
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
              >
                {deleting ? 'Deleting...' : 'Delete Group'}
              </button>
              <button
                className="btn btn-ghost btn-sm"
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="card">
        <div className="space-between">
          <h1>Student Groups</h1>
          <button className="btn btn-ghost btn-sm" onClick={onBack}>
            Back
          </button>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        <form className="row" onSubmit={handleCreateGroup}>
          <input
            style={{ flex: 1 }}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Group name (e.g. CS-A 2026)"
            maxLength={80}
            required
          />
          <button className="btn btn-primary btn-sm" type="submit" disabled={creating}>
            {creating ? 'Creating...' : 'Create'}
          </button>
        </form>

        {loading ? (
          <p className="muted">Loading groups...</p>
        ) : groups.length === 0 ? (
          <p className="muted">No student groups yet. Create a preset list above.</p>
        ) : (
          <div className="stack">
            {groups.map((g) => (
              <div className="list-item" key={g.id}>
                <div className="space-between">
                  <div>
                    <strong>{g.name}</strong>
                    <div className="muted">
                      {g.member_count ?? 0} member(s) • {g.class_count ?? 0} class(es)
                    </div>
                  </div>
                  <div className="row-wrap">
                    <button
                      className="btn btn-ghost btn-sm"
                      type="button"
                      onClick={() => handleOpenGroup(g)}
                    >
                      Open
                    </button>
                    <button
                      className="btn btn-danger btn-sm"
                      type="button"
                      onClick={() => handleRequestDelete(g)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {selectedGroup && (
        <div className="card">
          <div className="space-between">
            <h2>{selectedGroup.name}</h2>
            <button
              className="btn btn-ghost btn-sm"
              type="button"
              onClick={() => setSelectedGroup(null)}
            >
              Close
            </button>
          </div>

          {detailError && <div className="alert alert-error">{detailError}</div>}
          {detailLoading && <p className="muted">Loading members...</p>}

          <form className="row" onSubmit={handleAddMember}>
            <input
              type="email"
              style={{ flex: 1 }}
              value={memberEmail}
              onChange={(e) => setMemberEmail(e.target.value)}
              placeholder="student@sanex.local"
              required
            />
            <button className="btn btn-primary btn-sm" type="submit">
              Add Member
            </button>
          </form>

          <div className="stack">
            <h3>Import Members (CSV)</h3>
            <p className="muted">
              Paste &quot;name,email&quot; lines (max 500 rows). Unknown emails create student
              accounts with random passwords shown once.
            </p>
            <form className="stack" onSubmit={handleImport}>
              <textarea
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                placeholder={'name,email\nAlice,alice@sanex.local\nBob,bob@sanex.local'}
                required
              />
              <button className="btn btn-primary btn-sm" type="submit" disabled={importing}>
                {importing ? 'Importing...' : 'Import CSV'}
              </button>
            </form>

            {importResult && (
              <div className="alert alert-info">
                <div>
                  Created {importResult.created?.length ?? 0}, added{' '}
                  {importResult.added?.length ?? 0} existing, skipped{' '}
                  {importResult.skipped?.length ?? 0}.
                </div>
                {(importResult.skipped || []).map((s) => (
                  <div key={`${s.line}-${s.row}`} className="mono">
                    Line {s.line}: {s.reason}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="stack">
            <h3>Members ({members.length})</h3>
            {!detailLoading && members.length === 0 ? (
              <p className="muted">No members in this group yet.</p>
            ) : (
              members.map((m) => (
                <div
                  className="list-item space-between"
                  style={{ flexDirection: 'row' }}
                  key={m.id}
                >
                  <div>
                    <div>{m.name}</div>
                    <div className="muted">{m.email}</div>
                  </div>
                  <button
                    className="btn btn-danger btn-sm"
                    type="button"
                    onClick={() => handleRemoveMember(m.id)}
                  >
                    Remove
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
