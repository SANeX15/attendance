import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';

const VALID_OVERRIDE_STATUSES = new Set(['verified', 'late', 'excused']);

function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function createSessionsRouter(db, { nowFn = () => Date.now() } = {}) {
  const router = Router();
  router.use(requireAuth, requireRole('teacher', 'admin'));

  const findSessionWithClass = db.prepare(`
    SELECT s.*, c.name AS class_name, c.teacher_id, r.label AS room_label
    FROM sessions s
    JOIN classes c ON c.id = s.class_id
    JOIN rooms r ON r.room_id = s.room_id
    WHERE s.id = ?
  `);

  const closeSession = db.prepare(`
    UPDATE sessions SET status = 'closed', closed_at = ? WHERE id = ?
  `);

  const cancelSession = db.prepare(`
    UPDATE sessions SET status = 'cancelled', closed_at = ? WHERE id = ?
  `);

  const extendSession = db.prepare(`
    UPDATE sessions SET ends_at = ? WHERE id = ?
  `);

  const listEnrollments = db.prepare(`
    SELECT u.id, u.name, u.email
    FROM enrollments e
    JOIN users u ON u.id = e.user_id
    WHERE e.class_id = ?
    ORDER BY u.name ASC, u.id ASC
  `);

  const listSessionAttendance = db.prepare(`
    SELECT a.id, a.user_id, u.name, u.email, a.status, a.created_at, a.qr_step
    FROM attendance a
    JOIN users u ON u.id = a.user_id
    WHERE a.session_id = ?
    ORDER BY a.created_at ASC, a.id ASC
  `);

  const findAttendanceForSessionUser = db.prepare(`
    SELECT id, status FROM attendance WHERE session_id = ? AND user_id = ?
  `);

  const updateAttendanceStatus = db.prepare(`
    UPDATE attendance SET status = ? WHERE id = ?
  `);

  const insertManualAttendance = db.prepare(`
    INSERT INTO attendance (user_id, class_id, room_id, session_id, session, status, qr_step, lat, lng, accuracy)
    VALUES (?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL)
  `);

  const insertAuditEvent = db.prepare(`
    INSERT INTO audit_events (user_id, event_type, room_id, details)
    VALUES (?, ?, ?, ?)
  `);

  function loadAuthorizedSession(req, res) {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid session id' });
      return null;
    }
    const sess = findSessionWithClass.get(id);
    if (!sess) {
      res.status(404).json({ error: 'Session not found' });
      return null;
    }
    if (req.session.user.role === 'teacher' && sess.teacher_id !== req.session.user.id) {
      res.status(403).json({ error: 'Forbidden' });
      return null;
    }
    return sess;
  }

  function buildSessionReport(sess) {
    const enrolled = listEnrollments.all(sess.class_id);
    const rows = listSessionAttendance.all(sess.id);
    const byUserId = new Map(rows.map((r) => [r.user_id, r]));

    const present = [];
    const late = [];
    const excused = [];
    const absent = [];

    for (const r of rows) {
      const item = {
        id: r.user_id,
        name: r.name,
        email: r.email,
        status: r.status,
        created_at: r.created_at,
      };
      if (r.status === 'late') late.push(item);
      else if (r.status === 'excused') excused.push(item);
      else present.push(item);
    }

    for (const student of enrolled) {
      if (!byUserId.has(student.id)) {
        absent.push({ id: student.id, name: student.name, email: student.email });
      }
    }

    return { present, late, excused, absent };
  }

  router.post('/:id/stop', (req, res) => {
    const sess = loadAuthorizedSession(req, res);
    if (!sess) return;

    const nowIso = new Date(nowFn()).toISOString();
    closeSession.run(nowIso, sess.id);
    return res.json({ session: findSessionWithClass.get(sess.id) });
  });

  router.post('/:id/cancel', (req, res) => {
    const sess = loadAuthorizedSession(req, res);
    if (!sess) return;

    const nowIso = new Date(nowFn()).toISOString();
    cancelSession.run(nowIso, sess.id);
    return res.json({ session: findSessionWithClass.get(sess.id) });
  });

  router.post('/:id/extend', (req, res) => {
    const sess = loadAuthorizedSession(req, res);
    if (!sess) return;

    const minutes = Number(req.body?.minutes);
    if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 240) {
      return res.status(400).json({ error: 'minutes must be between 1 and 240' });
    }

    const baseMs = Math.max(Date.parse(sess.ends_at) || nowFn(), nowFn());
    const nextEndsAt = new Date(baseMs + minutes * 60 * 1000).toISOString();
    extendSession.run(nextEndsAt, sess.id);
    return res.json({ session: findSessionWithClass.get(sess.id) });
  });

  router.get('/:id/report', (req, res) => {
    const sess = loadAuthorizedSession(req, res);
    if (!sess) return;

    const { present, late, excused, absent } = buildSessionReport(sess);
    return res.json({
      session: sess,
      present,
      late,
      excused,
      absent,
    });
  });

  router.get('/:id/report/export', (req, res) => {
    const sess = loadAuthorizedSession(req, res);
    if (!sess) return;

    const { present, late, excused, absent } = buildSessionReport(sess);
    const header = ['session_id', 'starts_at', 'category', 'user_id', 'name', 'email', 'status', 'created_at'];
    const rows = [
      ...present.map((p) => [sess.id, sess.starts_at, 'present', p.id, p.name, p.email, p.status, p.created_at]),
      ...late.map((p) => [sess.id, sess.starts_at, 'late', p.id, p.name, p.email, p.status, p.created_at]),
      ...excused.map((p) => [sess.id, sess.starts_at, 'excused', p.id, p.name, p.email, p.status, p.created_at]),
      ...absent.map((a) => [sess.id, sess.starts_at, 'absent', a.id, a.name, a.email, 'absent', '']),
    ].map((r) => r.map(escapeCsvCell).join(','));

    const csv = [header.join(','), ...rows].join('\n') + '\n';
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="session-${sess.id}-report.csv"`);
    return res.send(csv);
  });

  router.post('/:id/attendance', (req, res) => {
    const sess = loadAuthorizedSession(req, res);
    if (!sess) return;

    const { userId, status, note = '' } = req.body ?? {};
    const parsedUserId = Number(userId);
    if (!Number.isInteger(parsedUserId) || parsedUserId <= 0) {
      return res.status(400).json({ error: 'Valid userId is required' });
    }
    if (typeof status !== 'string' || !VALID_OVERRIDE_STATUSES.has(status)) {
      return res.status(400).json({ error: 'status must be verified, late, or excused' });
    }

    const existing = findAttendanceForSessionUser.get(sess.id, parsedUserId);
    const previousStatus = existing ? existing.status : null;
    const nowIso = new Date(nowFn()).toISOString();
    const sessionDate = new Date(Date.parse(sess.starts_at) + 19800 * 1000).toISOString().slice(0, 10);

    const tx = db.transaction(() => {
      if (existing) {
        updateAttendanceStatus.run(status, existing.id);
      } else {
        insertManualAttendance.run(
          parsedUserId,
          sess.class_id,
          sess.room_id,
          sess.id,
          sessionDate,
          status
        );
      }

      insertAuditEvent.run(
        req.session.user.id,
        'attendance_correction',
        sess.room_id,
        JSON.stringify({
          sessionId: sess.id,
          classId: sess.class_id,
          targetUserId: parsedUserId,
          previousStatus,
          newStatus: status,
          note: typeof note === 'string' ? note.slice(0, 200) : '',
          correctedBy: req.session.user.id,
          timestamp: nowIso,
        })
      );
    });

    tx();
    return res.json({
      ok: true,
      sessionId: sess.id,
      userId: parsedUserId,
      previousStatus,
      status,
    });
  });

  return router;
}
