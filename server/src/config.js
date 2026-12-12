import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(__dirname, '../..');

function parseBoolFlag(flagName, envName, argv = process.argv.slice(2)) {
  if (argv.includes(`--${flagName}`)) return true;
  if (argv.includes(`--no-${flagName}`)) return false;
  const val = process.env[envName];
  if (val === undefined) return false;
  return val === '1' || val.toLowerCase() === 'true';
}

export function loadConfig(argv = process.argv.slice(2)) {
  const nodeEnv = process.env.NODE_ENV || 'development';
  const isDev = nodeEnv === 'development' || nodeEnv === 'test';

  const sessionSecret = process.env.SESSION_SECRET;
  if (!sessionSecret && !isDev) {
    throw new Error('SESSION_SECRET environment variable must be set outside development/test');
  }

  return {
    nodeEnv,
    isDev,
    port: Number(process.env.PORT) || 3000,
    dbPath: process.env.DB_PATH || path.join(serverRoot, 'data', 'sanex.db'),
    sessionSecret: sessionSecret || 'dev-only-insecure-session-secret-change-me',
    webDistDir: path.resolve(serverRoot, '../web/dist'),
    flags: {
      geofence: parseBoolFlag('geofence', 'ENABLE_GEOFENCE', argv),
      passkeys: parseBoolFlag('passkeys', 'ENABLE_PASSKEYS', argv),
      face: parseBoolFlag('face', 'ENABLE_FACE', argv),
    },
  };
}
