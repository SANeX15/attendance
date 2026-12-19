import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { R101_SECRET_HEX, seedDatabase } from '../src/seed.js';
import { checkGeofence } from '../src/utils/geofence.js';

function startTestServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

describe('SANeX server scaffold & auth', () => {
  let tmpDir;
  let dbPath;
  let db;
  let server;
  let baseUrl;
  let seededCreds;
  let webDistDir;
  let prevWebDist;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanex-test-'));
    dbPath = path.join(tmpDir, 'test.db');
    webDistDir = path.join(tmpDir, 'web-dist');
    fs.mkdirSync(webDistDir, { recursive: true });
    fs.writeFileSync(path.join(webDistDir, 'index.html'), '<html><body>SPA</body></html>');
    prevWebDist = process.env.WEB_DIST;
    process.env.WEB_DIST = webDistDir;

    db = openDb(dbPath);
    seededCreds = seedDatabase(db, { logger: null });

    const app = createApp({
      db,
      config: {
        nodeEnv: 'test',
        isDev: true,
        port: 0,
        dbPath,
        sessionSecret: 'test-session-secret',
        webDistDir,
        flags: { geofence: false, passkeys: false, face: false },
      },
      rateLimitOptions: { windowMs: 60_000, max: 5 },
    });

    ({ server, baseUrl } = await startTestServer(app));
  });

  after(() => {
    if (prevWebDist === undefined) delete process.env.WEB_DIST;
    else process.env.WEB_DIST = prevWebDist;
    if (server) server.close();
    if (db) db.close();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('creates all required SQLite tables and enforces attendance uniqueness', () => {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((r) => r.name);

    for (const expected of ['users', 'rooms', 'classes', 'enrollments', 'class_schedules', 'sessions', 'attendance', 'audit_events']) {
      assert.ok(tables.includes(expected), `Missing table ${expected}`);
    }

    const teacher = db.prepare("SELECT id FROM users WHERE role = 'teacher'").get();
    const student = db.prepare("SELECT id FROM users WHERE role = 'student'").get();
    const cls = db
      .prepare('INSERT INTO classes (name, teacher_id, room_id) VALUES (?, ?, ?)')
      .run('Test Class', teacher.id, 'R101');

    db.prepare('INSERT INTO enrollments (class_id, user_id) VALUES (?, ?)').run(
      cls.lastInsertRowid,
      student.id
    );

    const sess = db
      .prepare(
        "INSERT INTO sessions (class_id, room_id, starts_at, ends_at, status, opened_by, opened_at, late_after_min, source) VALUES (?, ?, ?, ?, 'open', ?, ?, 10, 'manual')"
      )
      .run(
        cls.lastInsertRowid,
        'R101',
        '2026-12-12T00:00:00.000Z',
        '2026-12-12T01:00:00.000Z',
        teacher.id,
        '2026-12-12T00:00:00.000Z'
      );

    db.prepare(
      'INSERT INTO attendance (user_id, class_id, room_id, session_id, session, status, qr_step) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(student.id, cls.lastInsertRowid, 'R101', sess.lastInsertRowid, '2026-12-12', 'verified', 100);

    assert.throws(() => {
      db.prepare(
        'INSERT INTO attendance (user_id, class_id, room_id, session_id, session, status, qr_step) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(student.id, cls.lastInsertRowid, 'R101', sess.lastInsertRowid, '2026-12-12', 'verified', 101);
    }, /UNIQUE constraint failed/);
  });

  it('seeds 1 admin, 1 teacher, 2 students with random passwords and room R101 with NULL geofence', () => {
    assert.equal(seededCreds.length, 4);
    const passwords = new Set(seededCreds.map((c) => c.password));
    assert.equal(passwords.size, 4);

    const counts = db.prepare('SELECT role, COUNT(*) AS cnt FROM users GROUP BY role').all();
    const byRole = Object.fromEntries(counts.map((r) => [r.role, r.cnt]));
    assert.equal(byRole.admin, 1);
    assert.equal(byRole.teacher, 1);
    assert.equal(byRole.student, 2);

    const room = db.prepare('SELECT * FROM rooms WHERE room_id = ?').get('R101');
    assert.equal(room.label, 'ROOM 101');
    assert.equal(room.secret_hex, R101_SECRET_HEX);
    assert.equal(room.lat, null);
    assert.equal(room.lng, null);
    assert.equal(room.radius_m, null);
  });

  it('fails closed on NULL geofence coordinates', () => {
    const room = db.prepare('SELECT * FROM rooms WHERE room_id = ?').get('R101');
    const res = checkGeofence(room, { lat: 12.9716, lng: 77.5946, accuracy: 10 });
    assert.equal(res.allowed, false);
    assert.equal(res.reason, 'room_geofence_unconfigured');
  });

  it('refuses default SESSION_SECRET outside dev/test', () => {
    const prevEnv = process.env.NODE_ENV;
    const prevSecret = process.env.SESSION_SECRET;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.SESSION_SECRET;
      assert.throws(() => loadConfig([]), /SESSION_SECRET/);
    } finally {
      if (prevEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevEnv;
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
    }
  });

  it('responds to /api/health and serves SPA fallback for non-/api routes', async () => {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.deepEqual(healthJson, {
      ok: true,
      flags: { geofence: false, passkeys: false, face: false },
    });

    const spaRes = await fetch(`${baseUrl}/student/scan`);
    assert.equal(spaRes.status, 200);
    const spaHtml = await spaRes.text();
    assert.match(spaHtml, /SPA/);

    const api404 = await fetch(`${baseUrl}/api/nonexistent`);
    assert.equal(api404.status, 404);
  });

  it('serves SPA fallback when WEB_DIST is populated after startup', async () => {
    const lateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanex-late-dist-'));
    const prev = process.env.WEB_DIST;
    process.env.WEB_DIST = lateDir;
    const lateApp = createApp({
      db,
      config: {
        nodeEnv: 'test',
        isDev: true,
        port: 0,
        dbPath,
        sessionSecret: 'test-session-secret',
        flags: { geofence: false, passkeys: false, face: false },
      },
    });
    const { server: lateServer, baseUrl: lateUrl } = await startTestServer(lateApp);
    try {
      const missingRes = await fetch(`${lateUrl}/any/route`);
      assert.equal(missingRes.status, 404);

      fs.writeFileSync(path.join(lateDir, 'index.html'), '<html><body>LATE_SPA</body></html>');
      const readyRes = await fetch(`${lateUrl}/any/route`);
      assert.equal(readyRes.status, 200);
      assert.match(await readyRes.text(), /LATE_SPA/);
    } finally {
      lateServer.close();
      if (prev === undefined) delete process.env.WEB_DIST;
      else process.env.WEB_DIST = prev;
      fs.rmSync(lateDir, { recursive: true, force: true });
    }
  });

  it('handles login, session persistence, proxy HTTPS cookies, and logout', async () => {
    const unauthMe = await fetch(`${baseUrl}/api/auth/me`);
    assert.equal(unauthMe.status, 401);

    const student = seededCreds.find((c) => c.role === 'student');
    const studentDeviceId = '0123456789abcdef0123456789abcdef';

    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Device-Id': studentDeviceId },
      body: JSON.stringify({ email: student.email, password: 'wrong-password' }),
    });
    assert.equal(badLogin.status, 401);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-Proto': 'https',
        'X-Device-Id': studentDeviceId,
      },
      body: JSON.stringify({ email: student.email, password: student.password }),
    });
    assert.equal(loginRes.status, 200);

    const setCookies = loginRes.headers.getSetCookie();
    assert.ok(setCookies.length > 0, 'Expected Set-Cookie header');
    const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');
    assert.ok(
      setCookies.some((c) => /httponly/i.test(c) && /secure/i.test(c)),
      'Expected HttpOnly and Secure flags behind HTTPS proxy'
    );

    const loginData = await loginRes.json();
    assert.equal(loginData.user.email, student.email);
    assert.equal(loginData.user.password_hash, undefined);
    assert.equal(JSON.stringify(loginData).includes(R101_SECRET_HEX), false);

    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: cookieHeader, 'X-Device-Id': studentDeviceId },
    });
    assert.equal(meRes.status, 200);
    const meData = await meRes.json();
    assert.equal(meData.user.email, student.email);
    assert.equal(meData.user.password_hash, undefined);

    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookieHeader },
    });
    assert.equal(logoutRes.status, 200);
    const clearedCookies = logoutRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    const afterLogoutMe = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: clearedCookies },
    });
    assert.equal(afterLogoutMe.status, 401);
  });

  it('rate-limits POST /api/auth/login', async () => {
    const student = seededCreds.find((c) => c.role === 'admin');
    let got429 = false;
    for (let i = 0; i < 6; i++) {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '203.0.113.99',
        },
        body: JSON.stringify({ email: student.email, password: 'bad' }),
      });
      if (res.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true, 'Expected 429 Too Many Requests');
  });
});
