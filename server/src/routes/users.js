import crypto from 'node:crypto';
import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { hashPassword } from '../utils/password.js';

const VALID_ROLES = new Set(['admin', 'teacher', 'student']);
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function generateRandomPassword() {
  return crypto.randomBytes(9).toString('base64url');
}

function parseCsvLine(line) {
  const cells = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

export function createUsersRouter(db) {
  const router = Router();
  router.use(requireAuth, requireRole('admin'));

  const listAllUsers = db.prepare(`
    SELECT id, name, email, role, (device_id IS NOT NULL) AS device_bound
    FROM users
    ORDER BY id ASC
  `);

  const listUsersByRole = db.prepare(`
    SELECT id, name, email, role, (device_id IS NOT NULL) AS device_bound
    FROM users
    WHERE role = ?
    ORDER BY id ASC
  `);

  const findUserById = db.prepare(`
    SELECT id, name, email, role, (device_id IS NOT NULL) AS device_bound
    FROM users
    WHERE id = ?
  `);

  const findUserByEmail = db.prepare('SELECT id FROM users WHERE email = ?');

  const insertUser = db.prepare(`
    INSERT INTO users (name, email, password_hash, role, device_id)
    VALUES (?, ?, ?, ?, NULL)
  `);

  const updatePasswordHash = db.prepare('UPDATE users SET password_hash = ? WHERE id = ?');
  const clearDeviceId = db.prepare('UPDATE users SET device_id = NULL WHERE id = ?');
  const insertAuditEvent = db.prepare(`
    INSERT INTO audit_events (user_id, event_type, room_id, details)
    VALUES (?, ?, NULL, ?)
  `);
  const deleteUser = db.prepare('DELETE FROM users WHERE id = ?');

  function formatUser(row) {
    return {
      id: row.id,
      name: row.name,
      email: row.email,
      role: row.role,
      device_bound: Boolean(row.device_bound),
    };
  }

  router.get('/', (req, res) => {
    const role = typeof req.query.role === 'string' ? req.query.role.trim() : '';
    if (role) {
      if (!VALID_ROLES.has(role)) {
        return res.status(400).json({ error: 'Invalid role filter' });
      }
      return res.json({ users: listUsersByRole.all(role).map(formatUser) });
    }
    return res.json({ users: listAllUsers.all().map(formatUser) });
  });

  router.post('/', (req, res) => {
    const { name, email, role, password } = req.body ?? {};
    if (typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Name is required' });
    }
    if (typeof email !== 'string' || !EMAIL_REGEX.test(email.trim().toLowerCase())) {
      return res.status(400).json({ error: 'Valid email is required' });
    }
    if (typeof role !== 'string' || !VALID_ROLES.has(role)) {
      return res.status(400).json({ error: 'Valid role (admin, teacher, student) is required' });
    }

    const cleanEmail = email.trim().toLowerCase();
    if (findUserByEmail.get(cleanEmail)) {
      return res.status(409).json({ error: 'Email already exists' });
    }

    let plainPassword;
    let generatedPassword = null;
    if (typeof password === 'string' && password.length > 0) {
      if (password.length < 8) {
        return res.status(400).json({ error: 'Password must be at least 8 characters' });
      }
      plainPassword = password;
    } else {
      plainPassword = generateRandomPassword();
      generatedPassword = plainPassword;
    }

    const info = insertUser.run(name.trim(), cleanEmail, hashPassword(plainPassword), role);
    const created = formatUser(findUserById.get(info.lastInsertRowid));
    return res.status(201).json({
      user: created,
      ...(generatedPassword ? { generatedPassword } : {}),
    });
  });

  router.post('/import', (req, res) => {
    const { csv } = req.body ?? {};
    if (typeof csv !== 'string' || !csv.trim()) {
      return res.status(400).json({ error: 'CSV text is required' });
    }

    const lines = csv.split(/\r?\n/);
    const created = [];
    const skipped = [];

    const tx = db.transaction(() => {
      for (let idx = 0; idx < lines.length; idx++) {
        const raw = lines[idx].trim();
        if (!raw) continue;

        const cells = parseCsvLine(raw);
        if (cells.length < 2) {
          skipped.push({ line: idx + 1, row: raw, reason: 'Expected name,email' });
          continue;
        }

        const [rawName, rawEmail] = cells;
        if (
          idx === 0 &&
          rawName.toLowerCase() === 'name' &&
          rawEmail.toLowerCase() === 'email'
        ) {
          continue;
        }

        const name = rawName.trim();
        const email = rawEmail.trim().toLowerCase();
        if (!name || !EMAIL_REGEX.test(email)) {
          skipped.push({ line: idx + 1, row: raw, reason: 'Invalid name or email' });
          continue;
        }

        if (findUserByEmail.get(email)) {
          skipped.push({ line: idx + 1, row: raw, reason: 'Duplicate email' });
          continue;
        }

        const password = generateRandomPassword();
        const info = insertUser.run(name, email, hashPassword(password), 'student');
        created.push({ id: Number(info.lastInsertRowid), name, email, password });
      }
    });

    tx();
    return res.status(201).json({ created, skipped });
  });

  router.post('/:id/reset-password', (req, res) => {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: 'Invalid user id' });
    }
    const user = findUserById.get(userId);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const password = generateRandomPassword();
    updatePasswordHash.run(hashPassword(password), userId);
    return res.json({ id: user.id, email: user.email, password });
  });

  router.post('/:id/reset-device', (req, res) => {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: 'Invalid user id' });
    }
    const user = findUserById.get(userId);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    clearDeviceId.run(userId);
    insertAuditEvent.run(
      req.session.user.id,
      'device_reset',
      JSON.stringify({
        targetUserId: user.id,
        adminId: req.session.user.id,
        timestamp: new Date().toISOString(),
      })
    );
    return res.json({ ok: true, id: user.id });
  });

  router.delete('/:id', (req, res) => {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: 'Invalid user id' });
    }
    if (userId === req.session.user.id) {
      return res.status(400).json({ error: 'Cannot delete your own account' });
    }
    const user = findUserById.get(userId);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    try {
      deleteUser.run(userId);
      return res.json({ ok: true });
    } catch (err) {
      if (err && /FOREIGN KEY constraint failed/.test(err.message)) {
        return res.status(409).json({
          error: 'User has existing classes or attendance records and cannot be deleted',
        });
      }
      throw err;
    }
  });

  return router;
}
