import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncPayload, checkHome, describeRefusal, listFiles, readMarker, runtimeName, MARKER } from '../desktop/payload.mjs';
import { hooksInstalled, installerCommand, runInstaller } from '../desktop/setup.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const tmp = (t) => { const d = mkdtempSync(join(tmpdir(), 'argent-pl-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const put = (p, s = 'x') => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, s); };

/** A tiny fake payload: code, a node binary, and dossier seeds. */
function rig(t, version = '1.0.0') {
  const root = tmp(t);
  const src = join(root, 'payload'), seed = join(root, 'seed'), home = join(root, 'home', 'argent-safehouse');
  put(join(src, 'wire', 'server.mjs'), 'wire v1'); put(join(src, 'wire', 'old.mjs'), 'stale soon');
  put(join(src, 'hooks', 'relay.mjs'), 'relay v1'); put(join(src, 'bin', 'install.mjs'), 'inst');
  put(join(src, 'node_modules', 'node-pty', 'index.js'), 'pty'); put(join(src, 'standing-orders.md'), 'orders v1'); put(join(src, 'package.json'), '{}');
  put(join(root, 'node-bin'), 'NODE-BINARY-1');
  put(join(seed, 'dossier', 'rules.md'), 'seed rules'); put(join(seed, 'dossier', 'boss-profile.md'), 'seed profile');
  return { root, src, seed, home, runtimeSrc: join(root, 'node-bin'), version, args: { src, home, version, runtimeSrc: join(root, 'node-bin'), seedDir: seed, platform: 'linux' } };
}

test('first sync: code, runtime and seeds land in the folder, marker written last', (t) => {
  const r = rig(t);
  const res = syncPayload(r.args);
  assert.equal(res.ok, true);
  assert.equal(res.changed, true);
  assert.equal(readFileSync(join(r.home, 'wire', 'server.mjs'), 'utf8'), 'wire v1');
  assert.equal(readFileSync(join(r.home, 'node_modules', 'node-pty', 'index.js'), 'utf8'), 'pty');
  assert.equal(readFileSync(join(r.home, 'standing-orders.md'), 'utf8'), 'orders v1');
  assert.equal(readFileSync(join(r.home, 'runtime', runtimeName('linux')), 'utf8'), 'NODE-BINARY-1');
  assert.deepEqual(res.seeded.sort(), ['boss-profile.md', 'rules.md']);
  assert.ok(existsSync(join(r.home, 'dossier', 'projects')));
  assert.equal(readMarker(r.home).version, '1.0.0');
  assert.deepEqual(res.warnings, []);
});

test('same version again: nothing is touched', (t) => {
  const r = rig(t);
  syncPayload(r.args);
  put(join(r.home, 'wire', 'server.mjs'), 'edited locally');
  const res = syncPayload(r.args);
  assert.equal(res.changed, false);
  assert.equal(readFileSync(join(r.home, 'wire', 'server.mjs'), 'utf8'), 'edited locally', 'no pointless rewrite');
  assert.equal(syncPayload({ ...r.args, force: true }).changed, true, 'force resyncs');
  assert.equal(readFileSync(join(r.home, 'wire', 'server.mjs'), 'utf8'), 'wire v1');
});

