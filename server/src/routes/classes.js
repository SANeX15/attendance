import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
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

  const listStudentClasses = db.prepare(`
    SELECT c.id, c.name, c.teacher_id, c.room_id, r.label AS room_label,
           u.name AS teacher_name, u.email AS teacher_email
    FROM enrollments e
    JOIN classes c ON c.id = e.class_id
    JOIN rooms r ON r.room_id = c.room_id
    JOIN users u ON u.id = c.teacher_id
    WHERE e.user_id = ?
    ORDER BY c.name ASC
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

  const listEnrollments = db.prepare(`
    SELECT u.id, u.email, u.name, u.device_id
    FROM enrollments e
    JOIN users u ON u.id = e.user_id
    WHERE e.class_id = ?
    ORDER BY u.name ASC, u.id ASC
  `);
  const insertEnrollment = db.prepare(
    'INSERT OR IGNORE INTO enrollments (class_id, user_id) VALUES (?, ?)'
  );
  const deleteEnrollment = db.prepare(
    'DELETE FROM enrollments WHERE class_id = ? AND user_id = ?'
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

  router.get('/', requireAuth, (req, res) => {
    const { role, id } = req.session.user;
    if (role === 'admin') {
      return res.json({ classes: listAllClasses.all() });
    }
    if (role === 'teacher') {
      return res.json({ classes: listTeacherClasses.all(id) });
    }
    return res.json({ classes: listStudentClasses.all(id) });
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

  router.delete('/:id', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    deleteClass.run(cls.id);
    return res.json({ ok: true });
  });

  router.get('/:id/enrollments', requireAuth, requireRole('teacher', 'admin'), (req, res) => {
    const cls = loadAuthorizedClass(req, res);
    if (!cls) return;

    return res.json({ students: listEnrollments.all(cls.id) });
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

    insertEnrollment.run(cls.id, student.id);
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

  return router;
}
