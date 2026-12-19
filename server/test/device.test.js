import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { computeToken } from '../src/lib/token.js';
import { R101_SECRET_HEX, seedDatabase } from '../src/seed.js';

function startTestServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

describe('Student Device Binding', () => {
  let tmpDir;
  let db;
  let server;
  let baseUrl;
  let creds;

  const DEVICE_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const DEVICE_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanex-device-test-'));
    const dbPath = path.join(tmpDir, 'test.db');
    db = openDb(dbPath);
    creds = seedDatabase(db, { logger: null });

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
    });

    ({ server, baseUrl } = await startTestServer(app));
  });

  after(() => {
    if (server) server.close();
    if (db) db.close();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('binds on first student login, hashes deviceId, rejects second device, and resets via admin', async () => {
    const admin = creds.find((c) => c.role === 'admin');
    const teacher = creds.find((c) => c.role === 'teacher');
    const student = creds.find((c) => c.email === 'student1@sanex.local');

    // 1. Teachers and admins are exempt from X-Device-Id
    const tLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: teacher.email, password: teacher.password }),
    });
    assert.equal(tLogin.status, 200);
    const teacherCookie = tLogin.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');

    const tMe = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: teacherCookie },
    });
    assert.equal(tMe.status, 200);

    // Create a class & enroll student1 for attendance route tests
    const clsRes = await fetch(`${baseUrl}/api/classes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
      body: JSON.stringify({ name: 'Device Class', roomId: 'R101' }),
    });
    const { class: cls } = await clsRes.json();
    await fetch(`${baseUrl}/api/classes/${cls.id}/enrollments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
      body: JSON.stringify({ email: student.email }),
    });

    // 2. Student login without X-Device-Id -> 400
    const missingHdr = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: student.email, password: student.password }),
    });
    assert.equal(missingHdr.status, 400);

    // 3. First student login binds DEVICE_A (stored as SHA-256, never raw)
    const sLoginA = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Device-Id': DEVICE_A },
      body: JSON.stringify({ email: student.email, password: student.password }),
    });
    assert.equal(sLoginA.status, 200);
    const sDataA = await sLoginA.json();
    const studentCookie = sLoginA.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');

    const dbUser = db.prepare('SELECT device_id FROM users WHERE id = ?').get(sDataA.user.id);
    assert.ok(dbUser.device_id);
    assert.notEqual(dbUser.device_id, DEVICE_A);
    assert.equal(dbUser.device_id.length, 64);

    // 4. Same device works on /me and /attendance/*
    const meA = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: studentCookie, 'X-Device-Id': DEVICE_A },
    });
    assert.equal(meA.status, 200);

    const histA = await fetch(`${baseUrl}/api/attendance/history`, {
      headers: { Cookie: studentCookie, 'X-Device-Id': DEVICE_A },
    });
    assert.equal(histA.status, 200);

    // 5. Second device login -> 403 device_mismatch + audit_events
    const sLoginB = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Device-Id': DEVICE_B },
      body: JSON.stringify({ email: student.email, password: student.password }),
    });
    assert.equal(sLoginB.status, 403);
    const bodyB = await sLoginB.json();
    assert.equal(bodyB.error, 'device_mismatch');

    const mismatchAudits = db
      .prepare("SELECT * FROM audit_events WHERE event_type = 'device_mismatch'")
      .all();
    assert.equal(mismatchAudits.length, 1);
    assert.equal(mismatchAudits[0].user_id, sDataA.user.id);
    assert.equal(JSON.stringify(mismatchAudits).includes(DEVICE_A), false);
    assert.equal(JSON.stringify(mismatchAudits).includes(DEVICE_B), false);

    // 6. Attendance route with valid cookie but wrong device -> 403 device_mismatch & destroys session
    const payload = computeToken('R101', R101_SECRET_HEX, Math.floor(Date.now() / 1000));
    const scanWrongDev = await fetch(`${baseUrl}/api/attendance/scan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: studentCookie,
        'X-Device-Id': DEVICE_B,
      },
      body: JSON.stringify({ classId: cls.id, payload }),
    });
    assert.equal(scanWrongDev.status, 403);
    assert.equal((await scanWrongDev.json()).error, 'device_mismatch');

    const clearedCookie = scanWrongDev.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');

    // Session was destroyed
    const afterMismatchMe = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: clearedCookie, 'X-Device-Id': DEVICE_A },
    });
    assert.equal(afterMismatchMe.status, 401);

    // 7. Admin resets device -> audit event written, DEVICE_B can now bind
    const aLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: admin.email, password: admin.password }),
    });
    assert.equal(aLogin.status, 200);
    const adminCookie = aLogin.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');

    const resetRes = await fetch(`${baseUrl}/api/users/${sDataA.user.id}/reset-device`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    assert.equal(resetRes.status, 200);

    const resetAudit = db
      .prepare("SELECT * FROM audit_events WHERE event_type = 'device_reset'")
      .get();
    assert.ok(resetAudit);

    // Now DEVICE_B binds cleanly
    const sLoginB2 = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Device-Id': DEVICE_B },
      body: JSON.stringify({ email: student.email, password: student.password }),
    });
    assert.equal(sLoginB2.status, 200);
  });
});
