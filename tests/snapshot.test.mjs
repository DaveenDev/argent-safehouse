import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KEY_BODY_PATTERN } from '../bin/snapshot.mjs';

const SCRIPT = fileURLToPath(new URL('../bin/snapshot.mjs', import.meta.url));
const sh = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'pipe' });

// Throwaway fixture repo in the OS temp folder: never the real repo, never the real dossier.
// Names below are invented for the test. `extra` adds tracked files; `untracked` adds files git must not see.
function makeRepo({ extra = {}, untracked = {}, projects = ['alpha-client', 'argent-safehouse', 'DAVEENDEV'] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'argent-snap-fx-'));
  const repo = join(root, 'repo');
  const files = {
    'README.md': 'git clone https://github.com/DaveenDev/argent-safehouse\nOwner DaveenDev, project argent-safehouse.\n',
    'package.json': JSON.stringify({ private: true, repository: { url: 'git+https://github.com/DaveenDev/argent-safehouse.git' } }),
    'LICENSE': 'MIT\n',
    'src/app.js': 'export const x = 1;\n',
    'blueprint/plan.md': '# blueprint\n',
    '.github/ci.yml': 'name: ci\n',
    'dossier/rules.md': '# Rules\nPRIVATE ENTRIES HERE\n',
    'dossier/linear-sync.md': '# no template for this one\n',
    'desktop/seed/dossier/rules.md': '# Rules\n',
    'dossier/projects/alpha-client/state.md': 'private state\n',
    'dossier/drafts/x/SKILL.md': 'draft\n',
    'dossier/old.md.bak': 'bak\n',
    '.omc/state.json': '{}\n',
    '.plans/p.md': 'plan\n',
    'graphify-out/graph.json': '{}\n',
    'project-board.md': 'board\n',
    'docs/ux-walkthrough-1.md': 'w\n',
    'docs/SENDOFF-1.md': 's\n',
    'docs/superpowers/plans/a.md': 'a\n',
    'docs/handler-todo.md': 't\n',
    'desktop/.stage/x.bin': 'x\n',
    'crash/bash.exe.stackdump': 'dump\n',
    'handler-todo.json': '[]\n',
    ...extra,
  };
  mkdirSync(repo, { recursive: true });
  sh(repo, 'init', '--quiet');
  for (const name of projects) mkdirSync(join(repo, 'dossier', 'projects', name), { recursive: true });
  const put = (set) => {
    for (const [p, c] of Object.entries(set)) {
      const f = join(repo, ...p.split('/'));
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, c);
    }
  };
  put(files);
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '--quiet', '-m', 'fixture');
  put(untracked);
  return { root, repo, out: join(root, 'out') };
}

const run = (repo, out) => spawnSync(process.execPath, [SCRIPT, out], { cwd: repo, encoding: 'utf8' });
const cleanup = (fx) => rmSync(fx.root, { recursive: true, force: true });
const head = (repo) => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();

test('refuses an output folder inside the repo', () => {
  const fx = makeRepo();
  try {
    const r = run(fx.repo, join(fx.repo, 'snap'));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /inside the repo/);
    assert.equal(existsSync(join(fx.repo, 'snap')), false);
    // a relative path that lands inside the repo is refused too
    const r2 = run(fx.repo, 'snap-rel');
    assert.equal(r2.status, 2);
  } finally { cleanup(fx); }
});

test('refuses a non-empty output folder', () => {
  const fx = makeRepo();
  try {
    mkdirSync(fx.out);
    writeFileSync(join(fx.out, 'keep.txt'), 'x');
    const r = run(fx.repo, fx.out);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /not empty/);
    assert.equal(readFileSync(join(fx.out, 'keep.txt'), 'utf8'), 'x');
  } finally { cleanup(fx); }
});

