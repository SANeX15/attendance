import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import { computeToken, parsePayload, verifyToken } from '../src/lib/token.js';

// Exact ROOM_ID and ROOM_SECRET from docs/newAttendance.ino
const INO_ROOM_ID = 'R101';
const INO_SECRET_HEX =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

// Independent reference calculation for a fixed timestamp to lock down known-answer
const FIXED_UTC = 1797084000; // step = 59902800
function referenceInoToken(roomId, secretHex, utc) {
  const step = Math.floor(utc / 30);
  const hmac = crypto
    .createHmac('sha256', Buffer.from(secretHex, 'hex'))
    .update(`${roomId}:${step}`)
    .digest();
  const off = hmac[31] % 24;
  const bin64 =
    (BigInt(hmac[off] & 0x7f) << 56n) |
    (BigInt(hmac[off + 1]) << 48n) |
    (BigInt(hmac[off + 2]) << 40n) |
    (BigInt(hmac[off + 3]) << 32n) |
    (BigInt(hmac[off + 4]) << 24n) |
    (BigInt(hmac[off + 5]) << 16n) |
    (BigInt(hmac[off + 6]) << 8n) |
    BigInt(hmac[off + 7]);

  let v = bin64;
  let out = '';
  for (let i = 11; i >= 0; i--) {
    const rem = Number(v % 36n);
    v /= 36n;
    out = (rem < 10 ? String.fromCharCode(48 + rem) : String.fromCharCode(65 + rem - 10)) + out;
  }
  return `${out}:${roomId}`;
}

describe('QR token protocol (newAttendance.ino)', () => {
  it('reproduces the exact known-answer token for R101 at a fixed timestamp', () => {
    const expected = referenceInoToken(INO_ROOM_ID, INO_SECRET_HEX, FIXED_UTC);
    const actual = computeToken(INO_ROOM_ID, INO_SECRET_HEX, FIXED_UTC);

    assert.equal(actual, expected);
    assert.equal(actual, 'G3H09UMD3EVK:R101');
    assert.match(actual, /^[0-9A-Z]{12}:R101$/);
  });

  it('accepts step, step-1, and step+1 within tolerance=1, and rejects step-2 and step+2', () => {
    const token = computeToken(INO_ROOM_ID, INO_SECRET_HEX, FIXED_UTC);
    const expectedStep = Math.floor(FIXED_UTC / 30);

    // Same step
    assert.deepEqual(verifyToken(token, INO_SECRET_HEX, FIXED_UTC, 1), {
      ok: true,
      step: expectedStep,
    });

    // Scan occurs 1 window later (token is step - 1 relative to scan)
    assert.deepEqual(verifyToken(token, INO_SECRET_HEX, FIXED_UTC + 30, 1), {
      ok: true,
      step: expectedStep,
    });

    // Scan occurs 1 window earlier (token is step + 1 relative to scan)
    assert.deepEqual(verifyToken(token, INO_SECRET_HEX, FIXED_UTC - 30, 1), {
      ok: true,
      step: expectedStep,
    });

    // Outside tolerance: step + 2 and step - 2
    assert.deepEqual(verifyToken(token, INO_SECRET_HEX, FIXED_UTC + 60, 1), {
      ok: false,
      step: null,
    });
    assert.deepEqual(verifyToken(token, INO_SECRET_HEX, FIXED_UTC - 60, 1), {
      ok: false,
      step: null,
    });
  });

  it('rejects a valid code paired with the wrong room', () => {
    const token = computeToken(INO_ROOM_ID, INO_SECRET_HEX, FIXED_UTC);
    const [code] = token.split(':');
    const wrongRoomPayload = `${code}:R102`;

    assert.deepEqual(verifyToken(wrongRoomPayload, INO_SECRET_HEX, FIXED_UTC, 1), {
      ok: false,
      step: null,
    });
  });

  it('parses valid payloads strictly and rejects malformed payloads', () => {
    assert.deepEqual(parsePayload('G3H09UMD3EVK:R101'), {
      code: 'G3H09UMD3EVK',
      roomId: 'R101',
    });
    assert.deepEqual(parsePayload('ABCDEF012345:LAB_2-A'), {
      code: 'ABCDEF012345',
      roomId: 'LAB_2-A',
    });

    const malformed = [
      '',
      null,
      undefined,
      123,
      '0q0e0w4srlq6:R101', // lowercase code
      '0Q0E0W4SRLQ:R101', // 11 chars
      '0Q0E0W4SRLQ67:R101', // 13 chars
      '0Q0E0W4SRLQ6R101', // missing colon
      '0Q0E0W4SRLQ6:', // empty room
      '0Q0E0W4SRLQ6:R101:extra', // extra colon
      '0Q0E0W4SRLQ6:R101!', // invalid room char
      ' 0Q0E0W4SRLQ6:R101', // leading space
    ];

    for (const bad of malformed) {
      assert.equal(parsePayload(bad), null, `Expected parsePayload(${String(bad)}) to be null`);
      assert.deepEqual(verifyToken(bad, INO_SECRET_HEX, FIXED_UTC, 1), {
        ok: false,
        step: null,
      });
    }
  });
});
