import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';

const ROOM_ID_REGEX = /^[A-Za-z0-9_-]+$/;
const SECRET_HEX_REGEX = /^[0-9a-fA-F]{64}$/;

function validateGeoField(value, min, max, fieldName) {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    return { ok: false, error: `${fieldName} must be a number between ${min} and ${max}` };
  }
  return { ok: true, value };
}

export function createRoomsRouter(db) {
  const router = Router();

  const listRooms = db.prepare(`
    SELECT room_id, label, lat, lng, radius_m
    FROM rooms
    ORDER BY room_id ASC
  `);

  const findRoomPublic = db.prepare(`
    SELECT room_id, label, lat, lng, radius_m
    FROM rooms
    WHERE room_id = ?
  `);

  const insertRoom = db.prepare(`
    INSERT INTO rooms (room_id, label, secret_hex, lat, lng, radius_m)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const updateRoom = db.prepare(`
    UPDATE rooms
    SET label = ?, lat = ?, lng = ?, radius_m = ?
    WHERE room_id = ?
  `);

  router.use(requireAuth, requireRole('admin'));

  router.get('/', (_req, res) => {
    return res.json({ rooms: listRooms.all() });
  });

  router.post('/', (req, res) => {
    const { room_id, label, secret_hex, lat, lng, radius_m } = req.body ?? {};

    if (typeof room_id !== 'string' || !ROOM_ID_REGEX.test(room_id)) {
      return res.status(400).json({ error: 'Invalid room_id' });
    }
    if (typeof label !== 'string' || !label.trim()) {
      return res.status(400).json({ error: 'label is required' });
    }
    if (typeof secret_hex !== 'string' || !SECRET_HEX_REGEX.test(secret_hex)) {
      return res.status(400).json({ error: 'secret_hex must be exactly 64 hex characters' });
    }

    const latCheck = validateGeoField(lat, -90, 90, 'lat');
    if (!latCheck.ok) return res.status(400).json({ error: latCheck.error });
    const lngCheck = validateGeoField(lng, -180, 180, 'lng');
    if (!lngCheck.ok) return res.status(400).json({ error: lngCheck.error });
    const radCheck = validateGeoField(radius_m, 1, 5000, 'radius_m');
    if (!radCheck.ok) return res.status(400).json({ error: radCheck.error });

    if (findRoomPublic.get(room_id)) {
      return res.status(409).json({ error: 'Room already exists' });
    }

    insertRoom.run(
      room_id,
      label.trim(),
      secret_hex.toLowerCase(),
      latCheck.value,
      lngCheck.value,
      radCheck.value
    );

    return res.status(201).json({ room: findRoomPublic.get(room_id) });
  });

  router.patch('/:roomId', (req, res) => {
    const { roomId } = req.params;
    const existing = findRoomPublic.get(roomId);
    if (!existing) {
      return res.status(404).json({ error: 'Room not found' });
    }

    const { label, lat, lng, radius_m } = req.body ?? {};

    let nextLabel = existing.label;
    if (label !== undefined) {
      if (typeof label !== 'string' || !label.trim()) {
        return res.status(400).json({ error: 'label must be a non-empty string' });
      }
      nextLabel = label.trim();
    }

    let nextLat = existing.lat;
    if (lat !== undefined) {
      const latCheck = validateGeoField(lat, -90, 90, 'lat');
      if (!latCheck.ok) return res.status(400).json({ error: latCheck.error });
      nextLat = latCheck.value;
    }

    let nextLng = existing.lng;
    if (lng !== undefined) {
      const lngCheck = validateGeoField(lng, -180, 180, 'lng');
      if (!lngCheck.ok) return res.status(400).json({ error: lngCheck.error });
      nextLng = lngCheck.value;
    }

    let nextRadius = existing.radius_m;
    if (radius_m !== undefined) {
      const radCheck = validateGeoField(radius_m, 1, 5000, 'radius_m');
      if (!radCheck.ok) return res.status(400).json({ error: radCheck.error });
      nextRadius = radCheck.value;
    }

    updateRoom.run(nextLabel, nextLat, nextLng, nextRadius, roomId);
    return res.json({ room: findRoomPublic.get(roomId) });
  });

  return router;
}
