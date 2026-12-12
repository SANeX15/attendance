import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { hashPassword } from './utils/password.js';

// Source of truth: docs/newAttendance.ino
export const R101_SECRET_HEX =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const DEFAULT_USERS = [
  { email: 'admin@sanex.local', name: 'SANeX Admin', role: 'admin', envKey: 'SEED_ADMIN_PASSWORD' },
  { email: 'teacher@sanex.local', name: 'Demo Teacher', role: 'teacher', envKey: 'SEED_TEACHER_PASSWORD' },
  { email: 'student1@sanex.local', name: 'Student One', role: 'student', envKey: 'SEED_STUDENT1_PASSWORD' },
  { email: 'student2@sanex.local', name: 'Student Two', role: 'student', envKey: 'SEED_STUDENT2_PASSWORD' },
];

function generateRandomPassword() {
  return crypto.randomBytes(12).toString('base64url');
}

export function seedDatabase(db, { defaultPassword = process.env.SEED_PASSWORD, logger = console } = {}) {
  const credentials = [];

  const insertUser = db.prepare(`
    INSERT OR IGNORE INTO users (email, name, password_hash, role, device_id)
    VALUES (@email, @name, @password_hash, @role, NULL)
  `);

  const insertRoom = db.prepare(`
    INSERT OR IGNORE INTO rooms (room_id, label, secret_hex, lat, lng, radius_m)
    VALUES (@room_id, @label, @secret_hex, NULL, NULL, NULL)
  `);

  const tx = db.transaction(() => {
    for (const u of DEFAULT_USERS) {
      const password = process.env[u.envKey] || defaultPassword || generateRandomPassword();
      const result = insertUser.run({
        email: u.email,
        name: u.name,
        password_hash: hashPassword(password),
        role: u.role,
      });
      if (result.changes > 0) {
        credentials.push({ email: u.email, role: u.role, password });
      }
    }

    insertRoom.run({
      room_id: 'R101',
      label: 'ROOM 101',
      secret_hex: R101_SECRET_HEX,
    });
  });

  tx();

  if (logger) {
    if (credentials.length > 0) {
      logger.log('Seeded users:');
      for (const c of credentials) {
        logger.log(`  [${c.role}] ${c.email}  password=${c.password}`);
      }
    } else {
      logger.log('Seed users already exist; skipped user creation.');
    }
    logger.log('Seeded room R101 (lat/lng/radius_m = NULL).');
  }

  return credentials;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = loadConfig();
  const db = openDb(config.dbPath);
  try {
    seedDatabase(db);
  } finally {
    db.close();
  }
}
