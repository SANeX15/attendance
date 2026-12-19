import crypto from 'node:crypto';

const DEVICE_ID_REGEX = /^[A-Za-z0-9_-]{16,128}$/;

export function parseDeviceId(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!DEVICE_ID_REGEX.test(trimmed)) return null;
  return trimmed;
}

export function hashDeviceId(rawDeviceId) {
  return crypto.createHash('sha256').update(rawDeviceId, 'utf8').digest('hex');
}

export function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return crypto.timingSafeEqual(bufA, bufB);
}
