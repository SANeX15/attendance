import { useEffect, useState } from 'react';
import { api } from '../api.js';

function RoomEditor({ room, onSaved }) {
  const [label, setLabel] = useState(room.label || '');
  const [lat, setLat] = useState(room.lat ?? '');
  const [lng, setLng] = useState(room.lng ?? '');
  const [radius, setRadius] = useState(room.radius_m ?? 100);
  const [accuracy, setAccuracy] = useState(null);
  const [locating, setLocating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [savedMsg, setSavedMsg] = useState('');

  function handleUseCurrentLocation() {
    setError('');
    setSavedMsg('');
    if (!navigator.geolocation) {
      setError('Geolocation is not supported in this browser.');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLat(String(pos.coords.latitude));
        setLng(String(pos.coords.longitude));
        setAccuracy(Math.round(pos.coords.accuracy));
        setLocating(false);
      },
      (err) => {
        setLocating(false);
        setError(`Location error: ${err.message}`);
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  }

  async function handleSave(e) {
    e.preventDefault();
    setError('');
    setSavedMsg('');
    setSaving(true);
    try {
      const payload = {
        label: label.trim(),
        lat: lat === '' ? null : Number(lat),
        lng: lng === '' ? null : Number(lng),
        radius_m: radius === '' ? null : Number(radius),
      };
      const data = await api.updateRoom(room.room_id, payload);
      onSaved(data.room);
      setSavedMsg('Saved');
    } catch (err) {
      setError(err.message || 'Failed to update room');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="list-item stack" onSubmit={handleSave}>
      <div className="space-between">
        <strong className="mono">{room.room_id}</strong>
        {accuracy !== null && <span className="muted">GPS accuracy: ±{accuracy}m</span>}
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {savedMsg && <div className="alert alert-success">{savedMsg}</div>}
      {accuracy !== null && (
        <div className={`alert ${accuracy > 30 ? 'alert-warning' : 'alert-info'}`}>
          <div className="mono">
            Captured: {Number(lat).toFixed(6)}, {Number(lng).toFixed(6)} (±{accuracy} m)
          </div>
          {accuracy > 30 && (
            <div>Accuracy &gt; 30 m — move outdoors/near a window and try again.</div>
          )}
        </div>
      )}

      <div className="field">
        <label>Label</label>
        <input value={label} onChange={(e) => setLabel(e.target.value)} required />
      </div>

      <div className="row">
        <div className="field" style={{ flex: 1 }}>
          <label>Latitude</label>
          <input
            type="number"
            step="any"
            value={lat}
            onChange={(e) => setLat(e.target.value)}
            placeholder="Unset"
          />
        </div>
        <div className="field" style={{ flex: 1 }}>
          <label>Longitude</label>
          <input
            type="number"
            step="any"
            value={lng}
            onChange={(e) => setLng(e.target.value)}
            placeholder="Unset"
          />
        </div>
      </div>

      <div className="field">
        <label>Radius (meters, 1–5000)</label>
        <input
          type="number"
          min="1"
          max="5000"
          value={radius}
          onChange={(e) => setRadius(e.target.value)}
        />
      </div>

      <div className="row-wrap">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={handleUseCurrentLocation}
          disabled={locating}
        >
          {locating ? 'Locating...' : 'Use my current location'}
        </button>
        <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
          {saving ? 'Saving...' : 'Save Room'}
        </button>
      </div>
    </form>
  );
}

export function Rooms({ onBack }) {
  const [rooms, setRooms] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    api
      .listRooms()
      .then((data) => {
        if (active) setRooms(data.rooms || []);
      })
      .catch((err) => {
        if (active) setError(err.message || 'Failed to load rooms');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  function handleRoomSaved(updated) {
    setRooms((prev) => prev.map((r) => (r.room_id === updated.room_id ? updated : r)));
  }

  return (
    <div className="card">
      <div className="space-between">
        <h1>Rooms &amp; Geofence</h1>
        <button className="btn btn-ghost btn-sm" onClick={onBack}>
          Back
        </button>
      </div>

      {loading && <p className="muted">Loading rooms...</p>}
      {error && <div className="alert alert-error">{error}</div>}

      <div className="stack">
        {rooms.map((room) => (
          <RoomEditor key={room.room_id} room={room} onSaved={handleRoomSaved} />
        ))}
      </div>
    </div>
  );
}
