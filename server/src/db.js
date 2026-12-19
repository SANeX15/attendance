import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const BASE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'teacher', 'student')),
  device_id TEXT
);

CREATE TABLE IF NOT EXISTS rooms (
  room_id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  secret_hex TEXT NOT NULL,
  lat REAL,
  lng REAL,
  radius_m REAL
);

CREATE TABLE IF NOT EXISTS classes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  teacher_id INTEGER NOT NULL REFERENCES users(id),
  room_id TEXT NOT NULL REFERENCES rooms(room_id)
);

CREATE TABLE IF NOT EXISTS enrollments (
  class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (class_id, user_id)
);

CREATE TABLE IF NOT EXISTS groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (owner_id, name)
);

CREATE TABLE IF NOT EXISTS group_members (
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS class_groups (
  class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  linked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (class_id, group_id)
);

CREATE TABLE IF NOT EXISTS class_schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  weekday INTEGER NOT NULL CHECK (weekday >= 0 AND weekday <= 6),
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  room_id TEXT NOT NULL REFERENCES rooms(room_id),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('scheduled', 'open', 'closed', 'cancelled')),
  opened_by INTEGER REFERENCES users(id),
  opened_at TEXT,
  closed_at TEXT,
  late_after_min INTEGER NOT NULL DEFAULT 10,
  source TEXT NOT NULL CHECK (source IN ('schedule', 'manual'))
);

CREATE INDEX IF NOT EXISTS idx_sessions_class_status ON sessions(class_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_schedule_unique
  ON sessions(class_id, starts_at, source) WHERE source = 'schedule';

CREATE TABLE IF NOT EXISTS audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  event_type TEXT NOT NULL,
  room_id TEXT,
  details TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

const NEW_ATTENDANCE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS attendance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  class_id INTEGER NOT NULL REFERENCES classes(id),
  room_id TEXT NOT NULL REFERENCES rooms(room_id),
  session_id INTEGER REFERENCES sessions(id),
  session TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('verified', 'late', 'excused', 'unverified', 'rejected')),
  qr_step INTEGER NOT NULL,
  lat REAL,
  lng REAL,
  accuracy REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, session_id)
);
`;

function migrateAttendanceTable(db) {
  const cols = db.prepare('PRAGMA table_info(attendance)').all();
  if (cols.length === 0) {
    db.exec(NEW_ATTENDANCE_TABLE_SQL);
    return;
  }

  const hasSessionId = cols.some((c) => c.name === 'session_id');
  if (hasSessionId) {
    return;
  }

  db.pragma('foreign_keys = OFF');
  try {
    const tx = db.transaction(() => {
      db.exec(`
        CREATE TABLE attendance_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id),
          class_id INTEGER NOT NULL REFERENCES classes(id),
          room_id TEXT NOT NULL REFERENCES rooms(room_id),
          session_id INTEGER REFERENCES sessions(id),
          session TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('verified', 'late', 'excused', 'unverified', 'rejected')),
          qr_step INTEGER NOT NULL,
          lat REAL,
          lng REAL,
          accuracy REAL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE (user_id, session_id)
        );
      `);

      // Backfill: create one closed session per existing (class_id, session date)
      const groups = db
        .prepare('SELECT DISTINCT class_id, room_id, session FROM attendance ORDER BY session ASC, class_id ASC')
        .all();

      const insertSession = db.prepare(`
        INSERT INTO sessions (class_id, room_id, starts_at, ends_at, status, opened_by, opened_at, closed_at, late_after_min, source)
        VALUES (?, ?, ?, ?, 'closed', NULL, ?, ?, 10, 'manual')
      `);

      const sessionMap = new Map();
      for (const g of groups) {
        const startsAt = `${g.session}T00:00:00.000Z`;
        const endsAt = `${g.session}T23:59:59.000Z`;
        const info = insertSession.run(g.class_id, g.room_id, startsAt, endsAt, startsAt, endsAt);
        sessionMap.set(`${g.class_id}:${g.session}`, Number(info.lastInsertRowid));
      }

      const oldRows = db.prepare('SELECT * FROM attendance ORDER BY id ASC').all();
      const insertRow = db.prepare(`
        INSERT INTO attendance_new (id, user_id, class_id, room_id, session_id, session, status, qr_step, lat, lng, accuracy, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const r of oldRows) {
        const sessionId = sessionMap.get(`${r.class_id}:${r.session}`) ?? null;
        insertRow.run(
          r.id,
          r.user_id,
          r.class_id,
          r.room_id,
          sessionId,
          r.session,
          r.status,
          r.qr_step,
          r.lat,
          r.lng,
          r.accuracy,
          r.created_at
        );
      }

      db.exec('DROP TABLE attendance;');
      db.exec('ALTER TABLE attendance_new RENAME TO attendance;');
    });

    tx();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

function migrateEnrollmentsTable(db) {
  const cols = db.prepare('PRAGMA table_info(enrollments)').all();
  if (cols.length === 0) return;
  const hasCreatedAt = cols.some((c) => c.name === 'created_at');
  if (!hasCreatedAt) {
    db.exec('ALTER TABLE enrollments ADD COLUMN created_at TEXT;');
    const nowIso = new Date().toISOString();
    db.prepare('UPDATE enrollments SET created_at = ? WHERE created_at IS NULL').run(nowIso);
  }
}

export function openDb(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(BASE_SCHEMA_SQL);
  migrateAttendanceTable(db);
  migrateEnrollmentsTable(db);
  return db;
}
