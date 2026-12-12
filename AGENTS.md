# agent rules
- Read docs/ first. The firmware docs/newAttendance.ino is the SOURCE OF TRUTH
  for the QR token. Never change the payload format "<12-char-base36>:<ROOM_ID>".
- Stack: Node (Express) + SQLite (better-sqlite3), single server that also
  serves the built PWA. Frontend: Vite + React PWA. No Postgres, no Supabase.
- Token: step=floor(utc/30); msg="<ROOM_ID>:<step>"; key = 32 bytes from the 64-hex ROOM_SECRET; HMAC-SHA256; off = hmac[31] % 24; 8 bytes big-endian with first byte & 0x7F; encode as 12 base-36 chars (0-9A-Z), left-padded. Use BigInt. Accept step-1, step, step+1.
- MVP scope only: login, student scan (select class → location → QR), teacher
  class management, attendance history. Face verification is OUT for now.
- Toggles (geofence, passkeys, face) are startup params/env flags, default off
  where noted. Server must start with a single command.
- Work in small steps. After each step: run it, write a test or curl script,
  report what passed. Don't refactor unrelated files.