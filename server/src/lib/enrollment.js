function toMs(ts) {
  if (!ts) return NaN;
  if (typeof ts === 'number') return ts;
  const str = String(ts);
  // Handle SQLite "YYYY-MM-DD HH:MM:SS" format as UTC
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(str)
    ? str.replace(' ', 'T') + (str.endsWith('Z') ? '' : 'Z')
    : str;
  return Date.parse(normalized);
}

/**
 * Returns true if the student is enrolled in the class either directly
 * or through any group linked to the class.
 */
export function isEnrolled(db, userId, classId) {
  const row = db
    .prepare(
      `
      SELECT 1 AS ok FROM enrollments WHERE class_id = ? AND user_id = ?
      UNION
      SELECT 1 AS ok
      FROM class_groups cg
      JOIN group_members gm ON gm.group_id = cg.group_id
      WHERE cg.class_id = ? AND gm.user_id = ?
      LIMIT 1
      `
    )
    .get(classId, userId, classId, userId);
  return Boolean(row);
}

/**
 * Returns all students enrolled in a class (direct UNION linked-group members),
 * deduplicated per user_id, with:
 * - id, name, email, device_id
 * - sources: array of "direct" and/or linked group names
 * - effective_joined_at: earliest of direct created_at and max(added_at, linked_at) per linked group
 */
export function getEnrolledStudents(db, classId) {
  const directRows = db
    .prepare(
      `
      SELECT u.id, u.name, u.email, u.device_id, e.created_at AS joined_at
      FROM enrollments e
      JOIN users u ON u.id = e.user_id
      WHERE e.class_id = ?
      `
    )
    .all(classId);

  const groupRows = db
    .prepare(
      `
      SELECT u.id, u.name, u.email, u.device_id, g.id AS group_id, g.name AS group_name,
             gm.added_at, cg.linked_at
      FROM class_groups cg
      JOIN groups g ON g.id = cg.group_id
      JOIN group_members gm ON gm.group_id = cg.group_id
      JOIN users u ON u.id = gm.user_id
      WHERE cg.class_id = ?
      ORDER BY g.name ASC
      `
    )
    .all(classId);

  const map = new Map();

  function upsert(user, sourceLabel, candidateIso) {
    const candidateMs = toMs(candidateIso);
    let entry = map.get(user.id);
    if (!entry) {
      entry = {
        id: user.id,
        name: user.name,
        email: user.email,
        device_id: user.device_id,
        sources: [],
        effective_joined_at: candidateIso || null,
        _effectiveMs: Number.isFinite(candidateMs) ? candidateMs : Infinity,
      };
      map.set(user.id, entry);
    }
    if (!entry.sources.includes(sourceLabel)) {
      entry.sources.push(sourceLabel);
    }
    if (Number.isFinite(candidateMs) && candidateMs < entry._effectiveMs) {
      entry._effectiveMs = candidateMs;
      entry.effective_joined_at = candidateIso;
    }
  }

  for (const r of directRows) {
    upsert(r, 'direct', r.joined_at);
  }

  for (const r of groupRows) {
    const addedMs = toMs(r.added_at);
    const linkedMs = toMs(r.linked_at);
    let effectiveForGroup = r.added_at || r.linked_at;
    if (Number.isFinite(addedMs) && Number.isFinite(linkedMs)) {
      effectiveForGroup = addedMs >= linkedMs ? r.added_at : r.linked_at;
    }
    upsert(r, r.group_name, effectiveForGroup);
  }

  return Array.from(map.values())
    .map(({ _effectiveMs, ...rest }) => rest)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

/**
 * Returns all classes a student is enrolled in (direct UNION linked groups), deduplicated.
 */
export function getClassesForStudent(db, userId) {
  return db
    .prepare(
      `
      SELECT DISTINCT c.id, c.name, c.teacher_id, c.room_id, r.label AS room_label,
                      u.name AS teacher_name, u.email AS teacher_email
      FROM classes c
      JOIN rooms r ON r.room_id = c.room_id
      JOIN users u ON u.id = c.teacher_id
      WHERE c.id IN (
        SELECT e.class_id FROM enrollments e WHERE e.user_id = ?
        UNION
        SELECT cg.class_id
        FROM class_groups cg
        JOIN group_members gm ON gm.group_id = cg.group_id
        WHERE gm.user_id = ?
      )
      ORDER BY c.name ASC, c.id ASC
      `
    )
    .all(userId, userId);
}

export { toMs as parseTimestampMs };
