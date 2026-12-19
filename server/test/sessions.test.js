import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { runSchedulerTick } from '../src/lib/scheduler.js';
import { computeToken } from '../src/lib/token.js';
import { R101_SECRET_HEX, seedDatabase } from '../src/seed.js';
import { getIstParts } from '../src/utils/time.js';

function startTestServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

async function loginAs(baseUrl, email, password, deviceId) {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(deviceId ? { 'X-Device-Id': deviceId } : {}),
    },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200);
  return res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
}

describe('Class Sessions, Scheduler, Late Status, Corrections & Migration', () => {
  let tmpDir;
  let db;
  let server;
  let baseUrl;
  let teacherCookie;
  let student1Cookie;
  let nowMs;

  const STUDENT1_DEVICE = '55555555555555555555555555555555';

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanex-sess-test-'));
    const dbPath = path.join(tmpDir, 'test.db');
    db = openDb(dbPath);
    const creds = seedDatabase(db, { logger: null });

    // 2026-12-19T04:30:00Z -> IST 2026-12-19 10:00:00 (Saturday = 6)
    nowMs = Date.UTC(2026, 11, 19, 4, 30, 0);

    const app = createApp({
      db,
      config: {
        nodeEnv: 'test',
        isDev: true,
        port: 0,
        dbPath,
        sessionSecret: 'test-session-secret',
        flags: { geofence: false, passkeys: false, face: false },
      },
      rateLimitOptions: { windowMs: 60_000, max: 100 },
      nowFn: () => nowMs,
    });

    ({ server, baseUrl } = await startTestServer(app));

    const teacher = creds.find((c) => c.role === 'teacher');
    const s1 = creds.find((c) => c.email === 'student1@sanex.local');
    teacherCookie = await loginAs(baseUrl, teacher.email, teacher.password);
    student1Cookie = await loginAs(baseUrl, s1.email, s1.password, STUDENT1_DEVICE);
  });

  after(() => {
    if (server) server.close();
    if (db) db.close();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects /scan before start and after stop, supports late status, multiple sessions/day, and audited corrections', async () => {
    const clsRes = await fetch(`${baseUrl}/api/classes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
      body: JSON.stringify({ name: 'Math', roomId: 'R101' }),
    });
    const { class: cls } = await clsRes.json();

    await fetch(`${baseUrl}/api/classes/${cls.id}/enrollments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
      body: JSON.stringify({ email: 'student1@sanex.local' }),
    });

    const token = () => computeToken('R101', R101_SECRET_HEX, Math.floor(nowMs / 1000));

    // Before any session started -> 409 no_open_session not_started
    const beforeRes = await fetch(`${baseUrl}/api/attendance/scan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: student1Cookie,
        'X-Device-Id': STUDENT1_DEVICE,
      },
      body: JSON.stringify({ classId: cls.id, payload: token() }),
    });
    assert.equal(beforeRes.status, 409);
    const beforeBody = await beforeRes.json();
    assert.equal(beforeBody.error, 'no_open_session');
    assert.equal(beforeBody.reason, 'not_started');

    // Start session 1 (60 min, late after 10 min)
    const start1 = await fetch(`${baseUrl}/api/classes/${cls.id}/sessions/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
      body: JSON.stringify({ duration: 60, late_after_min: 10 }),
    });
    assert.equal(start1.status, 201);
    const { session: sess1 } = await start1.json();

    // Advance 12 min -> scan should be marked 'late'
    nowMs += 12 * 60_000;
    const scan1 = await fetch(`${baseUrl}/api/attendance/scan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: student1Cookie,
        'X-Device-Id': STUDENT1_DEVICE,
      },
      body: JSON.stringify({ classId: cls.id, payload: token() }),
    });
    assert.equal(scan1.status, 201);
    const { attemptId: att1 } = await scan1.json();

    const loc1 = await fetch(`${baseUrl}/api/attendance/${att1}/location`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: student1Cookie,
        'X-Device-Id': STUDENT1_DEVICE,
      },
      body: JSON.stringify({ lat: 0, lng: 0, accuracy: 10 }),
    });
    assert.equal(loc1.status, 201);
    const rec1 = await loc1.json();
    assert.equal(rec1.status, 'late');
    assert.equal(rec1.sessionId, sess1.id);

    // Duplicate in same session -> 409
    const dup1 = await fetch(`${baseUrl}/api/attendance/scan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: student1Cookie,
        'X-Device-Id': STUDENT1_DEVICE,
      },
      body: JSON.stringify({ classId: cls.id, payload: token() }),
    });
    assert.equal(dup1.status, 409);

    // Teacher corrects status to 'verified' -> audited with previousStatus='late'
    const s1 = db.prepare("SELECT id FROM users WHERE email = 'student1@sanex.local'").get();
    const corrRes = await fetch(`${baseUrl}/api/sessions/${sess1.id}/attendance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
      body: JSON.stringify({ userId: s1.id, status: 'verified', note: 'Was on time' }),
    });
    assert.equal(corrRes.status, 200);
    const corrBody = await corrRes.json();
    assert.equal(corrBody.previousStatus, 'late');
    assert.equal(corrBody.status, 'verified');

    const corrAudit = db
      .prepare("SELECT * FROM audit_events WHERE event_type = 'attendance_correction'")
      .get();
    assert.ok(corrAudit);
    const auditDetails = JSON.parse(corrAudit.details);
    assert.equal(auditDetails.previousStatus, 'late');
    assert.equal(auditDetails.newStatus, 'verified');

    // Stop session 1 -> scan returns 409 closed
    const stop1 = await fetch(`${baseUrl}/api/sessions/${sess1.id}/stop`, {
      method: 'POST',
      headers: { Cookie: teacherCookie },
    });
    assert.equal(stop1.status, 200);

    const afterStop = await fetch(`${baseUrl}/api/attendance/scan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: student1Cookie,
        'X-Device-Id': STUDENT1_DEVICE,
      },
      body: JSON.stringify({ classId: cls.id, payload: token() }),
    });
    assert.equal(afterStop.status, 409);
    assert.equal((await afterStop.json()).error, 'no_open_session');

    // Multiple sessions per day: start session 2 on same IST date -> student1 can mark again!
    const start2 = await fetch(`${baseUrl}/api/classes/${cls.id}/sessions/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
      body: JSON.stringify({ duration: 30, late_after_min: 10 }),
    });
    assert.equal(start2.status, 201);
    const { session: sess2 } = await start2.json();
    assert.notEqual(sess2.id, sess1.id);

    const scan2 = await fetch(`${baseUrl}/api/attendance/scan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: student1Cookie,
        'X-Device-Id': STUDENT1_DEVICE,
      },
      body: JSON.stringify({ classId: cls.id, payload: token() }),
    });
    assert.equal(scan2.status, 201);
    const { attemptId: att2 } = await scan2.json();

    const loc2 = await fetch(`${baseUrl}/api/attendance/${att2}/location`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: student1Cookie,
        'X-Device-Id': STUDENT1_DEVICE,
      },
      body: JSON.stringify({ lat: 0, lng: 0, accuracy: 10 }),
    });
    assert.equal(loc2.status, 201);
    assert.equal((await loc2.json()).status, 'verified');

    // Session 1 report has 1 present, 1 absent (student2 not enrolled -> 0 absent)
    const repRes = await fetch(`${baseUrl}/api/sessions/${sess1.id}/report`, {
      headers: { Cookie: teacherCookie },
    });
    assert.equal(repRes.status, 200);
    const rep = await repRes.json();
    assert.equal(rep.present.length, 1);
    assert.equal(rep.late.length, 0);
    assert.equal(rep.absent.length, 0);
  });

  it('auto-opens and auto-closes scheduled sessions idempotently', () => {
    const cls = db.prepare("SELECT id FROM classes WHERE name = 'Math'").get();
    const t0 = Date.UTC(2026, 11, 21, 3, 30, 0); // Monday IST 09:00
    const { weekday } = getIstParts(t0);

    db.prepare(
      'INSERT INTO class_schedules (class_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)'
    ).run(cls.id, weekday, '09:00', '10:00');

    // Tick at 09:00 IST -> opens 1 session
    const r1 = runSchedulerTick(db, t0);
    assert.equal(r1.opened, 1);

    // Tick again at 09:01 IST -> idempotent (0 new sessions)
    const r2 = runSchedulerTick(db, t0 + 60_000);
    assert.equal(r2.opened, 0);

    // Tick at 10:00 IST -> closes the session
    const r3 = runSchedulerTick(db, t0 + 60 * 60_000);
    assert.equal(r3.closed, 1);
  });

  it('migrates legacy attendance rows without session_id and backfills closed sessions', () => {
    const legPath = path.join(tmpDir, 'legacy.db');
    const raw = new Database(legPath);
    raw.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL, device_id TEXT);
      CREATE TABLE rooms (room_id TEXT PRIMARY KEY, label TEXT NOT NULL, secret_hex TEXT NOT NULL, lat REAL, lng REAL, radius_m REAL);
      CREATE TABLE classes (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, teacher_id INTEGER NOT NULL, room_id TEXT NOT NULL);
      CREATE TABLE attendance (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, class_id INTEGER NOT NULL, room_id TEXT NOT NULL, session TEXT NOT NULL, status TEXT NOT NULL, qr_step INTEGER NOT NULL, lat REAL, lng REAL, accuracy REAL, created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(user_id, class_id, session));
      INSERT INTO users (email, name, password_hash, role) VALUES ('t@x.com', 'T', 'h', 'teacher'), ('s@x.com', 'S', 'h', 'student');
      INSERT INTO rooms (room_id, label, secret_hex) VALUES ('R101', 'ROOM 101', '${R101_SECRET_HEX}');
      INSERT INTO classes (name, teacher_id, room_id) VALUES ('Legacy', 1, 'R101');
      INSERT INTO attendance (user_id, class_id, room_id, session, status, qr_step) VALUES (2, 1, 'R101', '2026-11-01', 'verified', 10);
    `);
    raw.close();

    const migrated = openDb(legPath);
    try {
      const sessions = migrated.prepare('SELECT * FROM sessions').all();
      assert.equal(sessions.length, 1);
      assert.equal(sessions[0].status, 'closed');

      const att = migrated.prepare('SELECT * FROM attendance').all();
      assert.equal(att.length, 1);
      assert.equal(att[0].session_id, sessions[0].id);
    } finally {
      migrated.close();
    }
  });
});
