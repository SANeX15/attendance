import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import {
  getClassesForStudent,
  getEnrolledStudents,
  parseTimestampMs,
} from '../lib/enrollment.js';
import { getIstDateString } from '../utils/time.js';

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

export function createClassesRouter(db, { nowFn = () => Date.now() } = {}) {
  const router = Router();

  const findClassById = db.prepare(`
    SELECT c.id, c.name, c.teacher_id, c.room_id, r.label AS room_label,
           u.name AS teacher_name, u.email AS teacher_email
    FROM classes c
    JOIN rooms r ON r.room_id = c.room_id
    JOIN users u ON u.id = c.teacher_id
    WHERE c.id = ?
  `);

  const listAllClasses = db.prepare(`
    SELECT c.id, c.name, c.teacher_id, c.room_id, r.label AS room_label,
           u.name AS teacher_name, u.email AS teacher_email
    FROM classes c
    JOIN rooms r ON r.room_id = c.room_id
    JOIN users u ON u.id = c.teacher_id
    ORDER BY c.id DESC
  `);

  const listTeacherClasses = db.prepare(`
    SELECT c.id, c.name, c.teacher_id, c.room_id, r.label AS room_label,
           u.name AS teacher_name, u.email AS teacher_email
    FROM classes c
    JOIN rooms r ON r.room_id = c.room_id
    JOIN users u ON u.id = c.teacher_id
    WHERE c.teacher_id = ?
    ORDER BY c.id DESC
  `);

  const findRoomExists = db.prepare('SELECT room_id FROM rooms WHERE room_id = ?');
  const findUserById = db.prepare('SELECT id, email, name, role FROM users WHERE id = ?');
  const findUserByEmail = db.prepare('SELECT id, email, name, role FROM users WHERE email = ?');

  const insertClass = db.prepare(
    'INSERT INTO classes (name, teacher_id, room_id) VALUES (?, ?, ?)'
  );
  const updateClass = db.prepare(
    'UPDATE classes SET name = ?, teacher_id = ?, room_id = ? WHERE id = ?'
  );
  const deleteClass = db.prepare('DELETE FROM classes WHERE id = ?');
  const deleteClassAttendance = db.prepare('DELETE FROM attendance WHERE class_id = ?');
  const deleteClassSessions = db.prepare('DELETE FROM sessions WHERE class_id = ?');
  const deleteClassSchedules = db.prepare('DELETE FROM class_schedules WHERE class_id = ?');
  const deleteClassGroups = db.prepare('DELETE FROM class_groups WHERE class_id = ?');
  const deleteClassEnrollments = db.prepare('DELETE FROM enrollments WHERE class_id = ?');
  const findOpenSessionForClass = db.prepare(`
    SELECT s.id, s.starts_at, s.ends_at, s.status, s.late_after_min, s.source,
           (SELECT COUNT(*) FROM attendance a WHERE a.session_id = s.id) AS marked_count
    FROM sessions s
    WHERE s.class_id = ? AND s.status = 'open' AND s.ends_at > ?
    ORDER BY s.id DESC
    LIMIT 1
  `);
  const insertSession = db.prepare(`
    INSERT INTO sessions (
      class_id, room_id, starts_at, ends_at, status, opened_by, opened_at, closed_at, late_after_min, source
    ) VALUES (?, ?, ?, ?, 'open', ?, ?, NULL, ?, 'manual')
  `);
  const findSessionById = db.prepare(`
    SELECT s.*,
           (SELECT COUNT(*) FROM attendance a WHERE a.session_id = s.id) AS marked_count
    FROM sessions s
    WHERE s.id = ?
  `);
  const listClassSessions = db.prepare(`
    SELECT s.*,
           (SELECT COUNT(*) FROM attendance a WHERE a.session_id = s.id) AS marked_count
    FROM sessions s
    WHERE s.class_id = ?
    ORDER BY s.starts_at DESC, s.id DESC
  `);
  const listClassSchedules = db.prepare(`
    SELECT id, class_id, weekday, start_time, end_time
    FROM class_schedules
    WHERE class_id = ?
    ORDER BY weekday ASC, start_time ASC
  `);
  const insertClassSchedule = db.prepare(`
    INSERT INTO class_schedules (class_id, weekday, start_time, end_time)
    VALUES (?, ?, ?, ?)
  `);
  const deleteClassSchedule = db.prepare(`
    DELETE FROM class_schedules WHERE id = ? AND class_id = ?
  `);
  const countClassAttendance = db.prepare(
    'SELECT COUNT(*) AS cnt FROM attendance WHERE class_id = ?'
  );
  const insertAuditEvent = db.prepare(`
    INSERT INTO audit_events (user_id, event_type, room_id, details)
    VALUES (?, ?, ?, ?)
  `);

  const insertEnrollment = db.prepare(
    'INSERT OR IGNORE INTO enrollments (class_id, user_id, created_at) VALUES (?, ?, ?)'
  );
  const deleteEnrollment = db.prepare(
    'DELETE FROM enrollments WHERE class_id = ? AND user_id = ?'
  );

  const findGroupById = db.prepare('SELECT id, name, owner_id FROM groups WHERE id = ?');
  const listClassGroups = db.prepare(`
    SELECT g.id, g.name, g.owner_id, cg.linked_at,
           (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id = g.id) AS member_count
    FROM class_groups cg
    JOIN groups g ON g.id = cg.group_id
    WHERE cg.class_id = ?
    ORDER BY g.name ASC, g.id ASC
  `);
  const insertClassGroup = db.prepare(
    'INSERT OR IGNORE INTO class_groups (class_id, group_id, linked_at) VALUES (?, ?, ?)'
  );
  const deleteClassGroup = db.prepare(
    'DELETE FROM class_groups WHERE class_id = ? AND group_id = ?'
  );

  const listClassAttendanceBySession = db.prepare(`
    SELECT a.id, a.user_id, u.email, u.name, a.class_id, a.room_id, a.session,
           a.status, a.qr_step, a.lat, a.lng, a.accuracy, a.created_at
    FROM attendance a
    JOIN users u ON u.id = a.user_id
    WHERE a.class_id = ? AND a.session = ?
    ORDER BY a.created_at DESC, a.id DESC
  `);

  const listAllClassAttendance = db.prepare(`
    SELECT a.id, a.user_id, u.email, u.name, a.class_id, a.room_id, a.session,
           a.status, a.qr_step, a.lat, a.lng, a.accuracy, a.created_at
    FROM attendance a
    JOIN users u ON u.id = a.user_id
    WHERE a.class_id = ?
    ORDER BY a.session DESC, a.created_at DESC, a.id DESC
  `);

  function loadAuthorizedClass(req, res) {
    const classId = Number(req.params.id);
    if (!Number.isInteger(classId) || classId <= 0) {
      res.status(400).json({ error: 'Invalid class id' });
      return null;
    }
    const cls = findClassById.get(classId);
    if (!cls) {
      res.status(404).json({ error: 'Class not found' });
      return null;
    }
    if (req.session.user.role === 'teacher' && cls.teacher_id !== req.session.user.id) {
      res.status(403).json({ error: 'Forbidden' });
      return null;
    }
    return cls;
  }

  function attachActiveSession(classes) {
    const nowIso = new Date(nowFn()).toISOString();
    return classes.map((c) => ({
      ...c,
      active_session: findOpenSessionForClass.get(c.id, nowIso) || null,
    }));
  }

  router.get('/', requireAuth, (req, res) => {
    const { role, id } = req.session.user;
    if (role === 'admin') {
      return res.json({ classes: attachActiveSession(listAllClasses.all()) });
    }
    if (role === 'teacher') {
      return res.json({ classes: attachActiveSession(listTeacherClasses.all(id)) });
    }
    return res.json({ classes: attachActiveSession(getClassesForStudent(db, id)) });
  });

  router.post('/', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const { name, roomId, teacherId } = req.body ?? {};
    if (typeof name !== 'string' || !name.trim() || typeof roomId !== 'string' || !roomId.trim()) {
      return res.status(400).json({ error: 'name and roomId are required' });
    }

    const room = findRoomExists.get(roomId.trim());
    if (!room) {
      return res.status(400).json({ error: 'Unknown roomId' });
    }

    let resolvedTeacherId = req.session.user.id;
    if (req.session.user.role === 'admin' && teacherId !== undefined) {
      const parsedTeacherId = Number(teacherId);
      const teacher = Number.isInteger(parsedTeacherId) ? findUserById.get(parsedTeacherId) : null;
      if (!teacher || !['teacher', 'admin'].includes(teacher.role)) {
        return res.status(400).json({ error: 'Invalid teacherId' });
      }
      resolvedTeacherId = teacher.id;
    }

    const info = insertClass.run(name.trim(), resolvedTeacherId, room.room_id);
    const created = findClassById.get(info.lastInsertRowid);
    return res.status(201).json({ class: created });
  });

  router.patch('/:id', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    const { name, roomId, teacherId } = req.body ?? {};
    const nextName = typeof name === 'string' && name.trim() ? name.trim() : cls.name;
    let nextRoomId = cls.room_id;

    if (roomId !== undefined) {
      if (typeof roomId !== 'string' || !roomId.trim()) {
        return res.status(400).json({ error: 'Invalid roomId' });
      }
      const room = findRoomExists.get(roomId.trim());
      if (!room) {
        return res.status(400).json({ error: 'Unknown roomId' });
      }
      nextRoomId = room.room_id;
    }

    let nextTeacherId = cls.teacher_id;
    if (req.session.user.role === 'admin' && teacherId !== undefined) {
      const parsedTeacherId = Number(teacherId);
      const teacher = Number.isInteger(parsedTeacherId) ? findUserById.get(parsedTeacherId) : null;
      if (!teacher || !['teacher', 'admin'].includes(teacher.role)) {
        return res.status(400).json({ error: 'Invalid teacherId' });
      }
      nextTeacherId = teacher.id;
    }

    updateClass.run(nextName, nextTeacherId, nextRoomId, cls.id);
    return res.json({ class: findClassById.get(cls.id) });
  });

  router.get('/:id/delete-preview', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    const enrollments = getEnrolledStudents(db, cls.id).length;
    const attendanceRecords = countClassAttendance.get(cls.id)?.cnt ?? 0;
    return res.json({ enrollments, attendanceRecords });
  });

  const deleteClassTx = db.transaction((cls, actorUserId) => {
    const attInfo = deleteClassAttendance.run(cls.id);
    deleteClassSessions.run(cls.id);
    deleteClassSchedules.run(cls.id);
    deleteClassGroups.run(cls.id);
    deleteClassEnrollments.run(cls.id);
    deleteClass.run(cls.id);
    insertAuditEvent.run(
      actorUserId,
      'class_deleted',
      cls.room_id,
      JSON.stringify({
        classId: cls.id,
        className: cls.name,
        deletedBy: actorUserId,
        attendanceRemoved: attInfo.changes,
      })
    );
    return attInfo.changes;
  });

  router.delete('/:id', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    const attendanceRemoved = deleteClassTx(cls, req.session.user.id);
    return res.json({ ok: true, deleted: { classId: cls.id, attendanceRemoved } });
  });

  router.get('/:id/enrollments', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    const students = getEnrolledStudents(db, cls.id).map((s) => ({
      id: s.id,
      name: s.name,
      email: s.email,
      device_bound: Boolean(s.device_id),
      sources: s.sources,
      source: s.sources.join(', '),
      effective_joined_at: s.effective_joined_at,
    }));
    return res.json({ students });
  });

  router.post('/:id/enrollments', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    const { userId, email } = req.body ?? {};
    let student = null;
    if (userId !== undefined) {
      const parsedUserId = Number(userId);
      if (Number.isInteger(parsedUserId) && parsedUserId > 0) {
        student = findUserById.get(parsedUserId);
      }
    } else if (typeof email === 'string' && email.trim()) {
      student = findUserByEmail.get(email.trim().toLowerCase());
    }

    if (!student || student.role !== 'student') {
      return res.status(400).json({ error: 'Valid student userId or email is required' });
    }

    insertEnrollment.run(cls.id, student.id, new Date(nowFn()).toISOString());
    return res.status(201).json({ ok: true, classId: cls.id, userId: student.id });
  });

  router.delete('/:id/enrollments/:userId', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    const userId = Number(req.params.userId);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: 'Invalid userId' });
    }

    deleteEnrollment.run(cls.id, userId);
    return res.json({ ok: true });
  });

  router.get('/:id/groups', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    const enrolled = getEnrolledStudents(db, cls.id);
    const groups = listClassGroups.all(cls.id).map((g) => {
      // Count students who are ONLY enrolled via this specific group
      const exclusiveCount = enrolled.filter(
        (s) => s.sources.length === 1 && s.sources[0] === g.name
      ).length;
      return {
        ...g,
        exclusive_count: exclusiveCount,
      };
    });
    return res.json({ groups });
  });

  router.post('/:id/groups', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    const groupId = Number(req.body?.groupId);
    if (!Number.isInteger(groupId) || groupId <= 0) {
      return res.status(400).json({ error: 'Valid groupId is required' });
    }

    const group = findGroupById.get(groupId);
    if (!group) {
      return res.status(404).json({ error: 'Group not found' });
    }
    if (req.session.user.role === 'teacher' && group.owner_id !== req.session.user.id) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const nowIso = new Date(nowFn()).toISOString();
    const info = insertClassGroup.run(cls.id, group.id, nowIso);
    if (info.changes > 0) {
      insertAuditEvent.run(
        req.session.user.id,
        'group_linked',
        cls.room_id,
        JSON.stringify({
          classId: cls.id,
          groupId: group.id,
          linkedBy: req.session.user.id,
          timestamp: nowIso,
        })
      );
    }

    return res.status(201).json({ ok: true, classId: cls.id, groupId: group.id });
  });

  router.delete('/:id/groups/:groupId', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    const groupId = Number(req.params.groupId);
    if (!Number.isInteger(groupId) || groupId <= 0) {
      return res.status(400).json({ error: 'Invalid groupId' });
    }

    const group = findGroupById.get(groupId);
    if (group && req.session.user.role === 'teacher' && group.owner_id !== req.session.user.id) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const info = deleteClassGroup.run(cls.id, groupId);
    if (info.changes > 0) {
      insertAuditEvent.run(
        req.session.user.id,
        'group_unlinked',
        cls.room_id,
        JSON.stringify({
          classId: cls.id,
          groupId,
          unlinkedBy: req.session.user.id,
          timestamp: new Date(nowFn()).toISOString(),
        })
      );
    }

    return res.json({ ok: true });
  });

  router.get('/:id/attendance', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    const session =
      typeof req.query.session === 'string' && req.query.session.trim()
        ? req.query.session.trim()
        : getIstDateString(nowFn());

    const records = listClassAttendanceBySession.all(cls.id, session);
    return res.json({ classId: cls.id, session, records });
  });

  router.get('/:id/attendance/export', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    const session =
      typeof req.query.session === 'string' && req.query.session.trim()
        ? req.query.session.trim()
        : null;

    const records = session
      ? listClassAttendanceBySession.all(cls.id, session)
      : listAllClassAttendance.all(cls.id);

    const header = ['id', 'session', 'user_id', 'email', 'name', 'room_id', 'status', 'qr_step', 'lat', 'lng', 'accuracy', 'created_at'];
    const rows = records.map((r) =>
      [r.id, r.session, r.user_id, r.email, r.name, r.room_id, r.status, r.qr_step, r.lat, r.lng, r.accuracy, r.created_at]
        .map(escapeCsvCell)
        .join(',')
    );
    const csv = [header.join(','), ...rows].join('\n') + '\n';

    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="attendance-class-${cls.id}.csv"`);
    return res.send(csv);
  });

  router.get('/:id/sessions', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    return res.json({ sessions: listClassSessions.all(cls.id) });
  });

  router.post('/:id/sessions/start', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    const rawDuration = req.body?.duration;
    const durationMin = rawDuration !== undefined ? Number(rawDuration) : 60;
    if (!Number.isFinite(durationMin) || durationMin < 1 || durationMin > 480) {
      return res.status(400).json({ error: 'duration must be between 1 and 480 minutes' });
    }

    const rawLate = req.body?.late_after_min ?? req.body?.lateAfterMin;
    const lateAfterMin = rawLate !== undefined ? Number(rawLate) : 10;
    if (!Number.isFinite(lateAfterMin) || lateAfterMin < 0 || lateAfterMin > durationMin) {
      return res.status(400).json({ error: 'late_after_min must be between 0 and duration' });
    }

    const nowMs = nowFn();
    const startsAt = new Date(nowMs).toISOString();
    const endsAt = new Date(nowMs + durationMin * 60_000).toISOString();

    const info = insertSession.run(
      cls.id,
      cls.room_id,
      startsAt,
      endsAt,
      req.session.user.id,
      startsAt,
      Math.round(lateAfterMin)
    );

    return res.status(201).json({ session: findSessionById.get(info.lastInsertRowid) });
  });

  const HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

  router.get('/:id/schedules', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    return res.json({ schedules: listClassSchedules.all(cls.id) });
  });

  router.post('/:id/schedules', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    const { weekday, start_time, end_time } = req.body ?? {};
    const wd = Number(weekday);
    if (!Number.isInteger(wd) || wd < 0 || wd > 6) {
      return res.status(400).json({ error: 'weekday must be an integer 0-6' });
    }
    if (
      typeof start_time !== 'string' ||
      !HHMM_REGEX.test(start_time) ||
      typeof end_time !== 'string' ||
      !HHMM_REGEX.test(end_time) ||
      end_time <= start_time
    ) {
      return res.status(400).json({ error: 'start_time and end_time must be HH:MM with end > start' });
    }

    const info = insertClassSchedule.run(cls.id, wd, start_time, end_time);
    return res.status(201).json({
      schedule: { id: Number(info.lastInsertRowid), class_id: cls.id, weekday: wd, start_time, end_time },
    });
  });

  router.delete('/:id/schedules/:scheduleId', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    const scheduleId = Number(req.params.scheduleId);
    if (!Number.isInteger(scheduleId) || scheduleId <= 0) {
      return res.status(400).json({ error: 'Invalid schedule id' });
    }

    deleteClassSchedule.run(scheduleId, cls.id);
    return res.json({ ok: true });
  });

  const listClassSessionsForSummary = db.prepare(`
    SELECT id, starts_at
    FROM sessions
    WHERE class_id = ? AND status != 'cancelled'
    ORDER BY starts_at ASC, id ASC
  `);

  const listAttendedSessionsForClass = db.prepare(`
    SELECT DISTINCT user_id, session_id
    FROM attendance
    WHERE class_id = ? AND session_id IS NOT NULL AND status IN ('verified', 'late', 'excused')
  `);

  function buildClassReport(classId, session) {
    const enrolled = getEnrolledStudents(db, classId);
    const presentRows = listClassAttendanceBySession.all(classId, session);
    const presentIds = new Set(presentRows.map((r) => r.user_id));
    const present = presentRows.map((r) => ({
      id: r.user_id,
      name: r.name,
      email: r.email,
      status: r.status,
      created_at: r.created_at,
    }));
    const absent = enrolled
      .filter((s) => !presentIds.has(s.id))
      .map((s) => ({
        id: s.id,
        name: s.name,
        email: s.email,
      }));
    return { present, absent };
  }

  function buildClassSummary(classId) {
    const enrolled = getEnrolledStudents(db, classId);
    const allSessions = listClassSessionsForSummary.all(classId);
    const attendedRows = listAttendedSessionsForClass.all(classId);
    const attendedByUser = new Map();
    for (const row of attendedRows) {
      if (!attendedByUser.has(row.user_id)) attendedByUser.set(row.user_id, new Set());
      attendedByUser.get(row.user_id).add(row.session_id);
    }

    const totalSessions = allSessions.length;
    const students = enrolled.map((s) => {
      const joinedMs = parseTimestampMs(s.effective_joined_at);
      const eligible = Number.isFinite(joinedMs)
        ? allSessions.filter((sess) => parseTimestampMs(sess.starts_at) >= joinedMs)
        : allSessions;
      const userSet = attendedByUser.get(s.id);
      const attended = userSet ? eligible.filter((sess) => userSet.has(sess.id)).length : 0;
      const denom = eligible.length;
      return {
        id: s.id,
        name: s.name,
        email: s.email,
        sources: s.sources,
        attended,
        totalSessions: denom,
        percentage: denom === 0 ? 0 : Math.round((attended / denom) * 1000) / 10,
      };
    });
    return { totalSessions, students };
  }

  router.get('/:id/report', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    const session =
      typeof req.query.session === 'string' && req.query.session.trim()
        ? req.query.session.trim()
        : getIstDateString(nowFn());

    const { present, absent } = buildClassReport(cls.id, session);
    return res.json({ classId: cls.id, session, present, absent });
  });

  router.get('/:id/report/export', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    const session =
      typeof req.query.session === 'string' && req.query.session.trim()
        ? req.query.session.trim()
        : getIstDateString(nowFn());

    const { present, absent } = buildClassReport(cls.id, session);
    const header = ['session', 'attendance', 'user_id', 'name', 'email', 'status', 'created_at'];
    const rows = [
      ...present.map((p) =>
        [session, 'present', p.id, p.name, p.email, p.status, p.created_at]
          .map(escapeCsvCell)
          .join(',')
      ),
      ...absent.map((a) =>
        [session, 'absent', a.id, a.name, a.email, 'absent', ''].map(escapeCsvCell).join(',')
      ),
    ];
    const csv = [header.join(','), ...rows].join('\n') + '\n';

    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set(
      'Content-Disposition',
      `attachment; filename="report-class-${cls.id}-${session}.csv"`
    );
    return res.send(csv);
  });

  router.get('/:id/summary', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    const { totalSessions, students } = buildClassSummary(cls.id);
    return res.json({ classId: cls.id, totalSessions, students });
  });

  router.get('/:id/summary/export', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    const { students } = buildClassSummary(cls.id);
    const header = ['user_id', 'name', 'email', 'attended', 'total_sessions', 'percentage'];
    const rows = students.map((s) =>
      [s.id, s.name, s.email, s.attended, s.totalSessions, s.percentage]
        .map(escapeCsvCell)
        .join(',')
    );
    const csv = [header.join(','), ...rows].join('\n') + '\n';

    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="summary-class-${cls.id}.csv"`);
    return res.send(csv);
  });

  return router;
}
