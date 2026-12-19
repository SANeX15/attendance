export function Home({ user, notice, onNavigate, onLogout, loggingOut }) {
  const isStudent = user.role === 'student';
  const isTeacherOrAdmin = user.role === 'teacher' || user.role === 'admin';
  const isAdmin = user.role === 'admin';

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
              <button className="btn btn-primary" onClick={() => onNavigate('scan')}>
                Scan Attendance QR
              </button>
              <button className="btn" onClick={() => onNavigate('history')}>
                Attendance History
              </button>
            </>
          )}

          {isTeacherOrAdmin && (
            <button className="btn btn-primary" onClick={() => onNavigate('classes')}>
              Manage Classes
            </button>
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