test('an update replaces code and drops stale files, but never touches the user\'s data', (t) => {
  const r = rig(t);
  syncPayload(r.args);
  // the user's data, as the Wire, the installer and the Handler would have left it
  put(join(r.home, '.argent-token'), 'secret-token\n');
  put(join(r.home, 'handler-todo.json'), '{"items":[1]}');
  put(join(r.home, '.argent-console.json'), '{"cwd":"x"}');
  put(join(r.home, 'logs', 'dead-drop-2026-11-24.jsonl'), 'log line\n');
  put(join(r.home, 'dossier', 'boss-log.md'), 'MY CASES');
  put(join(r.home, 'dossier', 'rules.md'), 'MY EDITED RULES');
  put(join(r.home, 'dossier', 'projects', 'app', 'state.md'), 'my project state');
  // version 2: new wire, old.mjs gone, a new seed appears
  put(join(r.src, 'wire', 'server.mjs'), 'wire v2'); rmSync(join(r.src, 'wire', 'old.mjs'));
  put(join(r.src, 'wire', 'new.mjs'), 'brand new'); put(join(r.seed, 'dossier', 'lessons.md'), 'seed lessons'); put(join(r.root, 'node-bin'), 'NODE-BINARY-2');
  const res = syncPayload({ ...r.args, version: '2.0.0' });
  assert.equal(res.changed, true);
  assert.equal(readFileSync(join(r.home, 'wire', 'server.mjs'), 'utf8'), 'wire v2');
  assert.ok(!existsSync(join(r.home, 'wire', 'old.mjs')), 'a file removed from the app is removed');
  assert.ok(existsSync(join(r.home, 'wire', 'new.mjs')));
  assert.equal(readFileSync(join(r.home, 'runtime', 'node'), 'utf8'), 'NODE-BINARY-2');
  assert.ok(!existsSync(join(r.home, 'runtime', 'node.old')) && !existsSync(join(r.home, 'runtime', 'node.new')), 'no leftovers');
  for (const [f, v] of [['.argent-token', 'secret-token\n'], ['handler-todo.json', '{"items":[1]}'], ['.argent-console.json', '{"cwd":"x"}'],
    ['logs/dead-drop-2026-11-24.jsonl', 'log line\n'], ['dossier/boss-log.md', 'MY CASES'], ['dossier/rules.md', 'MY EDITED RULES'], ['dossier/projects/app/state.md', 'my project state']]) {
    assert.equal(readFileSync(join(r.home, f), 'utf8'), v, `${f} untouched`);
  }
  assert.deepEqual(res.seeded, ['lessons.md'], 'only the missing seed is added');
  assert.equal(readMarker(r.home).version, '2.0.0');
});

test('refuses a source checkout, a link to somewhere else, and a folder it did not create', (t) => {
  const r = rig(t);
  // a git checkout
  mkdirSync(join(r.home, '.git'), { recursive: true }); put(join(r.home, 'wire', 'server.mjs'), 'DEV CODE');
  let res = syncPayload(r.args);
  assert.deepEqual([res.ok, res.reason], [false, 'checkout']);
  assert.equal(readFileSync(join(r.home, 'wire', 'server.mjs'), 'utf8'), 'DEV CODE', 'nothing written');
  assert.match(describeRefusal(res, r.home), /git checkout/);
  // a link (what the installer makes for a dev checkout)
  const root2 = tmp(t), target = join(root2, 'repo'), link = join(root2, 'argent-safehouse');
  mkdirSync(target); symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
  res = syncPayload({ ...r.args, home: link });
  assert.deepEqual([res.ok, res.reason], [false, 'link']);
  assert.equal(readdirSync(target).length, 0, 'the checkout behind the link is untouched');
  assert.match(describeRefusal(res, link), /link to .*repo/);
  // a folder with someone else's files
  const other = join(tmp(t), 'argent-safehouse'); put(join(other, 'notes.txt'), 'not ours');
  res = syncPayload({ ...r.args, home: other });
  assert.deepEqual([res.ok, res.reason], [false, 'foreign']);
  assert.ok(!existsSync(join(other, 'wire')));
  // empty folder and our own marker are fine
  assert.equal(checkHome(join(tmp(t), 'nothing-here')).ok, true);
  const empty = join(tmp(t), 'e'); mkdirSync(empty);
  assert.equal(checkHome(empty).ok, true);
  put(join(other, MARKER), '{}');
  assert.equal(checkHome(other).ok, true, 'a folder the app made before');
});

test('a code file that cannot be copied: reported, marker withheld so the next start retries', (t) => {
  const r = rig(t);
  mkdirSync(join(r.home, 'wire', 'server.mjs'), { recursive: true });               // a directory where a file must go
  writeFileSync(join(r.home, MARKER + '.x'), '');                                   // (non-empty folder, ours below)
  rmSync(join(r.home, MARKER + '.x'));
  writeFileSync(join(r.home, MARKER), JSON.stringify({ version: '0.0.1' }));       // make checkHome accept it
  const res = syncPayload(r.args);
  assert.equal(res.ok, true);
  assert.ok(res.warnings.some((w) => w.critical && /server\.mjs$/.test(w.file)), JSON.stringify(res.warnings));
  assert.equal(readMarker(r.home).version, '0.0.1', 'marker not advanced');
});

