import { computeToken } from '../src/lib/token.js';

const ROOM_ID = process.env.ROOM_ID || 'R101';
const ROOM_SECRET =
  process.env.ROOM_SECRET ||
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const once = process.argv.includes('--once');

function render() {
  const utcSeconds = Math.floor(Date.now() / 1000);
  const step = Math.floor(utcSeconds / 30);
  const remaining = 30 - (utcSeconds % 30);
  const payload = computeToken(ROOM_ID, ROOM_SECRET, utcSeconds);
  const line = `[step=${step}] ${payload}  (${String(remaining).padStart(2, '0')}s remaining)`;

  if (once || !process.stdout.isTTY) {
    console.log(line);
  } else {
    process.stdout.write(`\r${line}   `);
  }
}

render();

if (!once) {
  const timer = setInterval(render, 1000);
  process.on('SIGINT', () => {
    clearInterval(timer);
    if (process.stdout.isTTY) process.stdout.write('\n');
    process.exit(0);
  });
}
