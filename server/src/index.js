import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createApp } from './app.js';
import { startScheduler } from './lib/scheduler.js';

const config = loadConfig();
const db = openDb(config.dbPath);
const stopScheduler = startScheduler(db, { intervalMs: 30_000 });
const app = createApp({ db, config });

const server = app.listen(config.port, () => {
  console.log(
    `SANeX server listening on http://localhost:${config.port} (env=${config.nodeEnv}, flags=${JSON.stringify(config.flags)})`
  );
});

function shutdown() {
  stopScheduler();
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