test('listFiles ignores links', (t) => {
  const d = tmp(t); put(join(d, 'a', 'b.txt')); put(join(d, 'c.txt'));
  try { symlinkSync(join(d, 'c.txt'), join(d, 'link.txt')); } catch { /* no symlink right on this OS */ }
  assert.deepEqual(listFiles(d).sort(), ['a/b.txt', 'c.txt']);
});

// ── setup.mjs ───────────────────────────────────────────────────────────
test('installerCommand: --no-link always, --dry-run on request, ARGENT_NODE set, nothing user-supplied in argv', () => {
  const c = installerCommand({ home: '/h/argent-safehouse', nodePath: '/h/argent-safehouse/runtime/node', env: { A: '1' } });
  assert.equal(c.file, '/h/argent-safehouse/runtime/node');
  assert.deepEqual(c.args.slice(1), ['--no-link']);
  assert.match(c.args[0].replace(/\\/g, '/'), /argent-safehouse\/bin\/install\.mjs$/);
  assert.equal(c.env.ARGENT_NODE, '/h/argent-safehouse/runtime/node');
  assert.equal(c.env.A, '1');
  assert.deepEqual(installerCommand({ home: '/h', nodePath: 'n', dry: true }).args.slice(1), ['--no-link', '--dry-run']);
});

test('the real installer, run the way the app runs it, points every hook at the shipped node', (t) => {
  const root = tmp(t);
  const claudeHome = join(root, 'user');                    // stands in for the user's home
  const home = join(claudeHome, 'argent-safehouse');         // the synced copy: a copy of this repo's code
  mkdirSync(home, { recursive: true });
  for (const d of ['bin', 'hooks', 'agents']) {
    for (const f of listFiles(join(REPO, d))) put(join(home, d, f), readFileSync(join(REPO, d, f)));
  }
  put(join(home, 'standing-orders.md'), readFileSync(join(REPO, 'standing-orders.md'))); put(join(home, 'package.json'), readFileSync(join(REPO, 'package.json')));
    const run = (dry) => runInstaller({ home, nodePath: process.execPath, dry, env: { ...process.env, ARGENT_HOME: claudeHome } });
  // runInstaller sets ARGENT_NODE from nodePath, so the node that runs the installer is also the one the hooks get
  assert.equal(hooksInstalled(claudeHome), false);
  const dry = run(true);
  assert.ok(dry.ok, dry.output);
  assert.match(dry.output, /\[dry-run\]/);
  assert.equal(hooksInstalled(claudeHome), false, 'a dry run writes nothing');
  const res = run(false);
  assert.ok(res.ok, res.output);
  assert.equal(hooksInstalled(claudeHome), true);
  const s = JSON.parse(readFileSync(join(claudeHome, '.claude', 'settings.json'), 'utf8'));
  const cmds = Object.values(s.hooks).flat().flatMap((g) => g.hooks).map((h) => h.command).filter((c) => c.includes('/argent-safehouse/hooks/'));
  assert.ok(cmds.length >= 6, `expected the hooks, got ${cmds.length}`);
  const exe = process.execPath.replace(/\\/g, '/');
  const nodeCmds = cmds.filter((c) => !/^bash "[^"]*\/hooks\/relay\.sh"$/.test(c));    // the relay is bash on macOS/Linux by design, Node on Windows
  assert.ok(nodeCmds.length >= 5, `expected the Node hooks, got ${nodeCmds.length}`);
  for (const c of nodeCmds) assert.ok(c.startsWith(exe.includes(' ') ? `"${exe}" ` : `${exe} `), `hook runs on the shipped node: ${c}`);
  assert.ok(existsSync(join(home, '.argent-token')), 'token is created inside the app folder, as in a checkout');
  assert.match(res.output, /app already lives at ~\/argent-safehouse/);
});
