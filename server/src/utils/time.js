const IST_OFFSET_MS = 19800 * 1000;

/**
 * Returns YYYY-MM-DD in IST (UTC+05:30) for the given epoch milliseconds.
 */
export function getIstDateString(nowMs = Date.now()) {
  return new Date(nowMs + IST_OFFSET_MS).toISOString().slice(0, 10);
}
