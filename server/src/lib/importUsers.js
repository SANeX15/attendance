import crypto from 'node:crypto';
import { hashPassword } from '../utils/password.js';

export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const MAX_IMPORT_ROWS = 500;

export function generateRandomPassword() {
  return crypto.randomBytes(9).toString('base64url');
}

export function parseCsvLine(line) {
  const cells = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

/**
 * Parse CSV text lines of "name,email" (optional header row).
 * Returns { ok: false, error } if over MAX_IMPORT_ROWS, else { ok: true, rows, skipped }.
 */
export function parseStudentCsv(csvText) {
  if (typeof csvText !== 'string' || !csvText.trim()) {
    return { ok: false, error: 'CSV text is required' };
  }

  const lines = csvText.split(/\r?\n/);
  const rows = [];
  const skipped = [];

  let dataRowCount = 0;
  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx].trim();
    if (!raw) continue;

    const cells = parseCsvLine(raw);
    if (
      idx === 0 &&
      cells.length >= 2 &&
      cells[0].toLowerCase() === 'name' &&
      cells[1].toLowerCase() === 'email'
    ) {
      continue;
    }

    dataRowCount += 1;
    if (dataRowCount > MAX_IMPORT_ROWS) {
      return { ok: false, error: `Maximum ${MAX_IMPORT_ROWS} rows allowed per import` };
    }

    if (cells.length < 2) {
      skipped.push({ line: idx + 1, row: raw, reason: 'Expected name,email' });
      continue;
    }

    const name = cells[0].trim();
    const email = cells[1].trim().toLowerCase();
    if (!name || name.length > 80 || !EMAIL_REGEX.test(email)) {
      skipped.push({ line: idx + 1, row: raw, reason: 'Invalid name or email' });
      continue;
    }

    rows.push({ line: idx + 1, raw, name, email });
  }

  return { ok: true, rows, skipped };
}

/**
 * Import students for POST /api/users/import.
 * Creates new student users with random passwords; skips duplicates and invalid rows.
 */
export function importUsersFromCsv(db, csvText) {
  const parsed = parseStudentCsv(csvText);
  if (!parsed.ok) return parsed;

  const findUserByEmail = db.prepare('SELECT id FROM users WHERE email = ?');
  const insertUser = db.prepare(`
    INSERT INTO users (name, email, password_hash, role, device_id)
    VALUES (?, ?, ?, 'student', NULL)
  `);

  const created = [];
  const skipped = [...parsed.skipped];

  const tx = db.transaction(() => {
    for (const row of parsed.rows) {
      if (findUserByEmail.get(row.email)) {
        skipped.push({ line: row.line, row: row.raw, reason: 'Duplicate email' });
        continue;
      }
      const password = generateRandomPassword();
      const info = insertUser.run(row.name, row.email, hashPassword(password));
      created.push({ id: Number(info.lastInsertRowid), name: row.name, email: row.email, password });
    }
  });

  tx();
  return { ok: true, created, skipped };
}
