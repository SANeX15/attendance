import { useEffect, useState } from 'react';
import { api } from '../api.js';

export function History({ onBack }) {
  const [records, setRecords] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    api
      .getHistory()
      .then((data) => {
        if (active) setRecords(data.records || []);
      })
      .catch((err) => {
        if (active) setError(err.message || 'Failed to load history');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="card">
      <div className="space-between">
        <h1>Attendance History</h1>
        <button className="btn btn-ghost btn-sm" onClick={onBack}>
          Back
        </button>
      </div>

      {loading && <p className="muted">Loading records...</p>}
      {error && <div className="alert alert-error">{error}</div>}

      {!loading && !error && records.length === 0 && (
        <p className="muted">No attendance records yet.</p>
      )}

      <div className="stack">
        {records.map((rec) => (
          <div className="list-item" key={rec.id}>
            <div className="space-between">
              <strong>{rec.class_name}</strong>
              <span
                className={`badge ${rec.status === 'verified' ? 'badge-verified' : 'badge-other'}`}
              >
                {rec.status}
              </span>
            </div>
            <div className="kv">
              <span>Date</span>
              <span>{rec.session}</span>
            </div>
            {rec.session_id && (
              <div className="kv">
                <span>Session</span>
                <span className="mono">
                  #{rec.session_id}
                  {rec.session_starts_at
                    ? ` (${new Date(rec.session_starts_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`
                    : ''}
                </span>
              </div>
            )}
            <div className="kv">
              <span>Room</span>
              <span>
                {rec.room_label} ({rec.room_id})
              </span>
            </div>
            <div className="kv">
              <span>Time (UTC)</span>
              <span className="mono">{rec.created_at}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