test('clean run: private paths are excluded, kept paths stay, templates overlay, one commit, no source .git', () => {
  const fx = makeRepo({ untracked: { '.argent-token': 'real-token', 'local-untracked.txt': 'u' } });
  try {
    const before = head(fx.repo);
    const r = run(fx.repo, fx.out);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    for (const gone of [
      'dossier/projects', 'dossier/drafts', 'dossier/old.md.bak', '.omc', '.plans', 'graphify-out', 'project-board.md',
      'docs/ux-walkthrough-1.md', 'docs/SENDOFF-1.md', 'docs/superpowers', 'docs/handler-todo.md', 'desktop/.stage',
      'crash/bash.exe.stackdump', 'handler-todo.json', '.argent-token', 'local-untracked.txt',
    ]) assert.equal(existsSync(join(fx.out, ...gone.split('/'))), false, gone);
    for (const kept of ['blueprint/plan.md', 'LICENSE', '.github/ci.yml', 'src/app.js', 'README.md']) {
      assert.equal(existsSync(join(fx.out, ...kept.split('/'))), true, kept);
    }
    assert.equal(readFileSync(join(fx.out, 'dossier', 'rules.md'), 'utf8'), '# Rules\n');
    assert.match(r.stdout, /dossier\/rules\.md: template/);
    assert.equal(execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: fx.out, encoding: 'utf8' }).trim(), '1');
    assert.match(r.stdout, /Commits: 1/);
    const who = execFileSync('git', ['log', '-1', '--format=%an <%ae> | %cn <%ce> | %s'], { cwd: fx.out, encoding: 'utf8' }).trim();
    assert.equal(who, 'Argent <argent@localhost> | Argent <argent@localhost> | Initial public snapshot');
    // the only .git is the new one at the root
    const tracked = execFileSync('git', ['ls-files'], { cwd: fx.out, encoding: 'utf8' }).split('\n');
    assert.equal(tracked.some((p) => p.split('/').includes('.git')), false);
    assert.match(r.stdout, /URLs match/);
    assert.match(r.stdout, /package\.json private: true/);
    // the real (fixture) repo is untouched
    assert.equal(head(fx.repo), before);
    assert.equal(sh(fx.repo, 'status', '--porcelain', '--untracked-files=no').toString().trim(), '');
  } finally { cleanup(fx); }
});

test('fails on a planted secret, in the tree and the commit', () => {
  const planted = 'sk-' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
  const fx = makeRepo({ extra: { 'src/config.js': `const k = "${planted}";\n` } });
  try {
    const r = run(fx.repo, fx.out);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /secret pattern in tree: src\/config\.js/);
    assert.match(r.stdout, /secret pattern in commit .*: src\/config\.js/);
    assert.equal(r.stdout.includes(planted), false, 'the secret value is never printed');
  } finally { cleanup(fx); }
});

const PLANT = ['sk-', 'A1b2C3d4E5f6G7h8I9j0K1l2'];
const allowFile = (entries) => JSON.stringify(entries);

test('allowlist: a listed (path, text) pair passes; the same value in another file still fails', () => {
  const allow = allowFile([{ path: 'src/config.js', match: [PLANT[0], PLANT[1]], why: 'fixture' }]);
  const fx = makeRepo({ extra: { 'src/config.js': `const k = "${PLANT.join('')}";\n`, 'bin/snapshot-allow.json': allow } });
  try {
    const r = run(fx.repo, fx.out);
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /allowlist entries: 1 \(used 1\)/);
  } finally { cleanup(fx); }
  const fx2 = makeRepo({ extra: { 'src/config.js': `const k = "${PLANT.join('')}";\n`, 'src/other.js': `// ${PLANT.join('')}\n`, 'bin/snapshot-allow.json': allow } });
  try {
    const r = run(fx2.repo, fx2.out);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /secret pattern in tree: src\/other\.js/);
    assert.equal(/secret pattern in tree: src\/config\.js/.test(r.stdout), false);
    assert.match(r.stdout, /secret pattern in commit .*: src\/other\.js/);
  } finally { cleanup(fx2); }
});

