// Fake node-pty for tests: records spawns/kills as JSON in ARGENT_FAKE_PTY_LOG.
import { writeFileSync } from 'node:fs';

const rec = { spawns: [], kills: 0, writes: [] };
const save = () => { if (process.env.ARGENT_FAKE_PTY_LOG) writeFileSync(process.env.ARGENT_FAKE_PTY_LOG, JSON.stringify(rec)); };

export function spawn(file, args, opts) {
  rec.spawns.push({ file, args, cwd: opts.cwd, env: opts.env, cols: opts.cols, rows: opts.rows });
  save();
  let exit = () => {};
  return {
    onData(cb) { setTimeout(() => cb('fake-out\r\n'), 0); },
    onExit(cb) { exit = cb; },
    write(d) { rec.writes.push(d); save(); },
    resize() {},
    kill() { rec.kills++; save(); setTimeout(() => exit({ exitCode: 0 }), 0); },
  };
}
