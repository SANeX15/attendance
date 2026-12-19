import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieSession from 'cookie-session';
import { createAuthRouter } from './routes/auth.js';
import { createAttendanceRouter } from './routes/attendance.js';
import { createClassesRouter } from './routes/classes.js';
import { createGroupsRouter } from './routes/groups.js';
import { createRoomsRouter } from './routes/rooms.js';
import { createSessionsRouter } from './routes/sessions.js';
import { createUsersRouter } from './routes/users.js';

export function createApp({ db, config, rateLimitOptions, nowFn } = {}) {
  const app = express();

  // Trust first proxy (e.g. ngrok) for req.ip and X-Forwarded-Proto HTTPS cookies
  app.set('trust proxy', 1);

  app.use(express.json());
  app.use(
    cookieSession({
      name: 'sanex_session',
      keys: [config.sessionSecret],
      httpOnly: true,
      sameSite: 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    })
  );

  // Set Secure cookie flag dynamically when behind HTTPS proxy (ngrok)
  app.use((req, _res, next) => {
    if (req.sessionOptions) {
      req.sessionOptions.secure = req.secure;
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      flags: config.flags,
    });
  });

  app.use('/api/auth', createAuthRouter(db, { rateLimitOptions }));
  app.use('/api/attendance', createAttendanceRouter(db, { config, nowFn }));
  app.use('/api/classes', createClassesRouter(db, { nowFn }));
  app.use('/api/groups', createGroupsRouter(db, { nowFn }));
  app.use('/api/rooms', createRoomsRouter(db));
  app.use('/api/sessions', createSessionsRouter(db, { nowFn }));
  app.use('/api/users', createUsersRouter(db));

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  const distDir =
    process.env.WEB_DIST ||
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
  console.log(`Serving web dist from ${distDir}`);
  const indexHtmlPath = path.join(distDir, 'index.html');
  app.use(express.static(distDir));

  app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => {
    if (fs.existsSync(indexHtmlPath)) {
      return res.sendFile(indexHtmlPath);
    }
    return res.status(404).send('Web app not built yet (web/dist/index.html missing)');
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    console.error(err);
    const rawStatus = err?.status ?? err?.statusCode;
    const status =
      Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599 ? rawStatus : 500;
    res.status(status).json({ error: 'Something went wrong' });
  });

  return app;
}