test('allowlist: a different value in a listed file still fails', () => {
  const allow = allowFile([{ path: 'src/config.js', match: [PLANT[0], PLANT[1]] }]);
  const other = 'sk-' + 'Z9y8X7w6V5u4T3s2R1q0P9o8';
  const fx = makeRepo({ extra: { 'src/config.js': `a="${PLANT.join('')}"\nb="${other}"\n`, 'bin/snapshot-allow.json': allow } });
  try {
    assert.equal(run(fx.repo, fx.out).status, 1);
  } finally { cleanup(fx); }
});

test('allowlist: a stale entry (matches nothing any more) fails the run', () => {
  const allow = allowFile([{ path: 'src/gone.js', match: [PLANT[0], PLANT[1]] }]);
  const fx = makeRepo({ extra: { 'bin/snapshot-allow.json': allow } });
  try {
    const r = run(fx.repo, fx.out);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /stale allowlist entry .*src\/gone\.js/);
  } finally { cleanup(fx); }
});

test('fails on an Anthropic-style key with hyphens (sk-ant-...)', () => {
  const fx = makeRepo({ extra: { 'src/k.js': 'x = "' + 'sk-ant-' + 'api03-AbCdEfGhIjKlMnOpQrStUv' + '"\n' } });
  try {
    assert.equal(run(fx.repo, fx.out).status, 1);
  } finally { cleanup(fx); }
});

test('a short sk- value (under 20 characters) is not a secret hit', () => {
  const fx = makeRepo({ extra: { 'src/k.js': 'x = "sk-PLANTED-123"\n' } });
  try {
    assert.equal(run(fx.repo, fx.out).status, 0);
  } finally { cleanup(fx); }
});

test('dossier/linear-sync.md is excluded even though it is tracked', () => {
  const fx = makeRepo();
  try {
    assert.equal(run(fx.repo, fx.out).status, 0);
    assert.equal(existsSync(join(fx.out, 'dossier', 'linear-sync.md')), false);
  } finally { cleanup(fx); }
});

test('--projects-from reads private names from another folder', () => {
  const fx = makeRepo({ extra: { 'docs/notes.md': 'Built for beta-corp.\n' } });
  try {
    mkdirSync(join(fx.root, 'names', 'beta-corp'), { recursive: true });
    writeFileSync(join(fx.root, 'names', 'beta-corp', 'state.md'), 's');
    const r = spawnSync(process.execPath, [SCRIPT, fx.out, '--projects-from', join(fx.root, 'names')], { cwd: fx.repo, encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /private project name in file content: docs\/notes\.md \(beta-corp\)/);
  } finally { cleanup(fx); }
});

test('a dossier file with no seed template fails the run', () => {
  const fx = makeRepo({ extra: { 'dossier/private-notes.md': '# mine\n' } });
  try {
    const r = run(fx.repo, fx.out);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /dossier file with no seed template: dossier\/private-notes\.md/);
  } finally { cleanup(fx); }
});

test('--projects-from: missing value, missing folder, empty folder and unknown option all refuse with exit 2 and write nothing', () => {
  const fx = makeRepo();
  try {
    mkdirSync(join(fx.root, 'empty'));
    const go = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: fx.repo, encoding: 'utf8' });
    for (const args of [
      [fx.out, '--projects-from'],
      [fx.out, '--projects-from', join(fx.root, 'nope')],
      [fx.out, '--projects-from', join(fx.root, 'empty')],
      [fx.out, '--projcts-from', join(fx.root, 'empty')],
    ]) {
      const r = go(...args);
      assert.equal(r.status, 2, args.join(' ') + r.stdout);
      assert.equal(existsSync(fx.out), false);
    }
  } finally { cleanup(fx); }
  // the default folder counts too: a checkout whose dossier/projects/ has no folders must refuse
  const fx2 = makeRepo();
  try {
    rmSync(join(fx2.repo, 'dossier', 'projects'), { recursive: true, force: true });
    mkdirSync(join(fx2.repo, 'dossier', 'projects'));
    assert.equal(run(fx2.repo, fx2.out).status, 2);
  } finally { cleanup(fx2); }
});

