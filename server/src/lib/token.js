import crypto from 'node:crypto';

const INTERVAL_SECONDS = 30;
const BASE36_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const PAYLOAD_REGEX = /^([0-9A-Z]{12}):([A-Za-z0-9_-]+)$/;
const SECRET_HEX_REGEX = /^[0-9a-fA-F]{64}$/;

function decodeSecret(secretHex) {
  if (typeof secretHex !== 'string' || !SECRET_HEX_REGEX.test(secretHex)) {
    throw new Error('ROOM_SECRET must be a 64-character hex string');
  }
  return Buffer.from(secretHex, 'hex');
}

function computeCodeForStep(roomId, keyBuf, step) {
  const msg = `${roomId}:${step}`;
  const hmac = crypto.createHmac('sha256', keyBuf).update(msg).digest();

  // Clamp offset to max 23 so 8 bytes can be read safely from 32-byte HMAC
  const off = hmac[31] % 24;

  let bin64 = 0n;
  bin64 |= BigInt(hmac[off] & 0x7f) << 56n;
  bin64 |= BigInt(hmac[off + 1]) << 48n;
  bin64 |= BigInt(hmac[off + 2]) << 40n;
  bin64 |= BigInt(hmac[off + 3]) << 32n;
  bin64 |= BigInt(hmac[off + 4]) << 24n;
  bin64 |= BigInt(hmac[off + 5]) << 16n;
  bin64 |= BigInt(hmac[off + 6]) << 8n;
  bin64 |= BigInt(hmac[off + 7]);

  // Fill 12 base-36 digits right-to-left (matches C++ loop in newAttendance.ino)
  const chars = new Array(12);
  for (let i = 11; i >= 0; i--) {
    const rem = Number(bin64 % 36n);
    bin64 /= 36n;
    chars[i] = BASE36_ALPHABET[rem];
  }

  return chars.join('');
}

export function computeToken(roomId, secretHex, utcSeconds) {
  if (typeof roomId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(roomId)) {
    throw new Error('Invalid roomId');
  }
  if (typeof utcSeconds !== 'number' || !Number.isFinite(utcSeconds) || utcSeconds < 0) {
    throw new Error('Invalid utcSeconds');
  }

  const keyBuf = decodeSecret(secretHex);
  const step = Math.floor(utcSeconds / INTERVAL_SECONDS);
  const code = computeCodeForStep(roomId, keyBuf, step);
  return `${code}:${roomId}`;
}

export function parsePayload(str) {
  if (typeof str !== 'string') return null;
  const match = PAYLOAD_REGEX.exec(str);
  if (!match) return null;
  return { code: match[1], roomId: match[2] };
}

export function verifyToken(payload, secretHex, scanUtcSeconds, tolerance = 1) {
  const parsed = parsePayload(payload);
  if (!parsed) {
    return { ok: false, step: null };
  }
  if (
    typeof scanUtcSeconds !== 'number' ||
    !Number.isFinite(scanUtcSeconds) ||
    scanUtcSeconds < 0
  ) {
    return { ok: false, step: null };
  }
  if (!Number.isInteger(tolerance) || tolerance < 0) {
    return { ok: false, step: null };
  }

  let keyBuf;
  try {
    keyBuf = decodeSecret(secretHex);
  } catch {
    return { ok: false, step: null };
  }

  const currentStep = Math.floor(scanUtcSeconds / INTERVAL_SECONDS);
  const actualBuf = Buffer.from(parsed.code, 'ascii');

  // Check current step first, then +/- tolerance offsets
  const candidateSteps = [currentStep];
  for (let d = 1; d <= tolerance; d++) {
    candidateSteps.push(currentStep - d, currentStep + d);
  }

  let matchedStep = null;
  for (const step of candidateSteps) {
    if (step < 0) continue;
    const expectedCode = computeCodeForStep(parsed.roomId, keyBuf, step);
    const expectedBuf = Buffer.from(expectedCode, 'ascii');
    if (
      actualBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(actualBuf, expectedBuf) &&
      matchedStep === null
    ) {
      matchedStep = step;
    }
  }

  return matchedStep !== null ? { ok: true, step: matchedStep } : { ok: false, step: null };
}
