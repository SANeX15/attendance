import crypto from 'node:crypto';
import { Router } from 'express';
import { parsePayload, verifyToken } from '../lib/token.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { createDeviceGuard } from '../middleware/device.js';
import { checkGeofence } from '../utils/geofence.js';
import { getIstDateString } from '../utils/time.js';

const ATTEMPT_TTL_MS = 5 * 60 * 1000;

export function createAttendanceRouter(db, { config, nowFn = () => Date.now() } = {}) {
  const router = Router();
  const attempts = new Map();
  router.use(requireAuth, createDeviceGuard(db));

  const findClassWithRoom = db.prepare(`
    SELECT c.id AS class_id, c.name AS class_name, r.room_id, r.label AS room_label,
           r.secret_hex, r.lat, r.lng, r.radius_m
    FROM classes c
    JOIN rooms r ON r.room_id = c.room_id
    WHERE c.id = ?
  `);

  const findRoomById = db.prepare(`
    SELECT room_id, label, lat, lng, radius_m
    FROM rooms
    WHERE room_id = ?
  `);

  const checkEnrollment = db.prepare(`
    SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ?
  `);

  const insertAuditEvent = db.prepare(`
    INSERT INTO audit_events (user_id, event_type, room_id, details)
    VALUES (?, ?, ?, ?)
  `);

  const checkDuplicateForSession = db.prepare(`
    SELECT 1 FROM attendance WHERE user_id = ? AND session_id = ?
  `);

  const findOpenSession = db.prepare(`
    SELECT id, starts_at, ends_at, status, late_after_min
    FROM sessions
    WHERE class_id = ? AND status = 'open'
    ORDER BY id DESC
    LIMIT 1
  `);

  const findLatestSession = db.prepare(`
    SELECT id, starts_at, ends_at, status
    FROM sessions
    WHERE class_id = ?
    ORDER BY id DESC
    LIMIT 1
  `);

  const findSessionById = db.prepare(`
    SELECT id, starts_at, ends_at, status, late_after_min
    FROM sessions
    WHERE id = ?
  `);

  const insertAttendance = db.prepare(`
    INSERT INTO attendance (user_id, class_id, room_id, session_id, session, status, qr_step, lat, lng, accuracy)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const getAttendanceById = db.prepare(`
    SELECT id, user_id, class_id, room_id, session_id, session, status, qr_step, created_at
    FROM attendance
    WHERE id = ?
  `);

  const getStudentHistory = db.prepare(`
    SELECT a.id, a.class_id, c.name AS class_name, a.room_id, r.label AS room_label,
           a.session_id, a.session, s.starts_at AS session_starts_at, s.ends_at AS session_ends_at,
           a.status, a.qr_step, a.created_at
    FROM attendance a
    JOIN classes c ON c.id = a.class_id
    JOIN rooms r ON r.room_id = a.room_id
    LEFT JOIN sessions s ON s.id = a.session_id
    WHERE a.user_id = ?
    ORDER BY a.created_at DESC, a.id DESC
  `);

  function getClosedReason(classId, nowMs) {
    const latest = findLatestSession.get(classId);
    if (!latest) return 'not_started';
    if (latest.status === 'scheduled') return 'not_started';
    if (latest.status === 'cancelled') return 'closed';
    if (latest.status === 'closed') {
      return Date.parse(latest.ends_at) <= nowMs ? 'ended' : 'closed';
    }
    if (Date.parse(latest.ends_at) <= nowMs) return 'ended';
    return 'closed';
  }

  function pruneExpiredAttempts(nowMs) {
    for (const [id, att] of attempts.entries()) {
      if (nowMs > att.expiresAt) {
        attempts.delete(id);
      }
    }
  }

  router.post('/scan', requireAuth, requireRole('student'), (req, res) => {
    const { classId, payload } = req.body ?? {};
    const parsedClassId = Number(classId);

    if (!Number.isInteger(parsedClassId) || parsedClassId <= 0 || typeof payload !== 'string' || !payload) {
      return res.status(400).json({ error: 'classId and payload are required' });
    }

    const classRoom = findClassWithRoom.get(parsedClassId);
    if (!classRoom) {
      return res.status(404).json({ error: 'Class not found' });
    }

    const enrolled = checkEnrollment.get(parsedClassId, req.session.user.id);
    if (!enrolled) {
      return res.status(403).json({ error: 'Not enrolled in this class' });
    }

    const nowMs = nowFn();
    const openSession = findOpenSession.get(parsedClassId);
    if (!openSession || Date.parse(openSession.ends_at) <= nowMs) {
      return res.status(409).json({
        error: 'no_open_session',
        reason: getClosedReason(parsedClassId, nowMs),
      });
    }

    const parsed = parsePayload(payload);
    if (!parsed || parsed.roomId !== classRoom.room_id) {
      return res.status(400).json({ error: 'Invalid or expired QR token' });
    }

    const scanUtcSeconds = Math.floor(nowMs / 1000);
    const verification = verifyToken(payload, classRoom.secret_hex, scanUtcSeconds, 1);

    if (!verification.ok) {
      return res.status(400).json({ error: 'Invalid or expired QR token' });
    }

    if (checkDuplicateForSession.get(req.session.user.id, openSession.id)) {
      return res.status(409).json({ error: 'Already marked for this session' });
    }

    pruneExpiredAttempts(nowMs);
    const attemptId = crypto.randomUUID();
    attempts.set(attemptId, {
      userId: req.session.user.id,
      classId: parsedClassId,
      sessionId: openSession.id,
      roomId: classRoom.room_id,
      roomLabel: classRoom.room_label,
      qrStep: verification.step,
      expiresAt: nowMs + ATTEMPT_TTL_MS,
    });

    return res.status(201).json({ attemptId });
  });

  router.post('/:attemptId/location', requireAuth, requireRole('student'), (req, res) => {
    const { attemptId } = req.params;
    const nowMs = nowFn();
    const attempt = attempts.get(attemptId);

    if (!attempt || attempt.userId !== req.session.user.id) {
      return res.status(404).json({ error: 'Attendance attempt not found' });
    }

    if (nowMs > attempt.expiresAt) {
      attempts.delete(attemptId);
      return res.status(400).json({ error: 'Attendance attempt expired; please scan again' });
    }

    const sess = findSessionById.get(attempt.sessionId);
    if (!sess || sess.status !== 'open' || Date.parse(sess.ends_at) <= nowMs) {
      attempts.delete(attemptId);
      return res.status(409).json({
        error: 'no_open_session',
        reason: getClosedReason(attempt.classId, nowMs),
      });
    }

    const { lat = null, lng = null, accuracy = null } = req.body ?? {};

    if (config.flags.geofence) {
      const room = findRoomById.get(attempt.roomId);
      const geoResult = checkGeofence(room, { lat, lng, accuracy });
      if (!geoResult.allowed) {
        insertAuditEvent.run(
          req.session.user.id,
          'geofence_fail',
          attempt.roomId,
          JSON.stringify({
            classId: attempt.classId,
            reason: geoResult.reason,
            lat,
            lng,
            accuracy,
            distanceM: geoResult.distanceM,
            radiusM: geoResult.radiusM,
            accuracyM: geoResult.accuracyM,
          })
        );
        if (geoResult.reason !== 'low_accuracy') {
          attempts.delete(attemptId);
        }
        return res.status(422).json({
          error: 'Geofence verification failed',
          reason: geoResult.reason,
          distanceM: geoResult.distanceM,
          radiusM: geoResult.radiusM,
          accuracyM: geoResult.accuracyM,
        });
      }
    }

    const sessionDate = getIstDateString(nowMs);
    const lateCutoffMs = Date.parse(sess.starts_at) + (sess.late_after_min ?? 10) * 60_000;
    const status = nowMs > lateCutoffMs ? 'late' : 'verified';
    attempts.delete(attemptId);

    try {
      const info = insertAttendance.run(
        req.session.user.id,
        attempt.classId,
        attempt.roomId,
        attempt.sessionId,
        sessionDate,
        status,
        attempt.qrStep,
        typeof lat === 'number' ? lat : null,
        typeof lng === 'number' ? lng : null,
        typeof accuracy === 'number' ? accuracy : null
      );
      const record = getAttendanceById.get(info.lastInsertRowid);
      return res.status(201).json({
        room: attempt.roomLabel,
        roomId: attempt.roomId,
        session: record.session,
        sessionId: record.session_id,
        time: record.created_at,
        status: record.status,
      });
    } catch (err) {
      if (err && (err.code === 'SQLITE_CONSTRAINT_UNIQUE' || /UNIQUE constraint failed/.test(err.message))) {
        return res.status(409).json({ error: 'Already marked for this session' });
      }
      throw err;
    }
  });

  router.get('/history', requireAuth, requireRole('student'), (req, res) => {
    const records = getStudentHistory.all(req.session.user.id);
    return res.json({ records });
  });

  return router;
}
