import { hashDeviceId, parseDeviceId, timingSafeHexEqual } from '../utils/device.js';

export function createDeviceGuard(db) {
  const findDeviceByUserId = db.prepare('SELECT device_id FROM users WHERE id = ?');
  const insertMismatchAudit = db.prepare(`
    INSERT INTO audit_events (user_id, event_type, room_id, details)
    VALUES (?, 'device_mismatch', NULL, ?)
  `);

  return function requireBoundDevice(req, res, next) {
    if (!req.session || !req.session.user || req.session.user.role !== 'student') {
      return next();
    }

    const userId = req.session.user.id;
    const rawDeviceId = parseDeviceId(req.get('x-device-id'));
    const row = findDeviceByUserId.get(userId);

    if (!rawDeviceId || !row || !row.device_id) {
      req.session = null;
      insertMismatchAudit.run(
        userId,
        JSON.stringify({ timestamp: new Date().toISOString(), reason: 'missing_or_unbound' })
      );
      return res.status(403).json({ error: 'device_mismatch' });
    }

    const presentedHash = hashDeviceId(rawDeviceId);
    if (!timingSafeHexEqual(row.device_id, presentedHash)) {
      req.session = null;
      insertMismatchAudit.run(
        userId,
        JSON.stringify({ timestamp: new Date().toISOString(), reason: 'hash_mismatch' })
      );
      return res.status(403).json({ error: 'device_mismatch' });
    }

    return next();
  };
}
