# SANeX Classroom Attendance System

Offline ESP32 OLED QR display node + Express/SQLite backend + Vite/React PWA.

## Prerequisites
- Node.js 20+ (tested on Node 26)
- `ngrok` (for HTTPS camera/geolocation access on mobile devices)

## Setup & Seed

```bash
cd server
npm install
npm run seed
```

The seed script creates `admin@sanex.local`, `teacher@sanex.local`, `student1@sanex.local`, `student2@sanex.local` (printing generated passwords to the console, or using `SEED_PASSWORD`), plus room `R101` with the secret from `docs/newAttendance.ino` and `NULL` geofence coordinates.

## Development

Run the backend and frontend dev server in separate terminals:

```bash
# Terminal 1: Express API on :3000
cd server
npm run dev

# Terminal 2: Vite dev server on :5173 (proxies /api -> :3000)
cd web
npm install
npm run dev
```

### Feature Flags (Server)
- `ENABLE_GEOFENCE=true` or `--geofence` (default `false`)
- `ENABLE_PASSKEYS=true` or `--passkeys` (default `false`)
- `ENABLE_FACE=true` or `--face` (default `false`)

## Production Build & Running via ngrok

The Express server serves the built PWA from `web/dist` and trusts the first proxy (`trust proxy: 1`) for `Secure` session cookies over HTTPS.

```bash
# 1. Build the PWA
cd web
npm run build

# 2. Start the single server (serves API + web/dist)
cd ../server
SESSION_SECRET=replace-with-long-random-secret npm start

# 3. Expose over HTTPS with ngrok (required for mobile camera & GPS)
ngrok http 3000
```

## Tests & Verification

```bash
# Unit & integration tests
cd server && npm test

# Live token check (compare with ESP32 OLED)
node server/scripts/print-token.js

# End-to-end curl verification against running server
SEED_PASSWORD=<password> ./server/scripts/e2e.sh
```