test('a folder starting with two dots inside the repo is still inside the repo', () => {
  const fx = makeRepo();
  try {
    assert.equal(run(fx.repo, join(fx.repo, '..hidden')).status, 2);
  } finally { cleanup(fx); }
});

test('GIT_* variables in the caller environment do not redirect git', () => {
  const fx = makeRepo();
  const other = makeRepo();
  try {
    const env = { ...process.env, GIT_DIR: join(other.repo, '.git'), GIT_WORK_TREE: other.repo, GIT_INDEX_FILE: join(other.root, 'idx') };
    const r = spawnSync(process.execPath, [SCRIPT, fx.out], { cwd: fx.repo, encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: fx.out, encoding: 'utf8' }).trim(), '1');
    assert.equal(existsSync(join(other.root, 'idx')), false);
  } finally { cleanup(fx); cleanup(other); }
});

test('docs/*.jpg and docs/mockups are excluded', () => {
  const fx = makeRepo({ extra: { 'docs/ref.jpg': 'jpg', 'docs/mockups/m.html': '<p>x</p>', 'docs/guide.md': '# g\n' } });
  try {
    assert.equal(run(fx.repo, fx.out).status, 0);
    assert.equal(existsSync(join(fx.out, 'docs', 'ref.jpg')), false);
    assert.equal(existsSync(join(fx.out, 'docs', 'mockups')), false);
    assert.equal(existsSync(join(fx.out, 'docs', 'guide.md')), true);
  } finally { cleanup(fx); }
});

// Each planted value is built from pieces, so this test file never matches the scan itself.
const WIDE = {
  'telegram.txt': '123456789' + ':' + 'AAH' + 'x'.repeat(32),
  'aws.txt': 'AKIA' + 'ABCDEFGH12345678',
  'ghpat.txt': 'github' + '_pat_' + 'A1b2C3d4E5f6G7h8I9j0K1',
  'gho.txt': 'gho' + '_' + 'A1b2C3d4E5f6G7h8I9j0K1l2',
  'ghs.txt': 'ghs' + '_' + 'A1b2C3d4E5f6G7h8I9j0K1l2',
  'ghu.txt': 'ghu' + '_' + 'A1b2C3d4E5f6G7h8I9j0K1l2',
  'slack.txt': 'xox' + 'b-' + '1234567890-abcdefghij',
  'google.txt': 'AIza' + 'Sy' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6q7r',
  'linear.txt': 'lin_' + 'api_' + 'A1b2C3d4E5f6G7h8I9j0K1l2',
  'jwt.txt': 'eyJ' + 'hbGciOiJIUzI1NiJ9' + '.eyJ' + 'zdWIiOiIxMjM0NTY3ODkwIn0' + '.abc_DEF-123',
  'openai-proj.txt': 'sk-' + 'proj-' + 'A1b2C3d4E5f6_G7h8I9j0-K1l2',
  'openai-svc.txt': 'sk-' + 'svcacct-' + 'A1b2C3d4E5f6G7h8I9j0K1l2',
  'stripe-live.txt': 'sk' + '_live_' + 'A1b2C3d4E5f6G7h8I9j0K1l2',
  'stripe-restricted.txt': 'rk' + '_test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2',
  'airtable.txt':'pat' + 'A1b2C3d4E5f6G7' + '.' + 'a1b2c3d4'.repeat(8),
};

test('every widened secret pattern is caught, each in its own file', () => {
  const fx = makeRepo({ extra: Object.fromEntries(Object.entries(WIDE).map(([n, v]) => [`src/${n}`, `x = "${v}"\n`])) });
  try {
    const r = run(fx.repo, fx.out);
    assert.equal(r.status, 1);
    for (const n of Object.keys(WIDE)) assert.match(r.stdout, new RegExp(`secret pattern in tree: src/${n.replace('.', '\\.')}`), n);
  } finally { cleanup(fx); }
});

