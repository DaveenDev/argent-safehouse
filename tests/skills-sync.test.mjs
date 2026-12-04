import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseManifest, applyToAgent } from '../bin/skills-sync.mjs';

const SCRIPT = fileURLToPath(new URL('../bin/skills-sync.mjs', import.meta.url));

const MANIFEST = `# x
<!-- comment | not | a | row -->
| skill | agent | mode | note |
|---|---|---|---|
| alpha | bot | preload | plugin |
| beta | bot | preload | |
| gamma | bot | shelf | only for mobile |
`;

function fixture({ agent, manifest = MANIFEST, installed = ['beta', 'gamma'] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'skills-sync-'));
  const agents = join(dir, 'agents');
  const skills = join(dir, 'skills');
  mkdirSync(agents);
  mkdirSync(skills);
  for (const s of installed) mkdirSync(join(skills, s));
  writeFileSync(join(dir, 'skills.md'), manifest);
  writeFileSync(join(agents, 'bot.md'), agent ?? '---\nname: bot\ndescription: Does things: with colons\ntools: Read, Bash\nmodel: sonnet\n---\nYou are BOT.\n- rule one\n');
  return { dir, agents, skills, file: join(agents, 'bot.md') };
}

function sync(f, ...flags) {
  return spawnSync(process.execPath, [SCRIPT, '--manifest', join(f.dir, 'skills.md'), '--agents', f.agents, '--skills-dir', f.skills, ...flags], { encoding: 'utf8' });
}

test('parseManifest: rows, skips header, separator, comments; flags plugin', () => {
  const { rows, errors } = parseManifest(MANIFEST);
  assert.deepEqual(errors, []);
  assert.deepEqual(rows.map((r) => [r.skill, r.agent, r.mode, r.plugin]), [
    ['alpha', 'bot', 'preload', true], ['beta', 'bot', 'preload', false], ['gamma', 'bot', 'shelf', false],
  ]);
  assert.equal(rows[2].note, 'only for mobile');
  assert.equal(parseManifest('| a | b | weird | |').errors.length, 1);
});

test('writes skills list and shelf block, keeps other frontmatter and body', () => {
  const f = fixture();
  const r = sync(f);
  assert.equal(r.status, 0, r.stderr);
  const t = readFileSync(f.file, 'utf8');
  assert.match(t, /^---\nname: bot\ndescription: Does things: with colons\ntools: Read, Bash\nmodel: sonnet\nskills:\n {2}- alpha\n {2}- beta\n---\nYou are BOT\.\n- rule one\n/);
  assert.match(t, /\n<!-- skills-shelf:begin -->\nShelf \(call by name when the task needs them\):\n- gamma — only for mobile\n<!-- skills-shelf:end -->\n$/);
});

test('idempotent: second run changes nothing', () => {
  const f = fixture();
  sync(f);
  const once = readFileSync(f.file, 'utf8');
  const r = sync(f);
  assert.equal(r.status, 0);
  assert.equal(readFileSync(f.file, 'utf8'), once);
  assert.equal(sync(f, '--check').status, 0);
});

test('CRLF files stay CRLF with no bare LF', () => {
  const f = fixture({ agent: '---\r\nname: bot\r\nmodel: sonnet\r\n---\r\nYou are BOT.\r\n' });
  sync(f);
  const once = readFileSync(f.file, 'utf8');
  assert.ok(once.includes('skills:\r\n  - alpha\r\n'));
  assert.ok(!/[^\r]\n/.test(once), 'bare LF found');
  sync(f);
  assert.equal(readFileSync(f.file, 'utf8'), once);
});

test('replaces an old skills list (inline or YAML) instead of duplicating', () => {
  const f = fixture({ agent: '---\nname: bot\nskills:\n  - old1\n  - old2\nmodel: sonnet\n---\nBody\n' });
  sync(f);
  const t = readFileSync(f.file, 'utf8');
  assert.equal(t.match(/^skills:/gm).length, 1);
  assert.ok(!t.includes('old1'));
  assert.match(t, /name: bot\nskills:\n {2}- alpha\n {2}- beta\nmodel: sonnet\n---/);
});

test('removing entries removes the frontmatter key and block, restoring the original', () => {
  const f = fixture();
  const original = readFileSync(f.file, 'utf8');
  sync(f);
  writeFileSync(join(f.dir, 'skills.md'), '| skill | agent | mode | note |\n|---|---|---|---|\n');
  sync(f);
  assert.equal(readFileSync(f.file, 'utf8'), original);
});

test('--check exits 1 without writing when out of sync, 0 when in sync', () => {
  const f = fixture();
  const original = readFileSync(f.file, 'utf8');
  const r = sync(f, '--check');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /out of sync: agents\/bot\.md/);
  assert.equal(readFileSync(f.file, 'utf8'), original);
  sync(f);
  assert.equal(sync(f, '--check').status, 0);
});

test('--dry-run prints a diff and writes nothing', () => {
  const f = fixture();
  const original = readFileSync(f.file, 'utf8');
  const r = sync(f, '--dry-run');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /\+ {3}- alpha/);
  assert.match(r.stdout, /\+ - gamma/);
  assert.equal(readFileSync(f.file, 'utf8'), original);
});

test('unknown agent is an error and nothing is written', () => {
  const f = fixture({ manifest: MANIFEST + '| delta | ghost | shelf | |\n' });
  const original = readFileSync(f.file, 'utf8');
  const r = sync(f);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown agent "ghost"/);
  assert.equal(readFileSync(f.file, 'utf8'), original);
});

test('missing skill warns but succeeds; plugin-marked skill does not warn', () => {
  const f = fixture({ installed: ['gamma'] });
  const r = sync(f);
  assert.equal(r.status, 0);
  assert.match(r.stderr, /warning: skill "beta" \(bot\) not found/);
  assert.ok(!/"alpha"/.test(r.stderr));
});

test('applyToAgent rejects a file without frontmatter', () => {
  assert.throws(() => applyToAgent('no fm\n', { preload: [], shelf: [] }), /frontmatter/);
});
