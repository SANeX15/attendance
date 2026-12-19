import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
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

describe('Rooms API (admin only)', () => {
  let tmpDir;
  let db;
  let server;
  let baseUrl;
  let adminCookie;
  let teacherCookie;
  let studentCookie;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanex-rooms-test-'));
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
        webDistDir: path.join(tmpDir, 'missing-dist'),
        flags: { geofence: false, passkeys: false, face: false },
      },
      rateLimitOptions: { windowMs: 60_000, max: 100 },
    });

    ({ server, baseUrl } = await startTestServer(app));

    const admin = creds.find((c) => c.role === 'admin');
    const teacher = creds.find((c) => c.role === 'teacher');
    const student = creds.find((c) => c.role === 'student');
    adminCookie = await loginAs(baseUrl, admin.email, admin.password);
    teacherCookie = await loginAs(baseUrl, teacher.email, teacher.password);
    studentCookie = await loginAs(
      baseUrl,
      student.email,
      student.password,
      '33334444555566667777888899990000'
    );
  });

  after(() => {
    if (server) server.close();
    if (db) db.close();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('denies non-admin users with 403', async () => {
    for (const cookie of [teacherCookie, studentCookie]) {
      const getRes = await fetch(`${baseUrl}/api/rooms`, { headers: { Cookie: cookie } });
      assert.equal(getRes.status, 403);

      const postRes = await fetch(`${baseUrl}/api/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          room_id: 'R202',
          label: 'ROOM 202',
          secret_hex: R101_SECRET_HEX,
        }),
      });
      assert.equal(postRes.status, 403);

      const patchRes = await fetch(`${baseUrl}/api/rooms/R101`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ lat: 10, lng: 20, radius_m: 50 }),
      });
      assert.equal(patchRes.status, 403);
    }
  });

  it('lists, creates, and patches rooms without ever exposing secret_hex', async () => {
    const listRes = await fetch(`${baseUrl}/api/rooms`, { headers: { Cookie: adminCookie } });
    assert.equal(listRes.status, 200);
    const listText = await listRes.text();
    assert.equal(listText.includes('secret_hex'), false);
    assert.equal(listText.includes(R101_SECRET_HEX), false);

    const createRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        room_id: 'R202',
        label: 'ROOM 202',
        secret_hex: R101_SECRET_HEX,
      }),
    });
    assert.equal(createRes.status, 201);
    const createText = await createRes.text();
    assert.equal(createText.includes('secret_hex'), false);
    assert.equal(createText.includes(R101_SECRET_HEX), false);

    // Duplicate room_id -> 409
    const dupRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        room_id: 'R202',
        label: 'ROOM 202',
        secret_hex: R101_SECRET_HEX,
      }),
    });
    assert.equal(dupRes.status, 409);

    // PATCH coordinates and verify secret_hex cannot be changed or exposed
    const newSecretAttempt = 'f'.repeat(64);
    const patchRes = await fetch(`${baseUrl}/api/rooms/R202`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        lat: 18.45,
        lng: 73.82,
        radius_m: 100,
        secret_hex: newSecretAttempt,
      }),
    });
    assert.equal(patchRes.status, 200);
    const patchText = await patchRes.text();
    assert.equal(patchText.includes('secret_hex'), false);
    assert.equal(patchText.includes(R101_SECRET_HEX), false);
    assert.equal(patchText.includes(newSecretAttempt), false);

    const dbRoom = db.prepare('SELECT secret_hex FROM rooms WHERE room_id = ?').get('R202');
    assert.equal(dbRoom.secret_hex, R101_SECRET_HEX);
  });

  it('rejects invalid secret_hex length and invalid coordinates', async () => {
    const badSecret = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        room_id: 'R303',
        label: 'ROOM 303',
        secret_hex: 'deadbeef',
      }),
    });
    assert.equal(badSecret.status, 400);

    const badLat = await fetch(`${baseUrl}/api/rooms/R101`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ lat: 95 }),
    });
    assert.equal(badLat.status, 400);

    const badLng = await fetch(`${baseUrl}/api/rooms/R101`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ lng: -181 }),
    });
    assert.equal(badLng.status, 400);

    const badRadius = await fetch(`${baseUrl}/api/rooms/R101`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ radius_m: 5001 }),
    });
    assert.equal(badRadius.status, 400);
  });
});