test('a key body after a header fails even when the header is on the allowlist', () => {
  const header = '-----BEGIN RSA ' + 'PRIVATE KEY-----';
  const body = 'MIIEowIBAAKCAQEA' + 'x1y2z3'.repeat(12);
  const allow = allowFile([{ path: 'src/key-copy.txt', match: ['BEGIN RSA ', 'PRIVATE KEY'] }]);
  const fx = makeRepo({ extra: { 'src/key-copy.txt': `${header}\n${body}\n-----END RSA PRIVATE KEY-----\n`, 'bin/snapshot-allow.json': allow } });
  try {
    const r = run(fx.repo, fx.out);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /private key body after a key header in tree: src\/key-copy\.txt/);
  } finally { cleanup(fx); }
});

test('key body: a JSON-escaped key is caught, and 5000 crafted lines finish fast', () => {
  const header = '-----BEGIN RSA ' + 'PRIVATE KEY-----';
  const body = 'MIIEowIBAAKCAQEA' + 'x1y2z3'.repeat(12);
  const fx = makeRepo({ extra: { 'src/k.json': JSON.stringify({ key: `${header}\n${body}\n` }) } });
  try {
    const r = run(fx.repo, fx.out);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /private key body after a key header in tree: src\/k\.json/);
  } finally { cleanup(fx); }
  const re = new RegExp(KEY_BODY_PATTERN);
  const crafted = ('BEGIN ' + 'A '.repeat(30) + '\n' + '-----BEGIN ' + 'A '.repeat(20) + 'PRIVATE KEY-----\nshort\n\n').repeat(5000 / 3);
  const t0 = Date.now();
  assert.equal(re.test(crafted), false);
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
});

test('a project list of only exempt names, or of folders that are not projects, refuses (exit 2) and writes nothing', () => {
  const fx = makeRepo();
  try {
    const only = join(fx.root, 'only');
    for (const n of ['argent-safehouse', 'DAVEENDEV']) { mkdirSync(join(only, n), { recursive: true }); writeFileSync(join(only, n, 'state.md'), 's'); }
    const noFiles = join(fx.root, 'nofiles');
    mkdirSync(join(noFiles, 'random-folder'), { recursive: true });
    for (const dir of [only, noFiles]) {
      const r = spawnSync(process.execPath, [SCRIPT, fx.out, '--projects-from', dir], { cwd: fx.repo, encoding: 'utf8' });
      assert.equal(r.status, 2, r.stdout + r.stderr);
      assert.equal(existsSync(fx.out), false);
    }
  } finally { cleanup(fx); }
});

test('an invalid allowlist file refuses (exit 2) before any output is written', () => {
  const fx = makeRepo({ extra: { 'bin/snapshot-allow.json': '{ not json' } });
  try {
    const r = run(fx.repo, fx.out);
    assert.equal(r.status, 2);
    assert.equal(existsSync(fx.out), false);
  } finally { cleanup(fx); }
});

test('a path planted inside a fake png (binary) is found', () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]), Buffer.from('tEXt Source ' + 'C:\\Users\\' + 'bob' + '\\pics\\a.psd'), Buffer.from([0x00, 0x01])]);
  const fx = makeRepo({ extra: { 'docs/shot.png': png } });
  try {
    const r = run(fx.repo, fx.out);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /personal data: docs\/shot\.png/);
  } finally { cleanup(fx); }
});

test('a secret and a path inside UTF-16 files (LE and BE, with BOM) are found', () => {
  const key = 'sk-' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
  const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`$k = "${key}"\r\n`, 'utf16le')]);
  const be = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('cd ' + 'C:\\Users\\' + 'bob\r\n', 'utf16le').swap16()]);
  const fx = makeRepo({ extra: { 'scripts/a.ps1': le, 'scripts/b.ps1': be } });
  try {
    const r = run(fx.repo, fx.out);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /secret pattern in tree: scripts\/a\.ps1/);
    assert.match(r.stdout, /personal data: scripts\/b\.ps1/);
  } finally { cleanup(fx); }
});

