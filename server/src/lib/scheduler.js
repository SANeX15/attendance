import { getIstParts, istDateTimeToUtcIso } from '../utils/time.js';

/**
 * Idempotent scheduler tick computed strictly from DB state.
 * - Closes expired 'open' sessions (ends_at <= now).
 * - Opens due 'scheduled' sessions.
 * - Creates & opens 'schedule' sessions for active class_schedules windows in IST.
 */
export function runSchedulerTick(db, nowMs = Date.now()) {
  const nowIso = new Date(nowMs).toISOString();
  const { dateStr, weekday, hhmm } = getIstParts(nowMs);

  const closeExpired = db.prepare(`
    UPDATE sessions
    SET status = 'closed', closed_at = COALESCE(closed_at, ?)
    WHERE status = 'open' AND ends_at <= ?
  `);

  const openScheduled = db.prepare(`
    UPDATE sessions
    SET status = 'open', opened_at = COALESCE(opened_at, ?)
    WHERE status = 'scheduled' AND starts_at <= ? AND ends_at > ?
  `);

  const findActiveSchedules = db.prepare(`
    SELECT s.id, s.class_id, s.start_time, s.end_time, c.room_id
    FROM class_schedules s
    JOIN classes c ON c.id = s.class_id
    WHERE s.weekday = ? AND s.start_time <= ? AND s.end_time > ?
  `);

  const insertScheduleSession = db.prepare(`
    INSERT OR IGNORE INTO sessions (
      class_id, room_id, starts_at, ends_at, status, opened_by, opened_at, closed_at, late_after_min, source
    ) VALUES (?, ?, ?, ?, 'open', NULL, ?, NULL, 10, 'schedule')
  `);

  const tx = db.transaction(() => {
    const closed = closeExpired.run(nowIso, nowIso).changes;
    let opened = openScheduled.run(nowIso, nowIso, nowIso).changes;

    const activeSchedules = findActiveSchedules.all(weekday, hhmm, hhmm);
    for (const sched of activeSchedules) {
      const startsAt = istDateTimeToUtcIso(dateStr, sched.start_time);
      const endsAt = istDateTimeToUtcIso(dateStr, sched.end_time);
      const info = insertScheduleSession.run(
        sched.class_id,
        sched.room_id,
        startsAt,
        endsAt,
        nowIso
      );
      if (info.changes > 0) opened += 1;
    }

    return { closed, opened };
  });

  return tx();
}

export function startScheduler(db, { intervalMs = 30_000, nowFn = () => Date.now() } = {}) {
  // Run immediately at startup so restarts catch up right away
  try {
    runSchedulerTick(db, nowFn());
  } catch (err) {
    console.error('Scheduler initial tick failed:', err);
  }

  const timer = setInterval(() => {
    try {
      runSchedulerTick(db, nowFn());
    } catch (err) {
      console.error('Scheduler tick failed:', err);
    }
  }, intervalMs);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return () => clearInterval(timer);
}
