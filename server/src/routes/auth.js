import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { createDeviceGuard } from '../middleware/device.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { hashDeviceId, parseDeviceId, timingSafeHexEqual } from '../utils/device.js';
import { hashPassword, verifyPassword } from '../utils/password.js';

export function createAuthRouter(db, { rateLimitOptions } = {}) {
  const router = Router();
  const loginLimiter = createRateLimiter(rateLimitOptions);
  const requireBoundDevice = createDeviceGuard(db);

  const findUserByEmail = db.prepare(
    'SELECT id, email, name, password_hash, role, device_id FROM users WHERE email = ?'
  );
  const findUserPublicById = db.prepare(
    'SELECT id, email, name, role, device_id FROM users WHERE id = ?'
  );
  const findUserAuthById = db.prepare(
    'SELECT id, password_hash FROM users WHERE id = ?'
  );
  const updatePasswordById = db.prepare(
    'UPDATE users SET password_hash = ? WHERE id = ?'
  );
  const bindDeviceIfNull = db.prepare(
    'UPDATE users SET device_id = ? WHERE id = ? AND device_id IS NULL'
  );
  const findDeviceById = db.prepare('SELECT device_id FROM users WHERE id = ?');
  const insertMismatchAudit = db.prepare(`
    INSERT INTO audit_events (user_id, event_type, room_id, details)
    VALUES (?, 'device_mismatch', NULL, ?)
  `);

  router.post('/login', loginLimiter, (req, res) => {
    const { email, password } = req.body ?? {};
    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const user = findUserByEmail.get(email.trim().toLowerCase());
    if (!user || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    let boundDeviceId = user.device_id;
    if (user.role === 'student') {
      const rawDeviceId = parseDeviceId(req.get('x-device-id'));
      if (!rawDeviceId) {
        return res.status(400).json({ error: 'Missing or invalid X-Device-Id header' });
      }
      const presentedHash = hashDeviceId(rawDeviceId);

      if (!boundDeviceId) {
        const bindRes = bindDeviceIfNull.run(presentedHash, user.id);
        if (bindRes.changes === 1) {
          boundDeviceId = presentedHash;
        } else {
          boundDeviceId = findDeviceById.get(user.id)?.device_id ?? null;
        }
      }

      if (!boundDeviceId || !timingSafeHexEqual(boundDeviceId, presentedHash)) {
        insertMismatchAudit.run(
          user.id,
          JSON.stringify({ timestamp: new Date().toISOString(), source: 'login' })
        );
        return res.status(403).json({ error: 'device_mismatch' });
      }
    }

    req.session.user = {
      id: user.id,
      email: user.email,
      role: user.role,
    };

    return res.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        device_id: boundDeviceId,
      },
    });
  });

  router.post('/logout', (req, res) => {
    req.session = null;
    return res.json({ ok: true });
  });

  router.get('/me', requireAuth, requireBoundDevice, (req, res) => {
    const user = findUserPublicById.get(req.session.user.id);
    if (!user) {
      req.session = null;
      return res.status(401).json({ error: 'Session invalid' });
    }
    return res.json({ user });
  });

  router.post('/change-password', requireAuth, loginLimiter, (req, res) => {
    const { current, new: nextPassword } = req.body ?? {};
    if (typeof current !== 'string' || !current || typeof nextPassword !== 'string') {
      return res.status(400).json({ error: 'Current and new passwords are required' });
    }
    if (nextPassword.length < 8) {
      return res.status(400).json({ error: 'New password must be at least 8 characters' });
    }

    const user = findUserAuthById.get(req.session.user.id);
    if (!user || !verifyPassword(current, user.password_hash)) {
      return res.status(401).json({ error: 'Current password is incorrect' });
    }

    updatePasswordById.run(hashPassword(nextPassword), user.id);
    return res.json({ ok: true });
  });

  return router;
}
