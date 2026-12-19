import { useEffect, useState } from 'react';
import { api, DEVICE_MISMATCH_MSG, setOnDeviceMismatch } from './api.js';
import { ChangePassword } from './components/ChangePassword.jsx';
import { Groups } from './components/Groups.jsx';
import { History } from './components/History.jsx';
import { Home } from './components/Home.jsx';
import { Login } from './components/Login.jsx';
import { ManageClasses } from './components/ManageClasses.jsx';
import { Rooms } from './components/Rooms.jsx';
import { ScanFlow } from './components/ScanFlow.jsx';
import { Users } from './components/Users.jsx';

export function App() {
  const [user, setUser] = useState(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [view, setView] = useState('home'); // home | scan | history | classes | rooms
  const [homeNotice, setHomeNotice] = useState('');
  const [loginNotice, setLoginNotice] = useState('');
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    setOnDeviceMismatch(() => {
      setUser(null);
      setView('home');
      setHomeNotice('');
      setLoginNotice(DEVICE_MISMATCH_MSG);
    });
    return () => setOnDeviceMismatch(null);
  }, []);

  useEffect(() => {
    let active = true;
    api
      .me()
      .then((data) => {
        if (active) setUser(data.user);
      })
      .catch(() => {
        if (active) setUser(null);
      })
      .finally(() => {
        if (active) setCheckingSession(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await api.logout();
    } finally {
      setUser(null);
      setView('home');
      setHomeNotice('');
      setLoggingOut(false);
    }
  }

  function handleBackHome(notice = '') {
    setHomeNotice(notice);
    setView('home');
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <span className="brand">SANeX Attendance</span>
        {user && <span className="role-pill">{user.role}</span>}
      </header>

      {checkingSession ? (
        <div className="card">
          <p className="muted">Checking session...</p>
        </div>
      ) : !user ? (
        <Login
          notice={loginNotice}
          onSuccess={(loggedInUser) => {
            setUser(loggedInUser);
            setHomeNotice('');
            setLoginNotice('');
            setView('home');
          }}
        />
      ) : view === 'scan' && user.role === 'student' ? (
        <ScanFlow onBackHome={handleBackHome} />
      ) : view === 'history' && user.role === 'student' ? (
        <History onBack={() => handleBackHome()} />
      ) : view === 'classes' && (user.role === 'teacher' || user.role === 'admin') ? (
        <ManageClasses onBack={() => handleBackHome()} />
      ) : view === 'groups' && (user.role === 'teacher' || user.role === 'admin') ? (
        <Groups onBack={() => handleBackHome()} />
      ) : view === 'rooms' && user.role === 'admin' ? (
        <Rooms onBack={() => handleBackHome()} />
      ) : view === 'users' && user.role === 'admin' ? (
        <Users currentUser={user} onBack={() => handleBackHome()} />
      ) : view === 'change-password' ? (
        <ChangePassword onBack={() => handleBackHome()} />
      ) : (
        <Home
          user={user}
          notice={homeNotice}
          onNavigate={(next) => {
            setHomeNotice('');
            setView(next);
          }}
          onLogout={handleLogout}
          loggingOut={loggingOut}
        />
      )}
    </div>
  );
}
