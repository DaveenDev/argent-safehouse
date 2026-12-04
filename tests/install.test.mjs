import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const INSTALL = fileURLToPath(new URL('../bin/install.mjs', import.meta.url));
const APP = fileURLToPath(new URL('..', import.meta.url));

test('installer merges, is idempotent and uninstalls cleanly (fake home)', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'argent-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, ARGENT_HOME: home, ARGENT_TOKEN_FILE: join(home, 'token') };
  const run = (...a) => execFileSync(process.execPath, [INSTALL, ...a], { env, encoding: 'utf8' });

  mkdirSync(join(home, '.claude'));
  const settingsPath = join(home, '.claude', 'settings.json');
  writeFileSync(settingsPath, JSON.stringify({
    model: 'opus',
    permissions: { allow: ['Bash(ls:*)'], ask: ['Bash(git push:*)'] },
    hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] },
  }));
  writeFileSync(join(home, '.claude', 'CLAUDE.md'), '# My rules\n\nBe nice.\n');

  run();
  const s = JSON.parse(readFileSync(settingsPath, 'utf8'));
  assert.equal(s.model, 'opus', 'unrelated settings kept');
  assert.deepEqual(s.permissions.allow, ['Bash(ls:*)']);
  assert.equal(s.permissions.ask.filter((r) => r === 'Bash(git push:*)').length, 1, 'no duplicate rules');
  assert.ok(s.permissions.deny.includes('Read(./.env)'));
  assert.equal(s.env.ARGENT_TOKEN, readFileSync(join(home, 'token'), 'utf8').trim());
  assert.equal(s.hooks.Stop.length, 4, 'user hook kept, relay, inbox and work hook added');
  for (const ev of ['SessionStart', 'UserPromptSubmit', 'Stop', 'PreCompact', 'SessionEnd', 'StopFailure']) {
    const w = s.hooks[ev].filter((g) => g.hooks.some((h) => /hooks\/work\.mjs/.test(h.command)));
    assert.equal(w.length, 1, `work hook registered once on ${ev}`);
    assert.match(w[0].hooks[0].command, /^node ".*argent-safehouse\/hooks\/work\.mjs"$/);
    assert.equal(w[0].hooks[0].async, false);
    assert.equal(w[0].hooks[0].timeout, 5);
    assert.ok(!JSON.stringify(w[0]).includes('clearance'), 'separate from the Clearance guard');
  }
  assert.ok(!JSON.stringify(s.hooks.PreToolUse).includes('work.mjs'), 'no work hook on tool events');
  assert.equal(s.hooks.StopFailure.length, 1, 'StopFailure holds only the work hook');
  for (const ev of ['UserPromptSubmit', 'Stop']) {
    const inboxes = s.hooks[ev].filter((g) => g.hooks.some((h) => /hooks\/inbox\.mjs/.test(h.command)));
    assert.equal(inboxes.length, 1, `inbox registered once on ${ev}`);
    assert.equal(inboxes[0].hooks[0].async, false);
    assert.equal(inboxes[0].hooks[0].timeout, 15, 'generous timeout: Node start-up is slow under load');
  }
  assert.ok(!JSON.stringify(s.hooks.PostToolUse).includes('inbox.mjs'), 'no inbox on PostToolUse');
  const pend = s.hooks.PostToolUse.filter((g) => g.hooks.some((h) => /hooks\/pending\.mjs/.test(h.command)));
  assert.equal(pend.length, 1, 'pending scan registered once on PostToolUse');
  assert.equal(pend[0].matcher, 'Bash');
  assert.equal(pend[0].hooks[0].timeout, 10);
  assert.deepEqual(pend[0].hooks.map((h) => h.if), ['Bash(git *commit*)', 'Bash(git *merge*)'], 'Node starts only for git commit / merge');
  assert.ok(!JSON.stringify(s.hooks.PreToolUse).includes('inbox.mjs'));
  assert.equal(s.hooks.Stop[0].hooks[0].command, 'echo mine');
  const relay = s.hooks.Stop[1].hooks[0];
  assert.match(relay.command, /argent-safehouse\/hooks\/relay\.(mjs|sh)/);
  assert.equal(relay.async, true, 'relay never blocks the agent');
  const guard = s.hooks.PreToolUse.find((g) => g.matcher === 'Bash|PowerShell|Write|Edit|MultiEdit');
  assert.match(guard.hooks[0].command, /clearance\.mjs/);
  assert.equal(guard.hooks[0].async, undefined, 'clearance guard must be blocking');
  assert.ok(readdirSync(join(home, '.claude', 'agents')).includes('forger.md'));
  const md = readFileSync(join(home, '.claude', 'CLAUDE.md'), 'utf8');
  assert.ok(md.startsWith('# My rules'));
  assert.match(md, /argent-safehouse:begin[\s\S]*Mission protocol[\s\S]*argent-safehouse:end/);
  assert.equal(realpathSync(join(home, 'argent-safehouse')).toLowerCase(), realpathSync(APP).toLowerCase());

  // idempotent
  const before = readFileSync(settingsPath, 'utf8');
  const out = run();
  assert.equal(readFileSync(settingsPath, 'utf8'), before);
  assert.match(out, /settings\.json already up to date/);
  assert.match(out, /CLAUDE\.md already up to date/);
  assert.equal((readFileSync(join(home, '.claude', 'CLAUDE.md'), 'utf8').match(/argent-safehouse:begin/g) ?? []).length, 1);

  // uninstall
  run('--uninstall');
  const u = JSON.parse(readFileSync(settingsPath, 'utf8'));
  assert.deepEqual(u.hooks, { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] });
  assert.equal(u.env, undefined);
  assert.equal(readFileSync(join(home, '.claude', 'CLAUDE.md'), 'utf8').trim(), '# My rules\n\nBe nice.');
  assert.ok(existsSync(join(home, 'argent-safehouse')), 'link left in place');
});

