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

const STUDENT1_DEVICE = '11111111111111111111111111111111';
const STUDENT2_DEVICE = '22222222222222222222222222222222';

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

describe('Attendance & Classes API', () => {
  let tmpDir;
  let db;
  let server;
  let baseUrl;
  let seededCreds;
  let adminCookie;
  let teacherCookie;
  let student1Cookie;
  let student2Cookie;
  let currentNowMs;
  const flags = { geofence: false, passkeys: false, face: false };

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanex-att-test-'));
    const dbPath = path.join(tmpDir, 'test.db');
    db = openDb(dbPath);
    seededCreds = seedDatabase(db, { logger: null });

    // 2026-12-12T10:00:00Z -> IST 2026-12-12 15:30:00
    currentNowMs = Date.UTC(2026, 11, 12, 10, 0, 0);

    const app = createApp({
      db,
      config: {
        nodeEnv: 'test',
        isDev: true,
        port: 0,
        dbPath,
        sessionSecret: 'test-session-secret',
        webDistDir: path.join(tmpDir, 'missing-dist'),
        flags,
      },
      rateLimitOptions: { windowMs: 60_000, max: 100 },
      nowFn: () => currentNowMs,
    });

    ({ server, baseUrl } = await startTestServer(app));

    const admin = seededCreds.find((c) => c.role === 'admin');
    const teacher = seededCreds.find((c) => c.role === 'teacher');
    const students = seededCreds.filter((c) => c.role === 'student');
    adminCookie = await loginAs(baseUrl, admin.email, admin.password);
    teacherCookie = await loginAs(baseUrl, teacher.email, teacher.password);
    student1Cookie = await loginAs(baseUrl, students[0].email, students[0].password, STUDENT1_DEVICE);
    student2Cookie = await loginAs(baseUrl, students[1].email, students[1].password, STUDENT2_DEVICE);
  });

  after(() => {
    if (server) server.close();
    if (db) db.close();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('supports teacher class CRUD, enrollments, attendance flow, history, and CSV export', async () => {
    // 1. Teacher creates class in R101
    const createRes = await fetch(`${baseUrl}/api/classes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
      body: JSON.stringify({ name: 'CS101', roomId: 'R101' }),
    });
    assert.equal(createRes.status, 201);
    const { class: createdClass } = await createRes.json();
    assert.equal(createdClass.name, 'CS101');
    assert.equal(createdClass.room_id, 'R101');
    assert.equal(JSON.stringify(createdClass).includes(R101_SECRET_HEX), false);

    // 2. Teacher updates class name
    const patchRes = await fetch(`${baseUrl}/api/classes/${createdClass.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
      body: JSON.stringify({ name: 'CS101 - Updated' }),
    });
    assert.equal(patchRes.status, 200);
    const patchData = await patchRes.json();
    assert.equal(patchData.class.name, 'CS101 - Updated');

    // 3. Enroll student1 only
    const enrollRes = await fetch(`${baseUrl}/api/classes/${createdClass.id}/enrollments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
      body: JSON.stringify({ email: 'student1@sanex.local' }),
    });
    assert.equal(enrollRes.status, 201);

    // Student1 sees enrolled class; student2 does not
    const s1Classes = await (await fetch(`${baseUrl}/api/classes`, { headers: { Cookie: student1Cookie } })).json();
    assert.equal(s1Classes.classes.length, 1);
    assert.equal(JSON.stringify(s1Classes).includes(R101_SECRET_HEX), false);

    const s2Classes = await (await fetch(`${baseUrl}/api/classes`, { headers: { Cookie: student2Cookie } })).json();
    assert.equal(s2Classes.classes.length, 0);

    // 3b. Teacher starts a session for the class
    const startRes = await fetch(`${baseUrl}/api/classes/${createdClass.id}/sessions/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
      body: JSON.stringify({ duration: 60, late_after_min: 10 }),
    });
    assert.equal(startRes.status, 201);

    // 4. Student2 (not enrolled) cannot scan -> 403
    const validPayload = computeToken('R101', R101_SECRET_HEX, Math.floor(currentNowMs / 1000));
    const notEnrolledRes = await fetch(`${baseUrl}/api/attendance/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: student2Cookie, 'X-Device-Id': STUDENT2_DEVICE },
      body: JSON.stringify({ classId: createdClass.id, payload: validPayload }),
    });
    assert.equal(notEnrolledRes.status, 403);

    // 5. Student1 scans with expired token (step - 2) -> 400 and NOT logged in audit_events
    const expiredPayload = computeToken('R101', R101_SECRET_HEX, Math.floor(currentNowMs / 1000) - 60);
    const expiredRes = await fetch(`${baseUrl}/api/attendance/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: student1Cookie, 'X-Device-Id': STUDENT1_DEVICE },
      body: JSON.stringify({ classId: createdClass.id, payload: expiredPayload }),
    });
    assert.equal(expiredRes.status, 400);
    const auditAfterExpired = db.prepare('SELECT COUNT(*) AS cnt FROM audit_events').get();
    assert.equal(auditAfterExpired.cnt, 0);

    // 6. Student1 scans with wrong room payload -> 400
    db.prepare('INSERT INTO rooms (room_id, label, secret_hex) VALUES (?, ?, ?)').run(
      'R102',
      'ROOM 102',
      R101_SECRET_HEX
    );
    const wrongRoomPayload = computeToken('R102', R101_SECRET_HEX, Math.floor(currentNowMs / 1000));
    const wrongRoomRes = await fetch(`${baseUrl}/api/attendance/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: student1Cookie, 'X-Device-Id': STUDENT1_DEVICE },
      body: JSON.stringify({ classId: createdClass.id, payload: wrongRoomPayload }),
    });
    assert.equal(wrongRoomRes.status, 400);

    // 7. Student1 scans valid token -> gets attemptId, then submits location (geofence off)
    const scanRes = await fetch(`${baseUrl}/api/attendance/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: student1Cookie, 'X-Device-Id': STUDENT1_DEVICE },
      body: JSON.stringify({ classId: createdClass.id, payload: validPayload }),
    });
    assert.equal(scanRes.status, 201);
    const { attemptId } = await scanRes.json();
    assert.ok(attemptId);

    const locRes = await fetch(`${baseUrl}/api/attendance/${attemptId}/location`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: student1Cookie, 'X-Device-Id': STUDENT1_DEVICE },
      body: JSON.stringify({ lat: 12.9716, lng: 77.5946, accuracy: 15 }),
    });
    assert.equal(locRes.status, 201);
    const receipt = await locRes.json();
    assert.equal(receipt.room, 'ROOM 101');
    assert.equal(receipt.status, 'verified');
    assert.equal(receipt.session, '2026-12-12');
    assert.ok(receipt.time);

    // 8. Duplicate scan on same session -> 409 immediately at /scan (no new attempt)
    const scan2Res = await fetch(`${baseUrl}/api/attendance/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: student1Cookie, 'X-Device-Id': STUDENT1_DEVICE },
      body: JSON.stringify({ classId: createdClass.id, payload: validPayload }),
    });
    assert.equal(scan2Res.status, 409);
    const dupScanBody = await scan2Res.json();
    assert.equal(dupScanBody.error, 'Already marked for this session');
    assert.equal(dupScanBody.attemptId, undefined);

    // 9. Student1 history
    const histRes = await fetch(`${baseUrl}/api/attendance/history`, {
      headers: { Cookie: student1Cookie, 'X-Device-Id': STUDENT1_DEVICE },
    });
    assert.equal(histRes.status, 200);
    const histData = await histRes.json();
    assert.equal(histData.records.length, 1);
    assert.equal(histData.records[0].status, 'verified');
    assert.equal(JSON.stringify(histData).includes(R101_SECRET_HEX), false);

    // 10. Teacher views class attendance & exports CSV
    const classAttRes = await fetch(
      `${baseUrl}/api/classes/${createdClass.id}/attendance?session=2026-12-12`,
      { headers: { Cookie: teacherCookie } }
    );
    assert.equal(classAttRes.status, 200);
    const classAtt = await classAttRes.json();
    assert.equal(classAtt.records.length, 1);
    assert.equal(classAtt.records[0].email, 'student1@sanex.local');

    const csvRes = await fetch(
      `${baseUrl}/api/classes/${createdClass.id}/attendance/export?session=2026-12-12`,
      { headers: { Cookie: teacherCookie } }
    );
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get('content-type'), /text\/csv/);
    const csvText = await csvRes.text();
    assert.match(csvText, /student1@sanex\.local/);
    assert.match(csvText, /verified/);
  });

  it('rejects expired attempt (>5 min) and enforces fail-closed geofence on NULL coords', async () => {
    const createRes = await fetch(`${baseUrl}/api/classes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
      body: JSON.stringify({ name: 'Geo Class', roomId: 'R101' }),
    });
    const { class: geoClass } = await createRes.json();

    await fetch(`${baseUrl}/api/classes/${geoClass.id}/enrollments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
      body: JSON.stringify({ email: 'student2@sanex.local' }),
    });

    await fetch(`${baseUrl}/api/classes/${geoClass.id}/sessions/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
      body: JSON.stringify({ duration: 60, late_after_min: 10 }),
    });

    // Attempt expiry (> 5 min)
    const payload = computeToken('R101', R101_SECRET_HEX, Math.floor(currentNowMs / 1000));
    const scan1 = await fetch(`${baseUrl}/api/attendance/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: student2Cookie, 'X-Device-Id': STUDENT2_DEVICE },
      body: JSON.stringify({ classId: geoClass.id, payload }),
    });
    const { attemptId: expiredAttempt } = await scan1.json();

    currentNowMs += 5 * 60 * 1000 + 1000;
    const expiredLoc = await fetch(`${baseUrl}/api/attendance/${expiredAttempt}/location`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: student2Cookie, 'X-Device-Id': STUDENT2_DEVICE },
      body: JSON.stringify({ lat: 0, lng: 0, accuracy: 10 }),
    });
    assert.equal(expiredLoc.status, 400);

    // Enable geofence: R101 has NULL lat/lng/radius_m -> must fail closed with 422 + audit_event + invalidate attempt
    flags.geofence = true;
    try {
      const payload2 = computeToken('R101', R101_SECRET_HEX, Math.floor(currentNowMs / 1000));
      const scan2 = await fetch(`${baseUrl}/api/attendance/scan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: student2Cookie, 'X-Device-Id': STUDENT2_DEVICE },
        body: JSON.stringify({ classId: geoClass.id, payload: payload2 }),
      });
      assert.equal(scan2.status, 201);
      const { attemptId: geoAttempt } = await scan2.json();

      const geoFailRes = await fetch(`${baseUrl}/api/attendance/${geoAttempt}/location`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: student2Cookie, 'X-Device-Id': STUDENT2_DEVICE },
        body: JSON.stringify({ lat: 12.9716, lng: 77.5946, accuracy: 10 }),
      });
      assert.equal(geoFailRes.status, 422);
      const geoFailBody = await geoFailRes.json();
      assert.equal(geoFailBody.reason, 'room_geofence_unconfigured');

      const audit = db
        .prepare("SELECT * FROM audit_events WHERE event_type = 'geofence_fail'")
        .all();
      assert.equal(audit.length, 1);
      assert.equal(audit[0].room_id, 'R101');

      // Attempt was invalidated; retrying same attemptId returns 404
      const retryRes = await fetch(`${baseUrl}/api/attendance/${geoAttempt}/location`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: student2Cookie, 'X-Device-Id': STUDENT2_DEVICE },
        body: JSON.stringify({ lat: 12.9716, lng: 77.5946, accuracy: 10 }),
      });
      assert.equal(retryRes.status, 404);
    } finally {
      flags.geofence = false;
    }
  });

  it('escapes CSV formula injection (=1+1 -> \'=1+1)', async () => {
    db.prepare('UPDATE users SET name = ? WHERE email = ?').run('=1+1', 'student1@sanex.local');
    const cls = db.prepare("SELECT id FROM classes WHERE name = 'CS101 - Updated'").get();
    const csvRes = await fetch(
      `${baseUrl}/api/classes/${cls.id}/attendance/export?session=2026-12-12`,
      { headers: { Cookie: teacherCookie } }
    );
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes("'=1+1"), `Expected escaped '=1+1 in CSV, got: ${csvText}`);
  });

  it('enforces geofence when room coordinates are configured via PATCH /api/rooms/:roomId', async () => {
    const patchRes = await fetch(`${baseUrl}/api/rooms/R101`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        lat: 18.45323345529318,
        lng: 73.82539012574526,
        radius_m: 10,
      }),
    });
    assert.equal(patchRes.status, 200);

    const cls = db.prepare("SELECT id FROM classes WHERE name = 'Geo Class'").get();
    flags.geofence = true;
    try {
      // 1. Outside radius (approx 196m north) -> 422 with distanceM, radiusM, accuracyM + geofence_fail audit
      const p1 = computeToken('R101', R101_SECRET_HEX, Math.floor(currentNowMs / 1000));
      const scanOut = await fetch(`${baseUrl}/api/attendance/scan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: student2Cookie, 'X-Device-Id': STUDENT2_DEVICE },
        body: JSON.stringify({ classId: cls.id, payload: p1 }),
      });
      assert.equal(scanOut.status, 201);
      const { attemptId: attOut } = await scanOut.json();

      const outRes = await fetch(`${baseUrl}/api/attendance/${attOut}/location`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: student2Cookie, 'X-Device-Id': STUDENT2_DEVICE },
        body: JSON.stringify({ lat: 18.4550, lng: 73.82539012574526, accuracy: 10 }),
      });
      assert.equal(outRes.status, 422);
      const outBody = await outRes.json();
      assert.equal(outBody.reason, 'outside_geofence');
      assert.equal(typeof outBody.distanceM, 'number');
      assert.equal(outBody.radiusM, 10);
      assert.equal(outBody.accuracyM, 10);

      const audits = db
        .prepare("SELECT * FROM audit_events WHERE event_type = 'geofence_fail'")
        .all();
      assert.ok(audits.length >= 2);
      const lastAuditDetails = JSON.parse(audits[audits.length - 1].details);
      assert.equal(lastAuditDetails.distanceM, outBody.distanceM);
      assert.equal(lastAuditDetails.radiusM, 10);

      // 2. Accuracy margin fail: ~75m away, radius=10, accuracy=60 -> effectiveRadius = 10 + min(60, 50) = 60m -> 422
      const scanMarginFail = await fetch(`${baseUrl}/api/attendance/scan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: student2Cookie, 'X-Device-Id': STUDENT2_DEVICE },
        body: JSON.stringify({ classId: cls.id, payload: p1 }),
      });
      assert.equal(scanMarginFail.status, 201);
      const { attemptId: attMarginFail } = await scanMarginFail.json();

      const marginFailRes = await fetch(`${baseUrl}/api/attendance/${attMarginFail}/location`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: student2Cookie, 'X-Device-Id': STUDENT2_DEVICE },
        body: JSON.stringify({ lat: 18.45391, lng: 73.82539012574526, accuracy: 60 }),
      });
      assert.equal(marginFailRes.status, 422);
      const marginFailBody = await marginFailRes.json();
      assert.equal(marginFailBody.reason, 'outside_geofence');

      // 3. low_accuracy (accuracy=200 > 150) keeps attempt valid so retry on same attemptId succeeds
      const scanAcc = await fetch(`${baseUrl}/api/attendance/scan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: student2Cookie, 'X-Device-Id': STUDENT2_DEVICE },
        body: JSON.stringify({ classId: cls.id, payload: p1 }),
      });
      assert.equal(scanAcc.status, 201);
      const { attemptId: attAcc } = await scanAcc.json();

      const lowAccRes = await fetch(`${baseUrl}/api/attendance/${attAcc}/location`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: student2Cookie, 'X-Device-Id': STUDENT2_DEVICE },
        body: JSON.stringify({ lat: 18.45364, lng: 73.82539012574526, accuracy: 200 }),
      });
      assert.equal(lowAccRes.status, 422);
      const lowAccBody = await lowAccRes.json();
      assert.equal(lowAccBody.reason, 'low_accuracy');
      assert.equal(lowAccBody.accuracyM, 200);
      assert.equal(lowAccBody.radiusM, 10);
      assert.equal(typeof lowAccBody.distanceM, 'number');

      // Retry SAME attemptId with ~45m away and accuracy=60 -> effectiveRadius = 10 + min(60, 50) = 60m -> passes
      const retryRes = await fetch(`${baseUrl}/api/attendance/${attAcc}/location`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: student2Cookie, 'X-Device-Id': STUDENT2_DEVICE },
        body: JSON.stringify({ lat: 18.45364, lng: 73.82539012574526, accuracy: 60 }),
      });
      assert.equal(retryRes.status, 201);
      const retryBody = await retryRes.json();
      assert.equal(retryBody.status, 'verified');
    } finally {
      flags.geofence = false;
    }
  });

  it('deletes a class with enrollments and attendance in a transaction, enforces ownership, and logs audit_events', async () => {
    // Admin creates a class owned by admin
    const adminClsRes = await fetch(`${baseUrl}/api/classes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ name: 'Admin Owned Class', roomId: 'R101' }),
    });
    assert.equal(adminClsRes.status, 201);
    const { class: adminCls } = await adminClsRes.json();

    // Teacher cannot delete another teacher/admin's class -> 403
    const forbiddenDel = await fetch(`${baseUrl}/api/classes/${adminCls.id}`, {
      method: 'DELETE',
      headers: { Cookie: teacherCookie },
    });
    assert.equal(forbiddenDel.status, 403);

    // Teacher deletes their own class ('CS101 - Updated') which has 1 enrollment and 1 attendance row
    const teacherCls = db.prepare("SELECT id, name FROM classes WHERE name = 'CS101 - Updated'").get();
    assert.ok(teacherCls);

    const previewRes = await fetch(`${baseUrl}/api/classes/${teacherCls.id}/delete-preview`, {
      headers: { Cookie: teacherCookie },
    });
    assert.equal(previewRes.status, 200);
    const preview = await previewRes.json();
    assert.equal(preview.enrollments, 1);
    assert.equal(preview.attendanceRecords, 1);

    const delRes = await fetch(`${baseUrl}/api/classes/${teacherCls.id}`, {
      method: 'DELETE',
      headers: { Cookie: teacherCookie },
    });
    assert.equal(delRes.status, 200);

    // No orphan rows
    assert.equal(db.prepare('SELECT COUNT(*) AS cnt FROM classes WHERE id = ?').get(teacherCls.id).cnt, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS cnt FROM enrollments WHERE class_id = ?').get(teacherCls.id).cnt, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS cnt FROM attendance WHERE class_id = ?').get(teacherCls.id).cnt, 0);

    // Audit event logged
    const delAudit = db
      .prepare("SELECT * FROM audit_events WHERE event_type = 'class_deleted'")
      .get();
    assert.ok(delAudit);
    const details = JSON.parse(delAudit.details);
    assert.equal(details.classId, teacherCls.id);
    assert.equal(details.className, 'CS101 - Updated');
    assert.equal(details.attendanceRemoved, 1);

    // Admin can delete any class
    const adminDel = await fetch(`${baseUrl}/api/classes/${adminCls.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    assert.equal(adminDel.status, 200);
  });

  it('returns JSON {error: "Something went wrong"} on unhandled 500 errors without leaking stack/SQL', async () => {
    const boomRes = await fetch(`${baseUrl}/api/classes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: teacherCookie },
      body: '{"badJson": ',
    });
    assert.equal(boomRes.status, 400);
    const boomBody = await boomRes.json();
    assert.deepEqual(boomBody, { error: 'Something went wrong' });

    // Trigger a genuine 500 via closed DB after createApp prepares statements
    const closedDb = openDb(':memory:');
    const errApp = createApp({
      db: closedDb,
      config: {
        nodeEnv: 'test',
        isDev: true,
        port: 0,
        dbPath: ':memory:',
        sessionSecret: 'test-secret',
        flags: { geofence: false, passkeys: false, face: false },
      },
    });
    closedDb.close();
    const { server: errSrv, baseUrl: errUrl } = await startTestServer(errApp);
    try {
      const res500 = await fetch(`${errUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'a@b.com', password: 'pw' }),
      });
      assert.equal(res500.status, 500);
      assert.match(res500.headers.get('content-type'), /application\/json/);
      const body500 = await res500.json();
      assert.deepEqual(body500, { error: 'Something went wrong' });
    } finally {
      errSrv.close();
    }
  });
});
