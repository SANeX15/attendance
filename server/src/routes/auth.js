import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { verifyPassword } from '../utils/password.js';

export function createAuthRouter(db, { rateLimitOptions } = {}) {
  const router = Router();
  const loginLimiter = createRateLimiter(rateLimitOptions);

  const findUserByEmail = db.prepare(
    'SELECT id, email, name, password_hash, role, device_id FROM users WHERE email = ?'
  );
  const findUserPublicById = db.prepare(
    'SELECT id, email, name, role, device_id FROM users WHERE id = ?'
  );

  router.post('/login', loginLimiter, (req, res) => {
    const { email, password } = req.body ?? {};
    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const user = findUserByEmail.get(email.trim().toLowerCase());
    if (!user || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ error: 'Invalid email or password' });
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
        device_id: user.device_id,
      },
    });
  });

  router.post('/logout', (req, res) => {
    req.session = null;
    return res.json({ ok: true });
  });

  router.get('/me', requireAuth, (req, res) => {
    const user = findUserPublicById.get(req.session.user.id);
    if (!user) {
      req.session = null;
      return res.status(401).json({ error: 'Session invalid' });
    }
    return res.json({ user });
  });

  return router;
}
