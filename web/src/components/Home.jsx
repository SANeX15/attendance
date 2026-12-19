import { useEffect, useState } from 'react';
import { api } from '../api.js';

export function Home({ user, notice, onNavigate, onLogout, loggingOut }) {
  const isStudent = user.role === 'student';
  const isTeacherOrAdmin = user.role === 'teacher' || user.role === 'admin';
  const isAdmin = user.role === 'admin';

  const [liveCount, setLiveCount] = useState(null);

  useEffect(() => {
    if (!isStudent) return;
    let active = true;
    api
      .listClasses()
      .then((data) => {
        if (!active) return;
        const count = (data.classes || []).filter((c) => c.active_session).length;
        setLiveCount(count);
      })
      .catch(() => {
        if (active) setLiveCount(0);
      });
    return () => {
      active = false;
    };
  }, [isStudent]);

  return (
    <div className="stack">
      {notice && <div className="alert alert-info">{notice}</div>}

      <div className="card">
        <div>
          <h1>Welcome, {user.name || user.email}</h1>
          <p className="muted">{user.email}</p>
        </div>

        <div className="stack">
          {isStudent && (
            <>
              {liveCount === 0 && (
                <div className="alert alert-warning">No live class</div>
              )}
              <button
                className="btn btn-primary"
                onClick={() => onNavigate('scan')}
              >
                {liveCount > 0 ? `Scan Attendance QR (${liveCount} live)` : 'Scan Attendance QR'}
              </button>
              <button className="btn" onClick={() => onNavigate('history')}>
                Attendance History
              </button>
            </>
          )}

          {isTeacherOrAdmin && (
            <>
              <button className="btn btn-primary" onClick={() => onNavigate('classes')}>
                Manage Classes
              </button>
              <button className="btn" onClick={() => onNavigate('groups')}>
                Student Groups
              </button>
            </>
          )}

          {isAdmin && (
            <>
              <button className="btn" onClick={() => onNavigate('rooms')}>
                Rooms &amp; Geofence
              </button>
              <button className="btn" onClick={() => onNavigate('users')}>
                Manage Users
              </button>
            </>
          )}

          <button className="btn btn-ghost" onClick={() => onNavigate('change-password')}>
            Change Password
          </button>

          <button className="btn btn-danger" onClick={onLogout} disabled={loggingOut}>
            {loggingOut ? 'Logging out...' : 'Logout'}
          </button>
        </div>
      </div>
    </div>
  );
}
