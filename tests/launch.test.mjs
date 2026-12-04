import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { launch, startWire, openBrowser } from '../bin/launch.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const mk = () => {
  const calls = { spawn: [], open: [] };
  return {
    calls,
    spawnImpl: (cmd, args, opts) => { calls.spawn.push({ cmd, args, opts }); return { unref() {} }; },
    openImpl: (t) => { calls.open.push(t); },
    logDir: mkdtempSync(join(tmpdir(), 'launch-')),
  };
};

test('already running -> opened, no spawn', async () => {
  const f = mk();
  const r = await launch({ port: 7799, ...f, probeImpl: async () => true, waitMs: 50, pollMs: 5 });
  assert.equal(r, 'opened');
  assert.equal(f.calls.spawn.length, 0);
  assert.deepEqual(f.calls.open, ['http://127.0.0.1:7799/']);
});

test('probe true on 3rd poll -> started, hidden detached spawn', async () => {
  const f = mk();
  let n = 0;
  const r = await launch({ port: 7799, ...f, probeImpl: async () => ++n >= 4, waitMs: 500, pollMs: 5 });
  assert.equal(r, 'started');
  assert.equal(f.calls.spawn.length, 1);
  const s = f.calls.spawn[0];
  assert.equal(s.cmd, process.execPath);
  assert.match(s.args[0], /wire[\\/]server\.mjs$/);
  assert.equal(s.opts.detached, true);
  assert.equal(s.opts.windowsHide, true);
  assert.equal(s.opts.stdio[0], 'ignore');
  assert.deepEqual(f.calls.open, ['http://127.0.0.1:7799/']);
});

test('never answers -> failed, opens the log not the room', async () => {
  const f = mk();
  const r = await launch({ port: 7799, ...f, probeImpl: async () => false, waitMs: 40, pollMs: 5 });
  assert.equal(r, 'failed');
  assert.equal(f.calls.open.length, 1);
  assert.ok(!f.calls.open.includes('http://127.0.0.1:7799/'));
  const log = f.calls.open[0];
  assert.match(log, /wire-\d{4}-\d{2}-\d{2}\.log$/);
  assert.match(readFileSync(log, 'utf8'), /did not answer/);
});

test('startWire and openBrowser are exported for the argent command; startWire reports ok and the log path', async () => {
  assert.equal(typeof openBrowser, 'function');
  const f = mk();
  let n = 0;
  const r = await startWire({ port: 7799, spawnImpl: f.spawnImpl, logDir: f.logDir, probeImpl: async () => ++n >= 3, waitMs: 500, pollMs: 5 });
  assert.equal(r.ok, true);
  assert.match(r.logPath, /wire-\d{4}-\d{2}-\d{2}\.log$/);
  assert.equal(f.calls.spawn.length, 1);
  const bad = await startWire({ port: 7799, spawnImpl: f.spawnImpl, logDir: f.logDir, probeImpl: async () => false, waitMs: 30, pollMs: 5 });
  assert.equal(bad.ok, false);
  assert.match(readFileSync(bad.logPath, 'utf8'), /did not answer/);
});

test('shortcut.ps1 creates a .lnk to wscript + launch.vbs', { skip: process.platform !== 'win32' }, () => {
  const desk = mkdtempSync(join(tmpdir(), 'desk-'));
  const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'bin', 'shortcut.ps1'), '-Desktop', desk], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const lnk = join(desk, 'Argent Safehouse.lnk');
  assert.ok(existsSync(lnk));
  const q = spawnSync('powershell', ['-NoProfile', '-Command', `$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${lnk.replace(/'/g, "''")}'); $s.TargetPath; $s.Arguments; $s.WorkingDirectory`], { encoding: 'utf8' });
  const [target, args, wd] = q.stdout.split(/\r?\n/);
  assert.match(target, /wscript\.exe$/i);
  assert.ok(args.includes(join(root, 'bin', 'launch.vbs')));
  assert.equal(resolve(wd).toLowerCase(), root.toLowerCase());
});
