const IST_OFFSET_MS = 19800 * 1000;

/**
 * Returns YYYY-MM-DD in IST (UTC+05:30) for the given epoch milliseconds.
 */
export function getIstDateString(nowMs = Date.now()) {
  return new Date(nowMs + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * Returns IST weekday (0=Sunday .. 6=Saturday) and HH:MM string for the given epoch ms.
 */
export function getIstParts(nowMs = Date.now()) {
  const d = new Date(nowMs + IST_OFFSET_MS);
  const dateStr = d.toISOString().slice(0, 10);
  const weekday = d.getUTCDay();
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return { dateStr, weekday, hhmm: `${hh}:${mm}` };
}

/**
 * Converts an IST date string (YYYY-MM-DD) and time (HH:MM) to a UTC ISO string.
 */
export function istDateTimeToUtcIso(dateStr, hhmm) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  const utcMs = Date.UTC(y, m - 1, d, hh, mm, 0) - IST_OFFSET_MS;
  return new Date(utcMs).toISOString();
}
