// Replays a dead drop (JSONL of Wire events) into a running Wire.
// Usage: node wire/replay.mjs [file.jsonl] [--speed 2] [--session-prefix replay-]
// Default file: ops-room/demo.jsonl. Timing between events is kept (divided by --speed).
import { readFile } from 'node:fs/promises';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : dflt; };
const speed  = Number(opt('--speed', '1')) || 1;
const prefix = opt('--session-prefix', 'replay-');
const file   = args[0] ?? fileURLToPath(new URL('../ops-room/demo.jsonl', import.meta.url));
const port   = Number(process.env.ARGENT_PORT ?? 7717);
const tokenFile = fileURLToPath(new URL('../.argent-token', import.meta.url));
const token  = process.env.ARGENT_TOKEN || (existsSync(tokenFile) ? readFileSync(tokenFile, 'utf8').trim() : '');

const events = (await readFile(file, 'utf8'))
  .split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//'))
  .map((l) => JSON.parse(l));
if (!events.length) { console.error('No events in', file); process.exit(1); }

const t0 = events[0].at ?? 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let prev = t0;
console.log(`Replaying ${events.length} events from ${file} at ${speed}x…`);
for (const ev of events) {
  const at = ev.at ?? prev;
  await sleep(Math.max(0, (at - prev) / speed));
  prev = at;
  const body = JSON.stringify({ ...ev, session: prefix + ev.session });
  try {
    const r = await fetch(`http://127.0.0.1:${port}/events`, {
      method: 'POST', body,
      headers: { 'Content-Type': 'application/json', 'X-Argent-Token': token },
    });
    if (r.status === 401) { console.error('The Wire rejected the token (401).'); process.exit(1); }
  } catch {
    console.error(`The Wire is not reachable on port ${port}. Start it with: npm start`);
    process.exit(1);
  }
  process.stdout.write('.');
}
console.log('\nDone.');