test('installer upgrades an already-installed guard to the Write / Edit / MultiEdit matcher, once', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'argent-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, ARGENT_HOME: home, ARGENT_TOKEN_FILE: join(home, 'token') };
  const run = () => execFileSync(process.execPath, [INSTALL], { env, encoding: 'utf8' });
  mkdirSync(join(home, '.claude'));
  const settingsPath = join(home, '.claude', 'settings.json');
  const guards = () => JSON.parse(readFileSync(settingsPath, 'utf8')).hooks.PreToolUse.filter((g) => g.hooks.some((h) => /hooks\/clearance\.mjs/.test(h.command)));
  run();
  // Simulate the old install: the same guard entry with the old matcher.
  const s = JSON.parse(readFileSync(settingsPath, 'utf8'));
  for (const g of s.hooks.PreToolUse) if (g.hooks.some((h) => /clearance\.mjs/.test(h.command))) g.matcher = 'Bash|PowerShell';
  writeFileSync(settingsPath, JSON.stringify(s));
  run();
  assert.deepEqual(guards().map((g) => g.matcher), ['Bash|PowerShell|Write|Edit|MultiEdit'], 'one guard entry, new matcher');
  const before = readFileSync(settingsPath, 'utf8');
  run();
  assert.equal(readFileSync(settingsPath, 'utf8'), before, 'a second run changes nothing');
});

test('installer keeps foreign hooks that share a group with ours, and drops an old PostToolUse inbox', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'argent-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, ARGENT_HOME: home, ARGENT_TOKEN_FILE: join(home, 'token') };
  const run = (...a) => execFileSync(process.execPath, [INSTALL, ...a], { env, encoding: 'utf8' });
  mkdirSync(join(home, '.claude'));
  const settingsPath = join(home, '.claude', 'settings.json');
  const mine = { type: 'command', command: 'echo mine' };
  const oldInbox = { type: 'command', command: 'node "/h/argent-safehouse/hooks/inbox.mjs"' };
  writeFileSync(settingsPath, JSON.stringify({ hooks: {
    Stop: [{ hooks: [mine, { type: 'command', command: 'node "/h/argent-safehouse/hooks/relay.mjs"' }] }],
    PostToolUse: [{ matcher: '*', hooks: [oldInbox, mine] }],
  } }));
  run();
  const s = JSON.parse(readFileSync(settingsPath, 'utf8'));
  assert.deepEqual(s.hooks.Stop[0], { hooks: [mine] }, 'foreign hook survives in its group');
  const post = JSON.stringify(s.hooks.PostToolUse);
  assert.ok(post.includes('echo mine') && !post.includes('inbox.mjs'));
  run('--uninstall');
  const u = JSON.parse(readFileSync(settingsPath, 'utf8'));
  assert.deepEqual(u.hooks.Stop, [{ hooks: [mine] }]);
  assert.deepEqual(u.hooks.PostToolUse, [{ matcher: '*', hooks: [mine] }]);
});

