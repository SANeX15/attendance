import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';

function getTodayIst() {
  return new Date(Date.now() + 19800 * 1000).toISOString().slice(0, 10);
}

export function ManageClasses({ onBack }) {
  const [classes, setClasses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [newName, setNewName] = useState('');
  const [newRoomId, setNewRoomId] = useState('R101');
  const [creating, setCreating] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null); // { cls, enrollments, attendanceRecords }
  const [deleting, setDeleting] = useState(false);

  const [selectedClass, setSelectedClass] = useState(null);
  const [enrollments, setEnrollments] = useState([]);
  const [studentEmail, setStudentEmail] = useState('');
  const [sessionDate, setSessionDate] = useState(getTodayIst);
  const [report, setReport] = useState({ present: [], absent: [] });
  const [reportTab, setReportTab] = useState('present'); // present | absent
  const [summary, setSummary] = useState({ totalSessions: 0, students: [] });
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');

  const loadClasses = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api.listClasses();
      setClasses(data.classes || []);
    } catch (err) {
      setError(err.message || 'Failed to load classes');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadClasses();
  }, [loadClasses]);

  const loadClassDetail = useCallback(async (cls, dateStr) => {
    setDetailLoading(true);
    setDetailError('');
    try {
      const [enr, rep, sum] = await Promise.all([
        api.listEnrollments(cls.id),
        api.getClassReport(cls.id, dateStr),
        api.getClassSummary(cls.id),
      ]);
      setEnrollments(enr.students || []);
      setReport({ present: rep.present || [], absent: rep.absent || [] });
      setSummary({ totalSessions: sum.totalSessions || 0, students: sum.students || [] });
    } catch (err) {
      setDetailError(err.message || 'Failed to load class details');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  function handleSelectClass(cls) {
    setSelectedClass(cls);
    loadClassDetail(cls, sessionDate);
  }

  async function handleCreateClass(e) {
    e.preventDefault();
    setError('');
    setCreating(true);
    try {
      const data = await api.createClass(newName.trim(), newRoomId.trim());
      setClasses((prev) => [data.class, ...prev]);
      setNewName('');
    } catch (err) {
      setError(err.message || 'Failed to create class');
    } finally {
      setCreating(false);
    }
  }

  async function handleRequestDelete(cls) {
    setError('');
    try {
      const preview = await api.getClassDeletePreview(cls.id);
      setDeleteTarget({
        cls,
        enrollments: preview.enrollments ?? 0,
        attendanceRecords: preview.attendanceRecords ?? 0,
      });
    } catch (err) {
      setError(err.message || 'Failed to load delete preview');
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    const classId = deleteTarget.cls.id;
    setError('');
    setDeleting(true);
    try {
      await api.deleteClass(classId);
      setClasses((prev) => prev.filter((c) => c.id !== classId));
      if (selectedClass?.id === classId) {
        setSelectedClass(null);
      }
      setDeleteTarget(null);
    } catch (err) {
      setError(err.message || 'Failed to delete class');
    } finally {
      setDeleting(false);
    }
  }

  async function handleEnroll(e) {
    e.preventDefault();
    if (!selectedClass) return;
    setDetailError('');
    try {
      await api.enrollStudent(selectedClass.id, studentEmail.trim());
      setStudentEmail('');
      await loadClassDetail(selectedClass, sessionDate);
    } catch (err) {
      setDetailError(err.message || 'Failed to enroll student');
    }
  }

  async function handleRemoveByEmail(e) {
    e.preventDefault();
    if (!selectedClass) return;
    setDetailError('');
    const target = enrollments.find(
      (s) => s.email.toLowerCase() === studentEmail.trim().toLowerCase()
    );
    if (!target) {
      setDetailError('Student email is not enrolled in this class.');
      return;
    }
    try {
      await api.removeEnrollment(selectedClass.id, target.id);
      setStudentEmail('');
      await loadClassDetail(selectedClass, sessionDate);
    } catch (err) {
      setDetailError(err.message || 'Failed to remove student');
    }
  }

  async function handleRemoveStudent(userId) {
    if (!selectedClass) return;
    setDetailError('');
    try {
      await api.removeEnrollment(selectedClass.id, userId);
      await loadClassDetail(selectedClass, sessionDate);
    } catch (err) {
      setDetailError(err.message || 'Failed to remove student');
    }
  }

  function handleDateChange(nextDate) {
    setSessionDate(nextDate);
    if (selectedClass) {
      loadClassDetail(selectedClass, nextDate);
    }
  }

  return (
    <div className="stack">
      {deleteTarget && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card">
            <h2>Confirm Class Deletion</h2>
            <p>
              Delete <strong>{deleteTarget.cls.name}</strong>? This permanently removes{' '}
              <strong>{deleteTarget.enrollments}</strong> enrolled students and{' '}
              <strong>{deleteTarget.attendanceRecords}</strong> attendance records.
            </p>
            <div className="row-wrap">
              <button
                className="btn btn-danger btn-sm"
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
              >
                {deleting ? 'Deleting...' : 'Delete Permanently'}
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
          <h1>Manage Classes</h1>
          <button className="btn btn-ghost btn-sm" onClick={onBack}>
            Back
          </button>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        <form className="stack" onSubmit={handleCreateClass}>
          <div className="row">
            <div className="field" style={{ flex: 2 }}>
              <label>Class Name</label>
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="CS101"
                required
              />
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label>Room ID</label>
              <input
                value={newRoomId}
                onChange={(e) => setNewRoomId(e.target.value)}
                placeholder="R101"
                required
              />
            </div>
          </div>
          <button className="btn btn-primary btn-sm" type="submit" disabled={creating}>
            {creating ? 'Creating...' : 'Create Class'}
          </button>
        </form>

        {loading && <p className="muted">Loading classes...</p>}

        {!loading && classes.length === 0 && <p className="muted">No classes yet.</p>}

        <div className="stack">
          {classes.map((cls) => (
            <div className="list-item" key={cls.id}>
              <div className="space-between">
                <div>
                  <strong>{cls.name}</strong>
                  <div className="muted">
                    {cls.room_label} ({cls.room_id})
                  </div>
                </div>
                <div className="row">
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => handleSelectClass(cls)}
                  >
                    Open
                  </button>
                  <button
                    className="btn btn-danger btn-sm"
                    onClick={() => handleRequestDelete(cls)}
                  >
                    Delete
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {selectedClass && (
        <div className="card">
          <div className="space-between">
            <h2>
              {selectedClass.name} ({selectedClass.room_id})
            </h2>
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => setSelectedClass(null)}
            >
              Close
            </button>
          </div>

          {detailError && <div className="alert alert-error">{detailError}</div>}
          {detailLoading && <p className="muted">Loading class data...</p>}

          <form className="stack" onSubmit={handleEnroll}>
            <div className="field">
              <label>Student Email (Enroll or Remove)</label>
              <input
                type="email"
                value={studentEmail}
                onChange={(e) => setStudentEmail(e.target.value)}
                placeholder="student1@sanex.local"
                required
              />
            </div>
            <div className="row-wrap">
              <button className="btn btn-primary btn-sm" type="submit">
                Enroll Student
              </button>
              <button
                className="btn btn-danger btn-sm"
                type="button"
                onClick={handleRemoveByEmail}
              >
                Remove by Email
              </button>
            </div>
          </form>

          <div className="stack">
            <h3>Enrolled Students ({enrollments.length})</h3>
            {enrollments.length === 0 && <p className="muted">No students enrolled.</p>}
            {enrollments.map((s) => (
              <div className="list-item space-between" style={{ flexDirection: 'row' }} key={s.id}>
                <div>
                  <div>{s.name}</div>
                  <div className="muted">{s.email}</div>
                </div>
                <button
                  className="btn btn-danger btn-sm"
                  onClick={() => handleRemoveStudent(s.id)}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>

          <div className="stack">
            <div className="space-between">
              <h3>Daily Report</h3>
              <a
                className="btn btn-ghost btn-sm"
                href={api.getClassReportExportUrl(selectedClass.id, sessionDate)}
                download
              >
                Download Report CSV
              </a>
            </div>
            <div className="field">
              <label>Session Date (IST)</label>
              <input
                type="date"
                value={sessionDate}
                onChange={(e) => handleDateChange(e.target.value)}
              />
            </div>

            <div className="tabs">
              <button
                type="button"
                className={`tab ${reportTab === 'present' ? 'tab-active' : ''}`}
                onClick={() => setReportTab('present')}
              >
                Present ({report.present.length})
              </button>
              <button
                type="button"
                className={`tab ${reportTab === 'absent' ? 'tab-active' : ''}`}
                onClick={() => setReportTab('absent')}
              >
                Absent ({report.absent.length})
              </button>
            </div>

            {reportTab === 'present' ? (
              report.present.length === 0 ? (
                <p className="muted">No present students for {sessionDate}.</p>
              ) : (
                report.present.map((rec) => (
                  <div className="list-item" key={rec.id}>
                    <div className="space-between">
                      <strong>{rec.name}</strong>
                      <span className="badge badge-verified">{rec.status}</span>
                    </div>
                    <div className="muted">
                      {rec.email} • <span className="mono">{rec.created_at}</span>
                    </div>
                  </div>
                ))
              )
            ) : report.absent.length === 0 ? (
              <p className="muted">No absent students for {sessionDate}.</p>
            ) : (
              report.absent.map((rec) => (
                <div className="list-item" key={rec.id}>
                  <div className="space-between">
                    <strong>{rec.name}</strong>
                    <span className="badge badge-other">absent</span>
                  </div>
                  <div className="muted">{rec.email}</div>
                </div>
              ))
            )}
          </div>

          <div className="stack">
            <div className="space-between">
              <h3>Attendance Summary ({summary.totalSessions} session(s))</h3>
              <a
                className="btn btn-ghost btn-sm"
                href={api.getClassSummaryExportUrl(selectedClass.id)}
                download
              >
                Download Summary CSV
              </a>
            </div>
            {summary.students.length === 0 ? (
              <p className="muted">No enrolled students.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Student</th>
                      <th>Attended</th>
                      <th>%</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.students.map((s) => (
                      <tr key={s.id}>
                        <td>
                          <div>{s.name}</div>
                          <div className="muted">{s.email}</div>
                        </td>
                        <td className="mono">
                          {s.attended}/{s.totalSessions}
                        </td>
                        <td className="mono">{s.percentage}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
