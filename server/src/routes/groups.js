import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import {
  EMAIL_REGEX,
  generateRandomPassword,
  parseStudentCsv,
} from '../lib/importUsers.js';
import { hashPassword } from '../utils/password.js';

function validateName(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length < 1 || trimmed.length > 80) return null;
  return trimmed;
}

export function createGroupsRouter(db, { nowFn = () => Date.now() } = {}) {
  const router = Router();
  router.use(requireAuth, requireRole('teacher', 'admin'));

  const listAllGroups = db.prepare(`
    SELECT g.id, g.name, g.owner_id, u.name AS owner_name, u.email AS owner_email, g.created_at,
           (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id = g.id) AS member_count,
           (SELECT COUNT(*) FROM class_groups cg WHERE cg.group_id = g.id) AS class_count
    FROM groups g
    JOIN users u ON u.id = g.owner_id
    ORDER BY g.name ASC, g.id ASC
  `);

  const listOwnedGroups = db.prepare(`
    SELECT g.id, g.name, g.owner_id, u.name AS owner_name, u.email AS owner_email, g.created_at,
           (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id = g.id) AS member_count,
           (SELECT COUNT(*) FROM class_groups cg WHERE cg.group_id = g.id) AS class_count
    FROM groups g
    JOIN users u ON u.id = g.owner_id
    WHERE g.owner_id = ?
    ORDER BY g.name ASC, g.id ASC
  `);

  const findGroupById = db.prepare(`
    SELECT g.id, g.name, g.owner_id, u.name AS owner_name, u.email AS owner_email, g.created_at,
           (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id = g.id) AS member_count,
           (SELECT COUNT(*) FROM class_groups cg WHERE cg.group_id = g.id) AS class_count
    FROM groups g
    JOIN users u ON u.id = g.owner_id
    WHERE g.id = ?
  `);

  const findGroupByOwnerName = db.prepare(
    'SELECT id FROM groups WHERE owner_id = ? AND name = ?'
  );

  const insertGroup = db.prepare(
    'INSERT INTO groups (name, owner_id, created_at) VALUES (?, ?, ?)'
  );

  const updateGroupName = db.prepare('UPDATE groups SET name = ? WHERE id = ?');
  const deleteGroup = db.prepare('DELETE FROM groups WHERE id = ?');
  const countLinkedClasses = db.prepare(
    'SELECT COUNT(*) AS cnt FROM class_groups WHERE group_id = ?'
  );

  const listMembers = db.prepare(`
    SELECT u.id, u.name, u.email, (u.device_id IS NOT NULL) AS device_bound, gm.added_at
    FROM group_members gm
    JOIN users u ON u.id = gm.user_id
    WHERE gm.group_id = ?
    ORDER BY u.name ASC, u.id ASC
  `);

  const findUserByEmail = db.prepare('SELECT id, name, email, role FROM users WHERE email = ?');
  const findUserById = db.prepare('SELECT id, name, email, role FROM users WHERE id = ?');
  const checkMember = db.prepare(
    'SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?'
  );
  const insertMember = db.prepare(
    'INSERT OR IGNORE INTO group_members (group_id, user_id, added_at) VALUES (?, ?, ?)'
  );
  const deleteMember = db.prepare(
    'DELETE FROM group_members WHERE group_id = ? AND user_id = ?'
  );
  const insertStudentUser = db.prepare(`
    INSERT INTO users (name, email, password_hash, role, device_id)
    VALUES (?, ?, ?, 'student', NULL)
  `);

  const insertAuditEvent = db.prepare(`
    INSERT INTO audit_events (user_id, event_type, room_id, details)
    VALUES (?, ?, NULL, ?)
  `);

  function loadAuthorizedGroup(req, res) {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid group id' });
      return null;
    }
    const group = findGroupById.get(id);
    if (!group) {
      res.status(404).json({ error: 'Group not found' });
      return null;
    }
    if (req.session.user.role === 'teacher' && group.owner_id !== req.session.user.id) {
      res.status(403).json({ error: 'Forbidden' });
      return null;
    }
    return group;
  }

  router.get('/', (req, res) => {
    const groups =
      req.session.user.role === 'admin'
        ? listAllGroups.all()
        : listOwnedGroups.all(req.session.user.id);
    return res.json({ groups });
  });

  router.post('/', (req, res) => {
    const name = validateName(req.body?.name);
    if (!name) {
      return res.status(400).json({ error: 'Group name must be 1-80 characters' });
    }

    const ownerId = req.session.user.id;
    if (findGroupByOwnerName.get(ownerId, name)) {
      return res.status(409).json({ error: 'A group with that name already exists' });
    }

    const nowIso = new Date(nowFn()).toISOString();
    const info = insertGroup.run(name, ownerId, nowIso);
    const groupId = Number(info.lastInsertRowid);

    insertAuditEvent.run(
      ownerId,
      'group_created',
      JSON.stringify({ groupId, name, ownerId, timestamp: nowIso })
    );

    return res.status(201).json({ group: findGroupById.get(groupId) });
  });

  router.patch('/:id', (req, res) => {
    const group = loadAuthorizedGroup(req, res);
    if (!group) return;

    const name = validateName(req.body?.name);
    if (!name) {
      return res.status(400).json({ error: 'Group name must be 1-80 characters' });
    }

    const conflict = findGroupByOwnerName.get(group.owner_id, name);
    if (conflict && conflict.id !== group.id) {
      return res.status(409).json({ error: 'A group with that name already exists' });
    }

    updateGroupName.run(name, group.id);
    return res.json({ group: findGroupById.get(group.id) });
  });

  router.get('/:id/delete-preview', (req, res) => {
    const group = loadAuthorizedGroup(req, res);
    if (!group) return;

    const affectedClasses = countLinkedClasses.get(group.id)?.cnt ?? 0;
    return res.json({ affectedClasses, memberCount: group.member_count });
  });

  router.delete('/:id', (req, res) => {
    const group = loadAuthorizedGroup(req, res);
    if (!group) return;

    const affectedClasses = countLinkedClasses.get(group.id)?.cnt ?? 0;
    const nowIso = new Date(nowFn()).toISOString();

    const tx = db.transaction(() => {
      deleteGroup.run(group.id);
      insertAuditEvent.run(
        req.session.user.id,
        'group_deleted',
        JSON.stringify({
          groupId: group.id,
          name: group.name,
          deletedBy: req.session.user.id,
          affectedClasses,
          timestamp: nowIso,
        })
      );
    });
    tx();

    return res.json({ ok: true, affectedClasses });
  });

  router.get('/:id/members', (req, res) => {
    const group = loadAuthorizedGroup(req, res);
    if (!group) return;

    const members = listMembers.all(group.id).map((m) => ({
      id: m.id,
      name: m.name,
      email: m.email,
      device_bound: Boolean(m.device_bound),
      added_at: m.added_at,
    }));
    return res.json({ members });
  });

  router.post('/:id/members', (req, res) => {
    const group = loadAuthorizedGroup(req, res);
    if (!group) return;

    const rawEmail = req.body?.email;
    if (typeof rawEmail !== 'string' || !EMAIL_REGEX.test(rawEmail.trim().toLowerCase())) {
      return res.status(400).json({ error: 'Valid student email is required' });
    }
    const email = rawEmail.trim().toLowerCase();
    const user = findUserByEmail.get(email);
    if (!user) {
      return res.status(404).json({ error: 'Student not found' });
    }
    if (user.role !== 'student') {
      return res.status(400).json({ error: 'Only student accounts can be added to a group' });
    }

    const nowIso = new Date(nowFn()).toISOString();
    const info = insertMember.run(group.id, user.id, nowIso);
    if (info.changes > 0) {
      insertAuditEvent.run(
        req.session.user.id,
        'member_added',
        JSON.stringify({
          groupId: group.id,
          userId: user.id,
          addedBy: req.session.user.id,
          timestamp: nowIso,
        })
      );
    }

    return res.status(201).json({
      ok: true,
      member: { id: user.id, name: user.name, email: user.email, added_at: nowIso },
    });
  });

  router.delete('/:id/members/:userId', (req, res) => {
    const group = loadAuthorizedGroup(req, res);
    if (!group) return;

    const userId = Number(req.params.userId);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: 'Invalid userId' });
    }

    const user = findUserById.get(userId);
    const info = deleteMember.run(group.id, userId);
    if (info.changes > 0) {
      insertAuditEvent.run(
        req.session.user.id,
        'member_removed',
        JSON.stringify({
          groupId: group.id,
          userId,
          removedBy: req.session.user.id,
          timestamp: new Date(nowFn()).toISOString(),
        })
      );
    }

    return res.json({ ok: true, existed: Boolean(user && info.changes > 0) });
  });

  router.post('/:id/import', (req, res) => {
    const group = loadAuthorizedGroup(req, res);
    if (!group) return;

    const parsed = parseStudentCsv(req.body?.csv);
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error });
    }

    const nowIso = new Date(nowFn()).toISOString();
    const added = [];
    const created = [];
    const skipped = [...parsed.skipped];
    const seenEmails = new Set();

    const tx = db.transaction(() => {
      for (const row of parsed.rows) {
        if (seenEmails.has(row.email)) {
          skipped.push({ line: row.line, row: row.raw, reason: 'Duplicate in CSV' });
          continue;
        }
        seenEmails.add(row.email);

        let user = findUserByEmail.get(row.email);
        if (user) {
          if (user.role !== 'student') {
            skipped.push({
              line: row.line,
              row: row.raw,
              reason: `Skipped staff account (${user.role})`,
            });
            continue;
          }
          if (checkMember.get(group.id, user.id)) {
            skipped.push({ line: row.line, row: row.raw, reason: 'Already in group' });
            continue;
          }
          insertMember.run(group.id, user.id, nowIso);
          added.push({ id: user.id, name: user.name, email: user.email });
          insertAuditEvent.run(
            req.session.user.id,
            'member_added',
            JSON.stringify({
              groupId: group.id,
              userId: user.id,
              addedBy: req.session.user.id,
              source: 'csv_import',
              timestamp: nowIso,
            })
          );
        } else {
          const password = generateRandomPassword();
          const info = insertStudentUser.run(row.name, row.email, hashPassword(password));
          const newUserId = Number(info.lastInsertRowid);
          insertMember.run(group.id, newUserId, nowIso);
          created.push({ id: newUserId, name: row.name, email: row.email, password });
          insertAuditEvent.run(
            req.session.user.id,
            'member_added',
            JSON.stringify({
              groupId: group.id,
              userId: newUserId,
              addedBy: req.session.user.id,
              source: 'csv_import_created',
              timestamp: nowIso,
            })
          );
        }
      }
    });

    tx();
    return res.status(201).json({ created, added, skipped });
  });

  return router;
}