test('installer: npm link step is skippable, dry-run only reports, a throwaway home never links, a stand-in runs with "link"', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'argent-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const base = { ...process.env, ARGENT_HOME: home, ARGENT_TOKEN_FILE: join(home, 'token') };
  const run = (env, ...a) => execFileSync(process.execPath, [INSTALL, ...a], { env, encoding: 'utf8' });

  assert.match(run(base, '--no-link'), /argent command skipped \(--no-link\)[^\n]*bin[\\/]argent\.mjs/);
  assert.match(run(base, '--dry-run'), /\[dry-run\] would run npm link/);
  assert.match(run(base), /skipped \(custom ARGENT_HOME\)/, 'never a real npm link from a test install');

  const stub = join(home, 'npm-stub.mjs');
  const mark = join(home, 'linked.txt');
  writeFileSync(stub, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(mark)}, process.argv.slice(2).join(' '));`);
  assert.match(run({ ...base, ARGENT_NPM_JS: stub }), /skipped \(custom ARGENT_HOME\)/, 'the stand-in is ignored without ARGENT_TEST=1');
  assert.ok(!existsSync(mark));
  const gated = { ...base, ARGENT_NPM_JS: stub, ARGENT_TEST: '1' };
  assert.match(run(gated), /argent is on PATH/);
  assert.equal(readFileSync(mark, 'utf8'), 'link');
  writeFileSync(stub, 'process.exit(3);');
  assert.match(run(gated), /npm link failed[^\n]*argent\.mjs/, 'a failed link is reported, the install still completes');
  const un = run(base, '--uninstall');
  assert.match(un, /global argent command \(npm link\)/);
  assert.match(un, /npm unlink -g argent-safehouse/, 'the exact removal command is printed, never run');
});

test('package.json exposes the argent command', () => {
  const pkg = JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8'));
  assert.equal(pkg.bin.argent, 'bin/argent.mjs');
  assert.ok(existsSync(join(APP, pkg.bin.argent)));
  assert.match(readFileSync(join(APP, pkg.bin.argent), 'utf8'), /^#!\/usr\/bin\/env node/);
});

test('installer sets the Accounts status line only when none exists, and uninstall removes only ours', (t) => {
  const mk = (settings) => {
    const home = mkdtempSync(join(tmpdir(), 'argent-home-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    mkdirSync(join(home, '.claude'));
    const settingsPath = join(home, '.claude', 'settings.json');
    writeFileSync(settingsPath, JSON.stringify(settings));
    const env = { ...process.env, ARGENT_HOME: home, ARGENT_TOKEN_FILE: join(home, 'token') };
    const run = (...a) => execFileSync(process.execPath, [INSTALL, ...a], { env, encoding: 'utf8' });
    return { run, read: () => JSON.parse(readFileSync(settingsPath, 'utf8')) };
  };

  const fresh = mk({});
  fresh.run();
  const sl = fresh.read().statusLine;
  assert.equal(sl.type, 'command');
  assert.match(sl.command, /^node ".*argent-safehouse\/hooks\/statusline\.mjs"$/);
  fresh.run();
  assert.deepEqual(fresh.read().statusLine, sl, 'idempotent');
  fresh.run('--uninstall');
  assert.equal(fresh.read().statusLine, undefined, 'ours is removed');

  const mine = { type: 'command', command: 'echo my-line' };
  const own = mk({ statusLine: mine });
  own.run();
  assert.deepEqual(own.read().statusLine, mine, 'a user statusLine is never replaced');
  own.run('--uninstall');
  assert.deepEqual(own.read().statusLine, mine, 'and never removed');
});

test('ARGENT_NODE: the hooks run on that node; quoted only when its path has spaces; unset keeps a bare node', () => {
  const cmdsFor = (nodeEnv) => {
    const home = mkdtempSync(join(tmpdir(), 'argent-node-'));
    try {
      const env = { ...process.env, ARGENT_HOME: home, ARGENT_TOKEN_FILE: join(home, 'token') };
      delete env.ARGENT_NODE;
      if (nodeEnv !== undefined) env.ARGENT_NODE = nodeEnv;
      execFileSync(process.execPath, [INSTALL, '--no-link'], { env, encoding: 'utf8' });
      const s = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'));
      const all = [...Object.values(s.hooks).flat().flatMap((g) => g.hooks), s.statusLine].map((h) => h.command);
      return all.filter((c) => c.includes('/argent-safehouse/hooks/') && !/^bash /.test(c));   // the relay is bash on macOS/Linux
    } finally { rmSync(home, { recursive: true, force: true }); }
  };
  const plain = cmdsFor('C:\\Users\\alice\\argent-safehouse\\runtime\\node.exe');
  assert.ok(plain.length >= 6);
  for (const c of plain) assert.match(c, /^C:\/Users\/alice\/argent-safehouse\/runtime\/node\.exe "[^"]+\/hooks\/[a-z]+\.mjs"$/, c);
  for (const c of cmdsFor('C:\\Program Files\\Argent\\node.exe')) assert.match(c, /^"C:\/Program Files\/Argent\/node\.exe" "[^"]+\.mjs"$/, c);
  for (const bad of ['/x/node"; rm -rf ~ #', '/x/$HOME/node', '/x/`id`/node']) assert.throws(() => cmdsFor(bad), /ARGENT_NODE/, `refused: ${bad}`);
  for (const c of cmdsFor(undefined)) assert.match(c, /^node "[^"]+\.mjs"$/, c);
});

test('installer: the closing message names the real port (ARGENT_PORT), 7717 by default, also in a dry run', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'argent-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const base = { ...process.env, ARGENT_HOME: home, ARGENT_TOKEN_FILE: join(home, 'token') };
  delete base.ARGENT_PORT;
  const run = (env, ...a) => execFileSync(process.execPath, [INSTALL, '--no-link', ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const settingsPath = join(home, '.claude', 'settings.json');
  const written = () => JSON.parse(readFileSync(settingsPath, 'utf8')).env.ARGENT_PORT;
  const reset = () => rmSync(join(home, '.claude'), { recursive: true, force: true });

  assert.match(run(base, '--dry-run'), /open http:\/\/127\.0\.0\.1:7717\./);
  assert.ok(!existsSync(settingsPath), 'a dry run writes nothing');
  assert.match(run(base), /open http:\/\/127\.0\.0\.1:7717\./);
  assert.equal(written(), '7717', 'default');

  reset();
  const custom = { ...base, ARGENT_PORT: '8123' };
  assert.match(run(custom, '--dry-run'), /open http:\/\/127\.0\.0\.1:8123\./);
  const out = run(custom);
  assert.match(out, /open http:\/\/127\.0\.0\.1:8123\./);
  assert.doesNotMatch(out, /7717/);
  assert.equal(written(), '8123', 'the hooks get the port that is printed');

  // an existing setting wins over the shell variable, and the printed port is the written one
  const kept = run({ ...base, ARGENT_PORT: '9000' });
  assert.match(kept, /open http:\/\/127\.0\.0\.1:8123\./);
  assert.match(kept, /shell has ARGENT_PORT=9000, but settings\.json already sets 8123/);
  assert.equal(written(), '8123');
  // a plain re-run keeps a valid existing port
  assert.match(run(base), /open http:\/\/127\.0\.0\.1:8123\./);
  assert.equal(written(), '8123');

  // the Wire reads the port from its own shell, so a custom port gets a start hint; the default does not
  assert.match(out, /ARGENT_PORT=8123 npm start/);
  assert.match(out, /\$env:ARGENT_PORT=8123; npm start/);
  reset();
  assert.doesNotMatch(run(base), /ARGENT_PORT=/);

  // a value with spaces around it is accepted
  reset();
  run({ ...base, ARGENT_PORT: ' 8080' });
  assert.equal(written(), '8080');

  // an invalid existing settings value is ignored (stderr note), the valid shell value is used
  mkdirSync(join(home, '.claude'), { recursive: true });
  writeFileSync(settingsPath, JSON.stringify({ env: { ARGENT_PORT: 'nope' } }));
  const r2 = spawnSync(process.execPath, [INSTALL, '--no-link'], { env: { ...base, ARGENT_PORT: '8124' }, encoding: 'utf8' });
  assert.match(r2.stderr, /settings\.json env port "nope" is not an integer/);
  assert.match(r2.stdout, /open http:\/\/127\.0\.0\.1:8124\./);
  assert.equal(written(), '8124');

  // invalid values never print :NaN, :99999 or :0; they fall back to 7717 with a note on stderr
  for (const bad of ['abc', '99999', '0', '', '12.5', '-1', '8080abc', '0x1f90', '1e3']) {
    reset();
    const r = spawnSync(process.execPath, [INSTALL, '--no-link'], { env: { ...base, ARGENT_PORT: bad }, encoding: 'utf8' });
    assert.equal(r.status, 0, bad);
    assert.match(r.stdout, /open http:\/\/127\.0\.0\.1:7717\./, `"${bad}"`);
    assert.match(r.stderr, /not an integer from 1 to 65535/, `"${bad}"`);
    assert.equal(written(), '7717', `"${bad}"`);
  }
});
