import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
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

describe('Student Groups & Enrollment Single Source of Truth', () => {
  let tmpDir;
  let db;
  let server;
  let baseUrl;
  let adminCookie;
  let teacher1Cookie;
  let teacher2Cookie;
  let student1Cookie;
  let student2Cookie;
  let nowMs;

  const S1_DEVICE = '61616161616161616161616161616161';
  const S2_DEVICE = '62626262626262626262626262626262';

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanex-groups-test-'));
    const dbPath = path.join(tmpDir, 'test.db');
    db = openDb(dbPath);
    const creds = seedDatabase(db, { logger: null });

    nowMs = Date.UTC(2026, 11, 19, 10, 0, 0);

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
      rateLimitOptions: { windowMs: 60_000, max: 200 },
      nowFn: () => nowMs,
    });

    ({ server, baseUrl } = await startTestServer(app));

    const admin = creds.find((c) => c.role === 'admin');
    const teacher1 = creds.find((c) => c.role === 'teacher');
    const s1 = creds.find((c) => c.email === 'student1@sanex.local');
    const s2 = creds.find((c) => c.email === 'student2@sanex.local');

    adminCookie = await loginAs(baseUrl, admin.email, admin.password);
    teacher1Cookie = await loginAs(baseUrl, teacher1.email, teacher1.password);
    student1Cookie = await loginAs(baseUrl, s1.email, s1.password, S1_DEVICE);
    student2Cookie = await loginAs(baseUrl, s2.email, s2.password, S2_DEVICE);

    // Create a second teacher via admin
    const t2Res = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        name: 'Teacher Two',
        email: 'teacher2@sanex.local',
        role: 'teacher',
        password: 'teacher2password',
      }),
    });
    assert.equal(t2Res.status, 201);
    teacher2Cookie = await loginAs(baseUrl, 'teacher2@sanex.local', 'teacher2password');
  });

  after(() => {
    if (server) server.close();
    if (db) db.close();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('supports group CRUD, linking, deduping, scan/report/summary, import, delete-preview, and permissions', async () => {
    // Teacher 1 creates a class
    const clsRes = await fetch(`${baseUrl}/api/classes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacher1Cookie },
      body: JSON.stringify({ name: 'Physics', roomId: 'R101' }),
    });
    assert.equal(clsRes.status, 201);
    const { class: cls } = await clsRes.json();

    // Create session 1 BEFORE linking group (for effective_joined_at summary test)
    const s1Start = await fetch(`${baseUrl}/api/classes/${cls.id}/sessions/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacher1Cookie },
      body: JSON.stringify({ duration: 30, late_after_min: 10 }),
    });
    const { session: sessBefore } = await s1Start.json();
    await fetch(`${baseUrl}/api/sessions/${sessBefore.id}/stop`, {
      method: 'POST',
      headers: { Cookie: teacher1Cookie },
    });

    // Advance time 1 hour
    nowMs += 60 * 60_000;

    // Teacher 1 creates Group A and Group B
    const gARes = await fetch(`${baseUrl}/api/groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacher1Cookie },
      body: JSON.stringify({ name: 'Batch A' }),
    });
    assert.equal(gARes.status, 201);
    const { group: groupA } = await gARes.json();

    const gBRes = await fetch(`${baseUrl}/api/groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacher1Cookie },
      body: JSON.stringify({ name: 'Batch B' }),
    });
    assert.equal(gBRes.status, 201);
    const { group: groupB } = await gBRes.json();

    // Teacher 2 cannot modify or link Teacher 1's group -> 403
    const t2Patch = await fetch(`${baseUrl}/api/groups/${groupA.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: teacher2Cookie },
      body: JSON.stringify({ name: 'Hijacked' }),
    });
    assert.equal(t2Patch.status, 403);

    const t2ClsRes = await fetch(`${baseUrl}/api/classes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacher2Cookie },
      body: JSON.stringify({ name: 'T2 Class', roomId: 'R101' }),
    });
    const { class: t2Cls } = await t2ClsRes.json();
    const t2Link = await fetch(`${baseUrl}/api/classes/${t2Cls.id}/groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacher2Cookie },
      body: JSON.stringify({ groupId: groupA.id }),
    });
    assert.equal(t2Link.status, 403);

    // Add student1 to BOTH Group A and Group B, and student2 to Group A
    await fetch(`${baseUrl}/api/groups/${groupA.id}/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacher1Cookie },
      body: JSON.stringify({ email: 'student1@sanex.local' }),
    });
    await fetch(`${baseUrl}/api/groups/${groupA.id}/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacher1Cookie },
      body: JSON.stringify({ email: 'student2@sanex.local' }),
    });
    await fetch(`${baseUrl}/api/groups/${groupB.id}/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacher1Cookie },
      body: JSON.stringify({ email: 'student1@sanex.local' }),
    });

    // Also directly enroll student1 -> student1 is in direct + Group A + Group B, must count ONCE
    await fetch(`${baseUrl}/api/classes/${cls.id}/enrollments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacher1Cookie },
      body: JSON.stringify({ email: 'student1@sanex.local' }),
    });

    // Link both groups to Physics
    const linkA = await fetch(`${baseUrl}/api/classes/${cls.id}/groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacher1Cookie },
      body: JSON.stringify({ groupId: groupA.id }),
    });
    assert.equal(linkA.status, 201);
    const linkB = await fetch(`${baseUrl}/api/classes/${cls.id}/groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacher1Cookie },
      body: JSON.stringify({ groupId: groupB.id }),
    });
    assert.equal(linkB.status, 201);

    // Verify enrollments endpoint deduplicates (2 students total) and includes sources
    const enrRes = await fetch(`${baseUrl}/api/classes/${cls.id}/enrollments`, {
      headers: { Cookie: teacher1Cookie },
    });
    const enrData = await enrRes.json();
    assert.equal(enrData.students.length, 2);
    const s1Row = enrData.students.find((s) => s.email === 'student1@sanex.local');
    const s2Row = enrData.students.find((s) => s.email === 'student2@sanex.local');
    assert.ok(s1Row.sources.includes('direct'));
    assert.ok(s1Row.sources.includes('Batch A'));
    assert.ok(s1Row.sources.includes('Batch B'));
    assert.deepEqual(s2Row.sources, ['Batch A']);

    // Delete-preview counts deduplicated students (2)
    const dpRes = await fetch(`${baseUrl}/api/classes/${cls.id}/delete-preview`, {
      headers: { Cookie: teacher1Cookie },
    });
    assert.equal((await dpRes.json()).enrollments, 2);

    // Group A linked classes preview
    const gdpRes = await fetch(`${baseUrl}/api/groups/${groupA.id}/delete-preview`, {
      headers: { Cookie: teacher1Cookie },
    });
    assert.equal((await gdpRes.json()).affectedClasses, 1);

    // Class groups endpoint reports exclusive_count=1 for Batch A (only student2 is exclusive to A)
    const cgRes = await fetch(`${baseUrl}/api/classes/${cls.id}/groups`, {
      headers: { Cookie: teacher1Cookie },
    });
    const cgData = await cgRes.json();
    const batchAInfo = cgData.groups.find((g) => g.id === groupA.id);
    assert.equal(batchAInfo.exclusive_count, 1);

    // Start session 2 -> student2 (group-only member) can see the class and scan!
    const s2Classes = await (
      await fetch(`${baseUrl}/api/classes`, {
        headers: { Cookie: student2Cookie, 'X-Device-Id': S2_DEVICE },
      })
    ).json();
    assert.ok(s2Classes.classes.some((c) => c.id === cls.id));

    const start2 = await fetch(`${baseUrl}/api/classes/${cls.id}/sessions/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacher1Cookie },
      body: JSON.stringify({ duration: 60, late_after_min: 10 }),
    });
    const { session: sess2 } = await start2.json();

    const payload = computeToken('R101', R101_SECRET_HEX, Math.floor(nowMs / 1000));
    const scanRes = await fetch(`${baseUrl}/api/attendance/scan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: student2Cookie,
        'X-Device-Id': S2_DEVICE,
      },
      body: JSON.stringify({ classId: cls.id, payload }),
    });
    assert.equal(scanRes.status, 201);
    const { attemptId } = await scanRes.json();

    const locRes = await fetch(`${baseUrl}/api/attendance/${attemptId}/location`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: student2Cookie,
        'X-Device-Id': S2_DEVICE,
      },
      body: JSON.stringify({ lat: 0, lng: 0, accuracy: 10 }),
    });
    assert.equal(locRes.status, 201);

    // Session 2 report: student2 present, student1 absent
    const rep2 = await (
      await fetch(`${baseUrl}/api/sessions/${sess2.id}/report`, {
        headers: { Cookie: teacher1Cookie },
      })
    ).json();
    assert.equal(rep2.present.length, 1);
    assert.equal(rep2.present[0].email, 'student2@sanex.local');
    assert.equal(rep2.absent.length, 1);
    assert.equal(rep2.absent[0].email, 'student1@sanex.local');

    // Summary excludes sessBefore (started BEFORE students joined/linked)
    const sum = await (
      await fetch(`${baseUrl}/api/classes/${cls.id}/summary`, {
        headers: { Cookie: teacher1Cookie },
      })
    ).json();
    const sumS2 = sum.students.find((s) => s.email === 'student2@sanex.local');
    assert.equal(sumS2.totalSessions, 1);
    assert.equal(sumS2.attended, 1);
    assert.equal(sumS2.percentage, 100);

    // Unlink Group A -> student2 can no longer scan, but STILL appears as present in sess2 report!
    const unlinkA = await fetch(`${baseUrl}/api/classes/${cls.id}/groups/${groupA.id}`, {
      method: 'DELETE',
      headers: { Cookie: teacher1Cookie },
    });
    assert.equal(unlinkA.status, 200);

    const scanBlocked = await fetch(`${baseUrl}/api/attendance/scan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: student2Cookie,
        'X-Device-Id': S2_DEVICE,
      },
      body: JSON.stringify({ classId: cls.id, payload }),
    });
    assert.equal(scanBlocked.status, 403);

    const rep2After = await (
      await fetch(`${baseUrl}/api/sessions/${sess2.id}/report`, {
        headers: { Cookie: teacher1Cookie },
      })
    ).json();
    assert.ok(rep2After.present.some((p) => p.email === 'student2@sanex.local'));

    // CSV import into Group B: creates unknown user, skips staff email, reports duplicate/invalid
    const impRes = await fetch(`${baseUrl}/api/groups/${groupB.id}/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacher1Cookie },
      body: JSON.stringify({
        csv: [
          'name,email',
          'Fresh Student,fresh@sanex.local',
          'Staff Person,teacher@sanex.local',
          'Student One,student1@sanex.local',
          'Bad Row,not-an-email',
        ].join('\n'),
      }),
    });
    assert.equal(impRes.status, 201);
    const impData = await impRes.json();
    assert.equal(impData.created.length, 1);
    assert.equal(impData.created[0].email, 'fresh@sanex.local');
    assert.ok(impData.created[0].password);
    assert.equal(impData.skipped.length, 3);
    assert.equal(JSON.stringify(impData).includes('password_hash'), false);

    // Audit events recorded
    const auditTypes = new Set(
      db
        .prepare('SELECT event_type FROM audit_events')
        .all()
        .map((r) => r.event_type)
    );
    for (const expected of ['group_created', 'member_added', 'group_linked', 'group_unlinked']) {
      assert.ok(auditTypes.has(expected), `Missing audit event ${expected}`);
    }
  });

  it('migrates legacy enrollments table without created_at and keeps existing enrollments working', () => {
    const legPath = path.join(tmpDir, 'legacy-enr.db');
    const raw = new Database(legPath);
    raw.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL, device_id TEXT);
      CREATE TABLE rooms (room_id TEXT PRIMARY KEY, label TEXT NOT NULL, secret_hex TEXT NOT NULL, lat REAL, lng REAL, radius_m REAL);
      CREATE TABLE classes (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, teacher_id INTEGER NOT NULL, room_id TEXT NOT NULL);
      CREATE TABLE enrollments (class_id INTEGER NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY (class_id, user_id));
      INSERT INTO users (email, name, password_hash, role) VALUES ('t@x.com', 'T', 'h', 'teacher'), ('s@x.com', 'S', 'h', 'student');
      INSERT INTO rooms (room_id, label, secret_hex) VALUES ('R101', 'ROOM 101', '${R101_SECRET_HEX}');
      INSERT INTO classes (name, teacher_id, room_id) VALUES ('Legacy', 1, 'R101');
      INSERT INTO enrollments (class_id, user_id) VALUES (1, 2);
    `);
    raw.close();

    const migrated = openDb(legPath);
    try {
      const enr = migrated.prepare('SELECT * FROM enrollments').get();
      assert.equal(enr.class_id, 1);
      assert.equal(enr.user_id, 2);
      assert.ok(enr.created_at);
    } finally {
      migrated.close();
    }
  });
});
