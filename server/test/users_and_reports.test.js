import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';

function startTestServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

async function loginAs(baseUrl, email, password, extraHeaders = {}) {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200);
  return res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
}

describe('Admin Users, Change Password, and Teacher Reports', () => {
  let tmpDir;
  let db;
  let server;
  let baseUrl;
  let adminCred;
  let teacherCred;
  let adminCookie;
  let teacherCookie;
  let student1Cookie;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanex-users-test-'));
    const dbPath = path.join(tmpDir, 'test.db');
    db = openDb(dbPath);
    const creds = seedDatabase(db, { logger: null });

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
      rateLimitOptions: { windowMs: 60_000, max: 5 },
    });

    ({ server, baseUrl } = await startTestServer(app));

    adminCred = creds.find((c) => c.role === 'admin');
    teacherCred = creds.find((c) => c.role === 'teacher');
    const s1Cred = creds.find((c) => c.email === 'student1@sanex.local');

    adminCookie = await loginAs(baseUrl, adminCred.email, adminCred.password, {
      'X-Forwarded-For': '10.0.0.1',
    });
    teacherCookie = await loginAs(baseUrl, teacherCred.email, teacherCred.password, {
      'X-Forwarded-For': '10.0.0.2',
    });
    student1Cookie = await loginAs(baseUrl, s1Cred.email, s1Cred.password, {
      'X-Forwarded-For': '10.0.0.3',
      'X-Device-Id': '11112222333344445555666677778888',
    });
  });

  after(() => {
    if (server) server.close();
    if (db) db.close();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('enforces admin-only /api/users CRUD, CSV import, reset-password, and self-delete guard', async () => {
    const nonAdminRes = await fetch(`${baseUrl}/api/users`, {
      headers: { Cookie: teacherCookie },
    });
    assert.equal(nonAdminRes.status, 403);

    const listRes = await fetch(`${baseUrl}/api/users?role=student`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(listRes.status, 200);
    const listText = await listRes.text();
    assert.equal(listText.includes('password_hash'), false);
    const listData = JSON.parse(listText);
    assert.equal(listData.users.length, 2);
    const byEmail = Object.fromEntries(listData.users.map((u) => [u.email, u]));
    assert.equal(byEmail['student1@sanex.local'].device_bound, true);
    assert.equal(byEmail['student2@sanex.local'].device_bound, false);

    // Create user with generated password
    const createRes = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        name: 'New Student',
        email: 'newstudent@sanex.local',
        role: 'student',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.ok(created.generatedPassword);
    assert.equal(created.user.password_hash, undefined);

    // Duplicate email -> 409
    const dupRes = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        name: 'Dup',
        email: 'newstudent@sanex.local',
        role: 'student',
      }),
    });
    assert.equal(dupRes.status, 409);

    // CSV import with header, valid rows, duplicate, and invalid row
    const importRes = await fetch(`${baseUrl}/api/users/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        csv: [
          'name,email',
          'Alice,alice@sanex.local',
          'Dup,newstudent@sanex.local',
          'BadRow,not-an-email',
          '=1+1,formula@sanex.local',
        ].join('\n'),
      }),
    });
    assert.equal(importRes.status, 201);
    const imported = await importRes.json();
    assert.equal(imported.created.length, 2);
    assert.equal(imported.skipped.length, 2);

    // Reset password
    const resetRes = await fetch(`${baseUrl}/api/users/${created.user.id}/reset-password`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    assert.equal(resetRes.status, 200);
    const resetData = await resetRes.json();
    assert.ok(resetData.password);
    assert.notEqual(resetData.password, created.generatedPassword);

    // Login with reset password succeeds
    await loginAs(baseUrl, 'newstudent@sanex.local', resetData.password, {
      'X-Forwarded-For': '10.0.0.4',
      'X-Device-Id': 'aaaabbbbccccddddeeeeffff00001111',
    });

    // Cannot delete self
    const meRes = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: adminCookie } });
    const { user: adminMe } = await meRes.json();
    const selfDel = await fetch(`${baseUrl}/api/users/${adminMe.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    assert.equal(selfDel.status, 400);

    // Delete created user
    const delRes = await fetch(`${baseUrl}/api/users/${created.user.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    assert.equal(delRes.status, 200);
  });

  it('supports change-password with validation and rate limiting', async () => {
    const shortRes = await fetch(`${baseUrl}/api/auth/change-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: student1Cookie,
        'X-Forwarded-For': '10.0.0.50',
      },
      body: JSON.stringify({ current: 'whatever', new: 'short' }),
    });
    assert.equal(shortRes.status, 400);

    const wrongCurr = await fetch(`${baseUrl}/api/auth/change-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: student1Cookie,
        'X-Forwarded-For': '10.0.0.50',
      },
      body: JSON.stringify({ current: 'wrong-pass', new: 'newpassword123' }),
    });
    assert.equal(wrongCurr.status, 401);

    const s1 = db.prepare("SELECT id, email FROM users WHERE email = 'student1@sanex.local'").get();
    assert.ok(s1);

    // Change teacher password
    const okRes = await fetch(`${baseUrl}/api/auth/change-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: teacherCookie,
        'X-Forwarded-For': '10.0.0.51',
      },
      body: JSON.stringify({ current: teacherCred.password, new: 'newTeacherPass99' }),
    });
    assert.equal(okRes.status, 200);

    await loginAs(baseUrl, teacherCred.email, 'newTeacherPass99', {
      'X-Forwarded-For': '10.0.0.52',
    });

    // Rate limit check on change-password
    let got429 = false;
    for (let i = 0; i < 6; i++) {
      const r = await fetch(`${baseUrl}/api/auth/change-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: student1Cookie,
          'X-Forwarded-For': '10.0.0.99',
        },
        body: JSON.stringify({ current: 'wrong', new: 'longenough123' }),
      });
      if (r.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true);
  });

  it('generates teacher present/absent report, percentage summary, and escaped CSV exports', async () => {
    const clsRes = await fetch(`${baseUrl}/api/classes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
      body: JSON.stringify({ name: 'Report Class', roomId: 'R101' }),
    });
    assert.equal(clsRes.status, 201);
    const { class: cls } = await clsRes.json();

    // Enroll student1, student2, and formula-named user
    for (const email of ['student1@sanex.local', 'student2@sanex.local', 'formula@sanex.local']) {
      const r = await fetch(`${baseUrl}/api/classes/${cls.id}/enrollments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
        body: JSON.stringify({ email }),
      });
      assert.equal(r.status, 201);
    }

    const s1 = db.prepare("SELECT id FROM users WHERE email = 'student1@sanex.local'").get();
    const s2 = db.prepare("SELECT id FROM users WHERE email = 'student2@sanex.local'").get();

    // Ensure enrollments predate the sessions being summarized
    db.prepare('UPDATE enrollments SET created_at = ? WHERE class_id = ?').run(
      '2026-12-01T00:00:00.000Z',
      cls.id
    );

    const sess1 = db
      .prepare(
        "INSERT INTO sessions (class_id, room_id, starts_at, ends_at, status, late_after_min, source) VALUES (?, 'R101', '2026-12-10T04:00:00.000Z', '2026-12-10T05:00:00.000Z', 'closed', 10, 'manual')"
      )
      .run(cls.id);
    const sess2 = db
      .prepare(
        "INSERT INTO sessions (class_id, room_id, starts_at, ends_at, status, late_after_min, source) VALUES (?, 'R101', '2026-12-11T04:00:00.000Z', '2026-12-11T05:00:00.000Z', 'closed', 10, 'manual')"
      )
      .run(cls.id);

    // Session 1: student1 present; Session 2: student1 & student2 present
    db.prepare(
      'INSERT INTO attendance (user_id, class_id, room_id, session_id, session, status, qr_step) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(s1.id, cls.id, 'R101', sess1.lastInsertRowid, '2026-12-10', 'verified', 1);
    db.prepare(
      'INSERT INTO attendance (user_id, class_id, room_id, session_id, session, status, qr_step) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(s1.id, cls.id, 'R101', sess2.lastInsertRowid, '2026-12-11', 'verified', 2);
    db.prepare(
      'INSERT INTO attendance (user_id, class_id, room_id, session_id, session, status, qr_step) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(s2.id, cls.id, 'R101', sess2.lastInsertRowid, '2026-12-11', 'verified', 2);

    // Report for 2026-12-10: 1 present, 2 absent
    const repRes = await fetch(`${baseUrl}/api/classes/${cls.id}/report?session=2026-12-10`, {
      headers: { Cookie: teacherCookie },
    });
    assert.equal(repRes.status, 200);
    const rep = await repRes.json();
    assert.equal(rep.present.length, 1);
    assert.equal(rep.present[0].email, 'student1@sanex.local');
    assert.equal(rep.absent.length, 2);

    const repCsvRes = await fetch(
      `${baseUrl}/api/classes/${cls.id}/report/export?session=2026-12-10`,
      { headers: { Cookie: teacherCookie } }
    );
    assert.equal(repCsvRes.status, 200);
    const repCsv = await repCsvRes.text();
    assert.ok(repCsv.includes("'=1+1"));

    // Summary: totalSessions=2; student1=100%, student2=50%, formula=0%
    const sumRes = await fetch(`${baseUrl}/api/classes/${cls.id}/summary`, {
      headers: { Cookie: teacherCookie },
    });
    assert.equal(sumRes.status, 200);
    const sum = await sumRes.json();
    assert.equal(sum.totalSessions, 2);
    const byEmail = Object.fromEntries(sum.students.map((s) => [s.email, s]));
    assert.equal(byEmail['student1@sanex.local'].percentage, 100);
    assert.equal(byEmail['student2@sanex.local'].percentage, 50);
    assert.equal(byEmail['formula@sanex.local'].percentage, 0);

    const sumCsvRes = await fetch(`${baseUrl}/api/classes/${cls.id}/summary/export`, {
      headers: { Cookie: teacherCookie },
    });
    assert.equal(sumCsvRes.status, 200);
    const sumCsv = await sumCsvRes.text();
    assert.ok(sumCsv.includes("'=1+1"));
  });
});
