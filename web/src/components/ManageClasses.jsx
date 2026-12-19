import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function getTodayIst() {
  return new Date(Date.now() + 19800 * 1000).toISOString().slice(0, 10);
}

function formatSessionTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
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
  const [schedules, setSchedules] = useState([]);
  const [schedWeekday, setSchedWeekday] = useState('1');
  const [schedStart, setSchedStart] = useState('09:00');
  const [schedEnd, setSchedEnd] = useState('10:00');
  const [sessions, setSessions] = useState([]);
  const [selectedSessionReport, setSelectedSessionReport] = useState(null);
  const [linkedGroups, setLinkedGroups] = useState([]);
  const [availableGroups, setAvailableGroups] = useState([]);
  const [linkGroupId, setLinkGroupId] = useState('');
  const [unlinkTarget, setUnlinkTarget] = useState(null);
  const [unlinking, setUnlinking] = useState(false);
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
      const [enr, rep, sum, sched, sess, cg, allGroups] = await Promise.all([
        api.listEnrollments(cls.id),
        api.getClassReport(cls.id, dateStr),
        api.getClassSummary(cls.id),
        api.listClassSchedules(cls.id),
        api.listClassSessions(cls.id),
        api.listClassGroups(cls.id),
        api.listGroups(),
      ]);
      setEnrollments(enr.students || []);
      setReport({ present: rep.present || [], absent: rep.absent || [] });
      setSummary({ totalSessions: sum.totalSessions || 0, students: sum.students || [] });
      setSchedules(sched.schedules || []);
      setSessions(sess.sessions || []);
      const linked = cg.groups || [];
      setLinkedGroups(linked);
      const linkedIds = new Set(linked.map((g) => g.id));
      const avail = (allGroups.groups || []).filter((g) => !linkedIds.has(g.id));
      setAvailableGroups(avail);
      setLinkGroupId((prev) =>
        avail.some((g) => String(g.id) === prev) ? prev : avail[0] ? String(avail[0].id) : ''
      );
    } catch (err) {
      setDetailError(err.message || 'Failed to load class details');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  // Poll live marked counts every 10s while any class has an open session
  useEffect(() => {
    const hasOpen = classes.some((c) => c.active_session);
    if (!hasOpen) return;
    const timer = setInterval(() => {
      api
        .listClasses()
        .then((data) => setClasses(data.classes || []))
        .catch(() => {});
    }, 10_000);
    return () => clearInterval(timer);
  }, [classes]);

  async function handleStartSession(cls) {
    setError('');
    try {
      await api.startClassSession(cls.id, 60, 10);
      await loadClasses();
      if (selectedClass?.id === cls.id) {
        await loadClassDetail(cls, sessionDate);
      }
    } catch (err) {
      setError(err.message || 'Failed to start session');
    }
  }

  async function handleStopSession(sessionId, cls = selectedClass) {
    setError('');
    try {
      await api.stopSession(sessionId);
      await loadClasses();
      if (cls && selectedClass?.id === cls.id) {
        await loadClassDetail(cls, sessionDate);
      }
    } catch (err) {
      setError(err.message || 'Failed to stop session');
    }
  }

  async function handleExtendSession(sessionId, minutes = 15) {
    setDetailError('');
    try {
      await api.extendSession(sessionId, minutes);
      await loadClasses();
      if (selectedClass) await loadClassDetail(selectedClass, sessionDate);
    } catch (err) {
      setDetailError(err.message || 'Failed to extend session');
    }
  }

  async function handleCancelSession(sessionId) {
    setDetailError('');
    try {
      await api.cancelSession(sessionId);
      await loadClasses();
      if (selectedClass) await loadClassDetail(selectedClass, sessionDate);
    } catch (err) {
      setDetailError(err.message || 'Failed to cancel session');
    }
  }

  async function handleAddSchedule(e) {
    e.preventDefault();
    if (!selectedClass) return;
    setDetailError('');
    try {
      await api.createClassSchedule(selectedClass.id, {
        weekday: Number(schedWeekday),
        start_time: schedStart,
        end_time: schedEnd,
      });
      await loadClassDetail(selectedClass, sessionDate);
    } catch (err) {
      setDetailError(err.message || 'Failed to add schedule');
    }
  }

  async function handleDeleteSchedule(scheduleId) {
    if (!selectedClass) return;
    setDetailError('');
    try {
      await api.deleteClassSchedule(selectedClass.id, scheduleId);
      await loadClassDetail(selectedClass, sessionDate);
    } catch (err) {
      setDetailError(err.message || 'Failed to delete schedule');
    }
  }

  async function handleOpenSessionReport(sessionId) {
    setDetailError('');
    try {
      const data = await api.getSessionReport(sessionId);
      setSelectedSessionReport(data);
    } catch (err) {
      setDetailError(err.message || 'Failed to load session report');
    }
  }

  async function handleCorrectStatus(sessionId, userId, status) {
    setDetailError('');
    try {
      await api.correctSessionAttendance(sessionId, userId, status, 'Manual update');
      await handleOpenSessionReport(sessionId);
      if (selectedClass) await loadClassDetail(selectedClass, sessionDate);
    } catch (err) {
      setDetailError(err.message || 'Failed to update attendance');
    }
  }

  async function handleLinkGroup(e) {
    e.preventDefault();
    if (!selectedClass || !linkGroupId) return;
    setDetailError('');
    try {
      await api.linkClassGroup(selectedClass.id, Number(linkGroupId));
      await loadClassDetail(selectedClass, sessionDate);
    } catch (err) {
      setDetailError(err.message || 'Failed to link group');
    }
  }

  async function handleConfirmUnlinkGroup() {
    if (!selectedClass || !unlinkTarget) return;
    setUnlinking(true);
    setDetailError('');
    try {
      await api.unlinkClassGroup(selectedClass.id, unlinkTarget.id);
      setUnlinkTarget(null);
      await loadClassDetail(selectedClass, sessionDate);
    } catch (err) {
      setDetailError(err.message || 'Failed to unlink group');
    } finally {
      setUnlinking(false);
    }
  }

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
      {unlinkTarget && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card">
            <h2>Unlink Group</h2>
            <p>
              Unlink <strong>{unlinkTarget.name}</strong> from this class?{' '}
              <strong>{unlinkTarget.exclusive_count ?? 0}</strong> student(s) will lose access to
              this class (past attendance is kept).
            </p>
            <div className="row-wrap">
              <button
                className="btn btn-danger btn-sm"
                type="button"
                disabled={unlinking}
                onClick={handleConfirmUnlinkGroup}
              >
                {unlinking ? 'Unlinking...' : 'Unlink Group'}
              </button>
              <button
                className="btn btn-ghost btn-sm"
                type="button"
                disabled={unlinking}
                onClick={() => setUnlinkTarget(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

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
                  {cls.active_session && (
                    <div className="row-wrap" style={{ marginTop: 4 }}>
                      <span className="badge badge-verified">Live</span>
                      <span className="muted">
                        {cls.active_session.marked_count ?? 0} marked
                      </span>
                    </div>
                  )}
                </div>
                <div className="row-wrap">
                  {cls.active_session ? (
                    <button
                      className="btn btn-danger btn-sm"
                      onClick={() => handleStopSession(cls.active_session.id, cls)}
                    >
                      Stop
                    </button>
                  ) : (
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={() => handleStartSession(cls)}
                    >
                      Start
                    </button>
                  )}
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

          <div className="stack">
            <h3>Timetable (IST)</h3>
            <form className="row-wrap" onSubmit={handleAddSchedule}>
              <select
                style={{ width: 'auto', minWidth: 80 }}
                value={schedWeekday}
                onChange={(e) => setSchedWeekday(e.target.value)}
              >
                {WEEKDAYS.map((label, idx) => (
                  <option key={label} value={idx}>
                    {label}
                  </option>
                ))}
              </select>
              <input
                type="time"
                style={{ width: 'auto' }}
                value={schedStart}
                onChange={(e) => setSchedStart(e.target.value)}
                required
              />
              <input
                type="time"
                style={{ width: 'auto' }}
                value={schedEnd}
                onChange={(e) => setSchedEnd(e.target.value)}
                required
              />
              <button className="btn btn-primary btn-sm" type="submit">
                Add Slot
              </button>
            </form>
            {schedules.length === 0 ? (
              <p className="muted">No scheduled slots.</p>
            ) : (
              schedules.map((sc) => (
                <div className="list-item space-between" style={{ flexDirection: 'row' }} key={sc.id}>
                  <span className="mono">
                    {WEEKDAYS[sc.weekday]} {sc.start_time}–{sc.end_time}
                  </span>
                  <button
                    className="btn btn-danger btn-sm"
                    type="button"
                    onClick={() => handleDeleteSchedule(sc.id)}
                  >
                    Delete
                  </button>
                </div>
              ))
            )}
          </div>

          <div className="stack">
            <h3>Sessions ({sessions.length})</h3>
            {sessions.length === 0 ? (
              <p className="muted">No sessions yet.</p>
            ) : (
              sessions.slice(0, 10).map((s) => (
                <div className="list-item" key={s.id}>
                  <div className="space-between">
                    <span className="mono">#{s.id} ({s.source})</span>
                    <span
                      className={`badge ${s.status === 'open' ? 'badge-verified' : 'badge-other'}`}
                    >
                      {s.status}
                    </span>
                  </div>
                  <div className="muted">
                    {formatSessionTime(s.starts_at)} – {formatSessionTime(s.ends_at)} •{' '}
                    {s.marked_count ?? 0} marked
                  </div>
                  <div className="row-wrap">
                    <button
                      className="btn btn-ghost btn-sm"
                      type="button"
                      onClick={() => handleOpenSessionReport(s.id)}
                    >
                      Report
                    </button>
                    {s.status === 'open' && (
                      <>
                        <button
                          className="btn btn-ghost btn-sm"
                          type="button"
                          onClick={() => handleExtendSession(s.id, 15)}
                        >
                          +15 min
                        </button>
                        <button
                          className="btn btn-danger btn-sm"
                          type="button"
                          onClick={() => handleStopSession(s.id)}
                        >
                          Stop
                        </button>
                        <button
                          className="btn btn-danger btn-sm"
                          type="button"
                          onClick={() => handleCancelSession(s.id)}
                        >
                          Cancel
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          {selectedSessionReport && (
            <div className="list-item stack">
              <div className="space-between">
                <h3>Session #{selectedSessionReport.session.id} Report</h3>
                <div className="row-wrap">
                  <a
                    className="btn btn-ghost btn-sm"
                    href={api.getSessionReportExportUrl(selectedSessionReport.session.id)}
                    download
                  >
                    CSV
                  </a>
                  <button
                    className="btn btn-ghost btn-sm"
                    type="button"
                    onClick={() => setSelectedSessionReport(null)}
                  >
                    Close
                  </button>
                </div>
              </div>
              <div className="muted">
                Present: {selectedSessionReport.present.length} • Late:{' '}
                {selectedSessionReport.late.length} • Excused:{' '}
                {selectedSessionReport.excused.length} • Absent:{' '}
                {selectedSessionReport.absent.length}
              </div>
              {[
                ...selectedSessionReport.present,
                ...selectedSessionReport.late,
                ...selectedSessionReport.excused,
                ...selectedSessionReport.absent.map((a) => ({ ...a, status: 'absent' })),
              ].map((row) => (
                <div className="space-between" key={`${row.status}-${row.id}`}>
                  <div>
                    <div>{row.name}</div>
                    <div className="muted">{row.email}</div>
                  </div>
                  <div className="row-wrap">
                    <span
                      className={`badge ${row.status === 'verified' ? 'badge-verified' : 'badge-other'}`}
                    >
                      {row.status}
                    </span>
                    <button
                      className="btn btn-ghost btn-sm"
                      type="button"
                      onClick={() =>
                        handleCorrectStatus(
                          selectedSessionReport.session.id,
                          row.id,
                          row.status === 'verified' ? 'excused' : 'verified'
                        )
                      }
                    >
                      {row.status === 'verified' ? 'Excuse' : 'Mark Present'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="stack">
            <h3>Groups ({linkedGroups.length})</h3>
            {availableGroups.length > 0 ? (
              <form className="row" onSubmit={handleLinkGroup}>
                <select
                  style={{ flex: 1 }}
                  value={linkGroupId}
                  onChange={(e) => setLinkGroupId(e.target.value)}
                >
                  {availableGroups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name} ({g.member_count ?? 0} member(s))
                    </option>
                  ))}
                </select>
                <button className="btn btn-primary btn-sm" type="submit">
                  Link Group
                </button>
              </form>
            ) : (
              <p className="muted">
                {linkedGroups.length === 0
                  ? 'No student groups available. Create one under Student Groups.'
                  : 'All your groups are linked to this class.'}
              </p>
            )}
            {linkedGroups.map((g) => (
              <div className="list-item space-between" style={{ flexDirection: 'row' }} key={g.id}>
                <div>
                  <strong>{g.name}</strong>
                  <div className="muted">{g.member_count ?? 0} member(s)</div>
                </div>
                <button
                  className="btn btn-danger btn-sm"
                  type="button"
                  onClick={() => setUnlinkTarget(g)}
                >
                  Unlink
                </button>
              </div>
            ))}
          </div>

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
            {enrollments.map((s) => {
              const sources = Array.isArray(s.sources) ? s.sources : s.source ? [s.source] : ['direct'];
              const isDirect = sources.includes('direct');
              return (
                <div className="list-item space-between" style={{ flexDirection: 'row' }} key={s.id}>
                  <div>
                    <div className="row-wrap">
                      <strong>{s.name}</strong>
                      {sources.map((src) => (
                        <span className="role-pill" key={src}>
                          {src}
                        </span>
                      ))}
                    </div>
                    <div className="muted">{s.email}</div>
                  </div>
                  {isDirect && (
                    <button
                      className="btn btn-danger btn-sm"
                      onClick={() => handleRemoveStudent(s.id)}
                    >
                      Remove
                    </button>
                  )}
                </div>
              );
            })}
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