test('an odd-length UTF-16 BE file does not crash the scan and is still scanned', () => {
  const even = Buffer.from('cd ' + 'C:\\Users\\' + 'bob\r\n', 'utf16le').swap16();
  const odd = Buffer.concat([Buffer.from([0xfe, 0xff]), even, Buffer.from([0x41])]);
  assert.equal(odd.length % 2, 1);
  const fx = makeRepo({ extra: { 'scripts/odd.ps1': odd } });
  try {
    const r = run(fx.repo, fx.out);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /personal data: scripts\/odd\.ps1/);
  } finally { cleanup(fx); }
});

test('.env variants and key files are excluded', () => {
  const gone = ['.env', '.env.local', '.env.production', 'cfg/.env.staging', 'certs/site.pem', 'certs/site.key', 'ssh/id_rsa', 'ssh/id_rsa.pub', 'certs/b.pfx'];
  const fx = makeRepo({ extra: Object.fromEntries(gone.map((p) => [p, 'x\n'])) });
  try {
    assert.equal(run(fx.repo, fx.out).status, 0);
    for (const p of gone) assert.equal(existsSync(join(fx.out, ...p.split('/'))), false, p);
  } finally { cleanup(fx); }
});

test('personal data: owner names and real user folders fail; neutral names pass; allowlisted pairs pass', () => {
  const me = 'dave' + 'serford';
  const pathOf = (root, name) => root + name;
  const bad = {
    'docs/a.md': `contact ${me}@example.com\n`,
    'docs/b.md': pathOf('C:\\Users\\', 'bob') + '\\x\n',
    'docs/c.md': pathOf('see /Users/', 'bob') + '/x\n',
    'docs/d.md': pathOf('see /ho' + 'me/', 'bob') + '/x\n',
    'docs/e.md': pathOf('C:\\\\Users\\\\', 'bob') + '\n',
    'docs/f.md': pathOf('D:/Users/', 'bob') + '/x\n',
    'docs/g.md': pathOf('Z:\\Documents and Settings\\', 'bob') + '\n',
    'docs/h.md': 'cd ' + '~' + 'bob' + '/work\n',
  };
  const fx = makeRepo({ extra: bad });
  try {
    const r = run(fx.repo, fx.out);
    assert.equal(r.status, 1);
    for (const f of Object.keys(bad)) assert.match(r.stdout, new RegExp(`personal data: ${f.replace('.', '\\.')}`), f);
    assert.equal(r.stdout.includes(me), false, 'the personal value is never printed');
  } finally { cleanup(fx); }
  const ok = {
    'docs/ok.md': pathOf('C:\\Users\\', 'alice') + ' ' + pathOf('/Users/', 'user') + ' ' + pathOf('/ho' + 'me/', 'you') + ' ' + pathOf('/ho' + 'me/', 'example') + '/x\n',
    'docs/listed.md': pathOf('/ho' + 'me/', 'runner') + '/work\n',
    'bin/snapshot-allow.json': allowFile([{ path: 'docs/listed.md', match: ['/ho' + 'me/', 'runner'] }]),
  };
  const fx2 = makeRepo({ extra: ok });
  try {
    const r = run(fx2.repo, fx2.out);
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /allowlist entries: 1 \(used 1\)/);
  } finally { cleanup(fx2); }
});

test('fails on a private key header', () => {
  const fx = makeRepo({ extra: { 'src/key.txt': '-----' + 'BEGIN RSA ' + 'PRIVATE KEY' + '-----\n' } });
  try {
    assert.equal(run(fx.repo, fx.out).status, 1);
  } finally { cleanup(fx); }
});

test('fails on a planted private project name, in content and in a path', () => {
  const fx = makeRepo({ extra: { 'docs/notes.md': 'We built this for Alpha-Client last year.\n', 'docs/alpha-client-guide.md': 'x\n' } });
  try {
    const r = run(fx.repo, fx.out);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /private project name in file content: docs\/notes\.md/);
    assert.match(r.stdout, /private project name in path: docs\/alpha-client-guide\.md/);
  } finally { cleanup(fx); }
});

test('a private name only as part of a longer word is not a hit (whole word)', () => {
  const fx = makeRepo({ extra: { 'docs/notes.md': 'alpha-clients and xalpha-client are other words.\n' } });
  try {
    assert.equal(run(fx.repo, fx.out).status, 0);
  } finally { cleanup(fx); }
});

test('argent-safehouse and DAVEENDEV are exempt from the private-name scan', () => {
  const fx = makeRepo({ extra: { 'docs/about.md': 'Argent-Safehouse by daveendev, DaveenDev/argent-safehouse.\n' } });
  try {
    const r = run(fx.repo, fx.out);
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /Private project names checked: 1 /);
  } finally { cleanup(fx); }
});

test('reports a README URL mismatch without failing or changing anything', () => {
  const fx = makeRepo({ extra: { 'README.md': 'git clone https://github.com/someone/else\n' } });
  try {
    const r = run(fx.repo, fx.out);
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /URL MISMATCH/);
    assert.match(readFileSync(join(fx.out, 'README.md'), 'utf8'), /someone\/else/);
  } finally { cleanup(fx); }
});

// The snapshot overlays desktop/seed/dossier/rules.md over dossier/rules.md, and tests/standing-orders.test.mjs
// reads dossier/rules.md. Keep the seed carrying the text that test needs, so a clone of the snapshot passes it.
test('the seed rules.md carries the mission protocol text standing-orders.test.mjs requires', () => {
  const seed = readFileSync(fileURLToPath(new URL('../desktop/seed/dossier/rules.md', import.meta.url)), 'utf8').replace(/\s+/g, ' ');
  for (const heading of ['## Mission protocol', '## state.md template', '## project.md template', '## board.md: the Mission Board', '## missions/M-NNN.md: mission files']) {
    assert.ok(seed.includes(heading), `seed rules.md lacks "${heading}"`);
  }
  assert.match(seed, /\*\*No Case Officer available\*\* means its agent file is not installed or spawning it fails\./);
  assert.match(seed, /say in your report that you used this fallback and why/);
  assert.match(seed, /A denied Case Officer write is not "unavailable": never make that write for it with the CLI\./);
  assert.match(seed, /only within your execution decisions \(`boss-profile\.md`\) and step 5 above/);
});

test('the seed rules.md cross-references resolve in the seed roster.md and boss-profile.md', () => {
  const read = (f) => readFileSync(fileURLToPath(new URL(`../desktop/seed/dossier/${f}`, import.meta.url)), 'utf8').replace(/\s+/g, ' ');
  const roster = read('roster.md'), profile = read('boss-profile.md'), rules = read('rules.md');
  // rules.md names "Standard mission flow" and "Who writes what" in roster.md, and execution decisions in boss-profile.md.
  assert.ok(rules.includes('"Standard mission flow" and "Who writes what" in `roster.md`'));
  assert.ok(roster.includes('## Standard mission flow') && roster.includes('### Who writes what'));
  assert.match(roster, /\| \*\*Case Officer\*\* \|/);
  assert.match(roster, /Handler -> Case Officer -> Operatives/);
  assert.doesNotMatch(roster, /Handler reads `projects\/<project>\/state\.md`/, 'the old flow without a Case Officer step is gone');
  assert.ok(profile.includes('## Execution vs strategic decisions'));
  assert.ok(profile.includes('**Execution decisions are the Handler\'s.**') && profile.includes('**Strategic decisions are the boss\'s.**'));
  // No author text: dates, case or pattern ids, author lesson ids.
  for (const [name, text] of [['rules.md', rules], ['roster.md', roster], ['boss-profile.md', profile]]) {
    assert.doesNotMatch(text, /\b20\d\d-\d\d-\d\d\b|\bB-\d+\b|\bP-\d\d\b|\bL-0[3-9]\b|\bM-0\d\d\b/, `${name} carries author text`);
  }
});
