#!/usr/bin/env node
// Clean public snapshot: builds the tree that may be published (docs/PUBLISHING.md section 1) in an
// empty folder OUTSIDE the repo, from tracked files of HEAD only, with the Dossier as empty templates,
// one fresh commit, and secret and private-name scans. Local only: no network, no push, and the
// source repo is only read (git cat-file, ls-tree, rev-parse), never written.
//   node bin/snapshot.mjs <output-folder> [--projects-from <dossier/projects folder>]   (run inside the repo checkout)
// Exit codes: 0 clean, 1 a scan found something, 2 refused or failed (nothing trusted).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// Paths left out of the snapshot. A pattern without a slash matches any path segment; one with a slash is
// anchored at the repo root and also matches everything below a matching folder. `*` stays inside one segment.
export const EXCLUSIONS = [
  { pattern: 'dossier/projects', why: 'every project folder: states, boards, missions of the boss\'s other projects' },
  { pattern: 'dossier/drafts', why: 'unfinished private skill drafts' },
  { pattern: 'dossier/handoffs', why: 'design handoff specs written for the boss\'s other projects' },
  { pattern: 'dossier/*.bak', why: 'backup copies of dossier files' },
  { pattern: 'dossier/linear-sync.md', why: 'the boss\'s private workflow note; it names other projects and has no seed template' },
  { pattern: 'docs/*.jpg', why: 'design reference images; one is a screenshot of a commercial game and must not ship' },
  { pattern: 'docs/mockups', why: 'HTML mockups that name the boss\'s local folders' },
  { pattern: '.omc', why: 'local tool state' },
  { pattern: '.plans', why: 'future plans written by the boss; tracked although .gitignore lists it' },
  { pattern: '.internal', why: 'internal patches and notes' },
  { pattern: '.claude', why: 'local Claude Code settings' },
  { pattern: 'graphify-out', why: 'knowledge graph built over the whole repo, dossier included' },
  { pattern: 'project-board.md', why: 'private board export' },
  { pattern: 'manual-missions-todelete', why: 'scratch mission files' },
  { pattern: 'docs/ux-walkthrough-*', why: 'private walkthrough notes' },
  { pattern: 'docs/SENDOFF*', why: 'private send-off notes' },
  { pattern: 'docs/superpowers', why: 'private plans' },
  { pattern: 'docs/handler-todo.md', why: 'Handler to-do file' },
  { pattern: 'desktop/.stage', why: 'desktop build staging folder' },
  { pattern: '*.stackdump', why: 'crash dumps' },
  { pattern: 'handler-todo.json', why: 'Handler to-do data' },
  { pattern: '.argent-token', why: 'the Wire token' },
  { pattern: '.argent-console.json', why: 'local console data' },
  { pattern: '.argent', why: 'local exports' },
  { pattern: '.covers', why: 'Covers (worktrees)' },
  { pattern: 'node_modules', why: 'installed packages' },
  { pattern: '*.log', why: 'logs' },
  { pattern: '.env*', why: 'environment files (.env, .env.local, .env.production, ...): secrets' },
  { pattern: '*.pem', why: 'key and certificate files' },
  { pattern: '*.key', why: 'private key files' },
  { pattern: 'id_rsa*', why: 'SSH private keys' },
  { pattern: '*.pfx', why: 'certificate bundles with private keys' },
  { pattern: 'secrets', why: 'secrets folder' },
  { pattern: '.git', why: 'never carry git metadata from the source (nested repos, submodule folders)' },
];

// Folder names under the real dossier/projects/ that may appear in the snapshot (compared lowercase).
export const EXEMPT_NAMES = [
  'argent-safehouse', // the repo's own name: README, package.json, URL
  'daveendev',        // the boss's public handle: README, LICENSE, repo URL
];

// Real-value patterns: any hit fails the run (docs/PUBLISHING.md section 4).
export const SECRET_PATTERNS = [
  'sk-[A-Za-z0-9_-]{20,}',                      // OpenAI and similar keys, incl. sk-proj- and sk-svcacct-
  '[sr]k_(live|test)_[A-Za-z0-9]{20,}',         // Stripe secret and restricted keys
  'sk-ant-[A-Za-z0-9_-]{20,}', // Anthropic keys have hyphens after sk-, which the pattern above cannot match
  'ghp_[A-Za-z0-9]{20,}',
  'BEGIN [A-Z ]*PRIVATE KEY',
  '[0-9]{8,10}:[A-Za-z0-9_-]{35}',              // Telegram bot token
  'AKIA[0-9A-Z]{16}',                           // AWS access key id
  'github_pat_[A-Za-z0-9_]{22,}',               // GitHub fine-grained token
  'gh[ousr]_[A-Za-z0-9]{20,}',                  // GitHub OAuth, user, server and refresh tokens
  'xox[baprs]-[A-Za-z0-9-]{10,}',               // Slack tokens
  'AIza[0-9A-Za-z_-]{35}',                      // Google API key
  'lin_api_[A-Za-z0-9]{20,}',                   // Linear API key
  'eyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]*', // JWT
  'pat[A-Za-z0-9]{14}\\.[a-f0-9]{64}',          // Airtable personal access token
];
// A key body (first base64 line, 40+ characters) right after a private key header: never allowlistable.
export const KEY_BODY_PATTERN = 'BEGIN [A-Z ]*PRIVATE KEY-*(?:\\s|\\\\n)+(?:[^\\r\\n]*\\r?\\n){0,3}[A-Za-z0-9+/=]{40,}';

// Personal data that must never ship (hard failures; allowlist pairs only).
export const PERSONAL_PATTERNS = [
  'dave' + 'endev07',   // split so this file does not match itself
  'dave' + 'serford',
  // a user folder of a real person (checked against PERSONAL_NAMES_OK): <any drive>:\Users\<name> (either slash,
  // escaped backslashes too), <drive>:\Documents and Settings\<name>, /Users/<name>, /home/<name>
  '(?:[A-Za-z]:(?:\\\\{1,4}|/)(?:Users|Documents and Settings)(?:\\\\{1,4}|/)|/Users/|/home/)([A-Za-z0-9._-]+)',
  // a tilde, then a user name, then a slash (another user's home)
  '(?<![A-Za-z0-9_~.])~([A-Za-z][A-Za-z0-9._-]*)(?=/)',
];
export const PERSONAL_NAMES_OK = ['alice', 'user', 'you', 'example'];
// Broad pattern: only counted per file and reported, never fails.
export const BROAD_PATTERN = '(api[_-]?key|secret|token|password)';

// Reviewable exceptions to the secret patterns: fake values in test fixtures. Read from the snapshot's own copy
// of this file, a list of { path, match: [parts], why }. `match` is split into parts, joined on load, so the list
// does not match the patterns itself. A hit passes only when its exact (path, matched text) pair is listed; a
// listed pair that no longer matches anything is stale and fails the run.
export const ALLOWLIST_PATH = 'bin/snapshot-allow.json';
export const EXPECTED_REPO_URL = 'https://github.com/DaveenDev/argent-safehouse';
export const COMMIT_MESSAGE = 'Initial public snapshot';
const SEED_DIR = 'desktop/seed/dossier';
const GIT_IDENTITY = ['-c', 'user.name=Argent', '-c', 'user.email=argent@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false'];

class Refusal extends Error {}

// Every GIT_* variable (GIT_DIR, GIT_INDEX_FILE, GIT_WORK_TREE, ...) is dropped, so a caller's environment can never
// point git at another repo; only the neutral author and committer identity is kept.
const KEEP_GIT_ENV = /^GIT_(AUTHOR|COMMITTER)_(NAME|EMAIL)$/;
export function cleanGitEnv(base) {
  return Object.fromEntries(Object.entries(base).filter(([k]) => !/^GIT_/i.test(k) || KEEP_GIT_ENV.test(k)));
}
function git(cwd, args, opts = {}) {
  const { env, ...rest } = opts;
  return execFileSync('git', ['--no-optional-locks', ...args], {
    cwd, maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...rest,
    env: cleanGitEnv({ ...process.env, ...env }),
  });
}
const gitText = (cwd, args) => git(cwd, args, { encoding: 'utf8' }).trim();

function globToRegExp(glob) {
  const body = glob.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*');
  return new RegExp(`^${body}$`);
}

/** The first exclusion that removes this tracked path, or null. */
export function excludedBy(path, rules = EXCLUSIONS) {
  const parts = path.split('/');
  for (const rule of rules) {
    const re = globToRegExp(rule.pattern);
    if (!rule.pattern.includes('/')) {
      if (parts.some((p) => re.test(p))) return rule;
    } else {
      for (let i = 1; i <= parts.length; i++) if (re.test(parts.slice(0, i).join('/'))) return rule;
    }
  }
  return null;
}

const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);

/** realpath of the deepest existing ancestor, plus the not-yet-existing rest. */
function realResolve(p) {
  let cur = resolve(p);
  const rest = [];
  while (!existsSync(cur)) {
    const up = dirname(cur);
    if (up === cur) break;
    rest.unshift(cur.slice(up.length).replace(/^[\\/]+/, ''));
    cur = up;
  }
  return join(realpathSync(cur), ...rest);
}

function checkOutput(repoRoot, outArg) {
  if (!outArg) throw new Refusal('Usage: node bin/snapshot.mjs <output-folder>');
  const out = realResolve(outArg);
  const root = realpathSync(repoRoot);
  const rel = relative(norm(root), norm(out));
  if (rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))) {
    throw new Refusal(`Refused: the output folder is inside the repo (${out}). Choose a folder outside ${root}.`);
  }
  if (existsSync(out)) {
    if (!statSync(out).isDirectory()) throw new Refusal(`Refused: ${out} exists and is not a folder.`);
    if (readdirSync(out).length > 0) throw new Refusal(`Refused: ${out} is not empty. Use an empty or missing folder.`);
  }
  return out;
}

/** Tracked blobs of HEAD: [{ path, mode, sha }], with symlinks and submodules counted as skipped. */
function listTracked(repoRoot) {
  const raw = git(repoRoot, ['ls-tree', '-r', '-z', 'HEAD']).toString('utf8');
  const files = [];
  let skipped = 0;
  for (const entry of raw.split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    const [mode, type, sha] = entry.slice(0, tab).split(' ');
    if (type !== 'blob' || mode === '120000') { skipped++; continue; }
    files.push({ path: entry.slice(tab + 1), mode, sha });
  }
  return { files, skipped };
}

/** Contents of blobs through one `git cat-file --batch` call (no shell, shas on stdin). */
function readBlobs(repoRoot, files) {
  const input = files.map((f) => f.sha).join('\n') + '\n';
  const buf = git(repoRoot, ['cat-file', '--batch'], { input });
  const out = new Map();
  let pos = 0;
  for (const f of files) {
    const nl = buf.indexOf(0x0a, pos);
    const head = buf.toString('utf8', pos, nl).split(' ');
    if (head[1] !== 'blob') throw new Error(`cat-file: unexpected ${head.join(' ')}`);
    const size = Number(head[2]);
    out.set(f.path, buf.subarray(nl + 1, nl + 1 + size));
    pos = nl + 1 + size + 1;
  }
  return out;
}

// Names come from the checkout's dossier/projects/ (working tree, so untracked project folders count too), or from
// --projects-from <folder> when the snapshot is built from a Cover that has only the tracked ones.
function privateNames(repoRoot, projectsFrom) {
  const dir = projectsFrom ? resolve(projectsFrom) : join(repoRoot, 'dossier', 'projects');
  const hint = projectsFrom ? '--projects-from' : 'dossier/projects/ of this checkout (use --projects-from <folder>)';
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    throw new Refusal(`Refused: the private-name list needs a folder of project folders, and ${dir} is not one (${hint}).`);
  }
  const all = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  if (all.length === 0) {
    throw new Refusal(`Refused: ${dir} has no project folders, so the private-name scan would check nothing (${hint}).`);
  }
  if (!all.some((n) => ['state.md', 'project.md'].some((f) => existsSync(join(dir, n, f))))) {
    throw new Refusal(`Refused: no folder in ${dir} has a state.md or project.md, so it does not look like dossier/projects/ (${hint}).`);
  }
  const names = all.filter((n) => !EXEMPT_NAMES.includes(n.toLowerCase()));
  if (names.length === 0) {
    throw new Refusal(`Refused: ${dir} holds only exempt names (${EXEMPT_NAMES.join(', ')}), so the private-name scan would check nothing (${hint}).`);
  }
  return names;
}

function loadAllowlist(data) {
  if (!data) return [];
  let list;
  try { list = JSON.parse(data.toString('utf8')); } catch { throw new Refusal(`Refused: ${ALLOWLIST_PATH} is not valid JSON.`); }
  if (!Array.isArray(list)) throw new Refusal(`Refused: ${ALLOWLIST_PATH} must be a JSON array.`);
  return list.map((e) => {
    const parts = Array.isArray(e.match) ? e.match : [e.match];
    if (typeof e.path !== 'string' || parts.some((s) => typeof s !== 'string' || !s)) {
      throw new Refusal(`Refused: ${ALLOWLIST_PATH} entries need a path and a match (string or list of strings).`);
    }
    return { path: e.path, match: parts.join('') };
  });
}

/** [] for most files; the UTF-16 decoding of a file that starts with a UTF-16 byte order mark. */
function utf16View(data) {
  if (data.length >= 2 && data[0] === 0xff && data[1] === 0xfe) return [data.subarray(2).toString('utf16le')];
  if (data.length >= 2 && data[0] === 0xfe && data[1] === 0xff) {
    const b = data.subarray(2, data.length - (data.length % 2)); // swap16 throws on an odd length
    return [Buffer.from(b).swap16().toString('utf16le')];
  }
  return [];
}

const nameRegExp =(name) => new RegExp(`(?<![A-Za-z0-9_])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_])`, 'i');

export function runSnapshot({ cwd = process.cwd(), out: outArg, projectsFrom, write = (s) => process.stdout.write(s + '\n') } = {}) {
  const lines = [];
  const say = (s = '') => { lines.push(s); write(s); };
  let repoRoot;
  try {
    repoRoot = resolve(gitText(cwd, ['rev-parse', '--show-toplevel']));
    gitText(repoRoot, ['rev-parse', '--verify', 'HEAD']);
  } catch {
    throw new Refusal('Refused: run this from inside a git repo that has a commit.');
  }
  const out = checkOutput(repoRoot, outArg);
  const names = privateNames(repoRoot, projectsFrom); // refuses before anything is written

  // 1. Tracked files of HEAD, minus exclusions.
  const { files: tracked, skipped } = listTracked(repoRoot);
  const removed = new Map(); // pattern -> count
  const kept = [];
  for (const f of tracked) {
    const rule = excludedBy(f.path);
    if (rule) removed.set(rule.pattern, (removed.get(rule.pattern) || 0) + 1);
    else kept.push(f);
  }
  const blobs = readBlobs(repoRoot, kept);
  const tree = new Map(kept.map((f) => [f.path, blobs.get(f.path)]));

  // 2. Overlay the seed templates over dossier/.
  const seed = new Map();
  for (const [p, data] of tree) if (p.startsWith(SEED_DIR + '/')) seed.set(p.slice(SEED_DIR.length + 1), data);
  for (const [name, data] of seed) tree.set(`dossier/${name}`, data);

  const allow = loadAllowlist(tree.get(ALLOWLIST_PATH)); // an invalid file refuses before anything is written

  // 3. Write the tree and make the one commit.
  mkdirSync(out, { recursive: true });
  for (const [p, data] of tree) {
    const dest = join(out, ...p.split('/'));
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, data);
  }
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Argent', GIT_AUTHOR_EMAIL: 'argent@localhost',
    GIT_COMMITTER_NAME: 'Argent', GIT_COMMITTER_EMAIL: 'argent@localhost',
  };
  git(out, ['init', '--quiet'], { env });
  git(out, ['symbolic-ref', 'HEAD', 'refs/heads/main'], { env });
  git(out, [...GIT_IDENTITY, 'add', '-A'], { env });
  git(out, [...GIT_IDENTITY, 'commit', '--quiet', '-m', COMMIT_MESSAGE], { env });
  const commits = Number(gitText(out, ['rev-list', '--count', 'HEAD']));

  // 4. Report: files, dossier, exclusions.
  say(`Snapshot written to ${out}`);
  say(`Files: ${tree.size} (tracked in HEAD: ${tracked.length}; symlinks or submodules skipped: ${skipped})`);
  say(`Commits: ${commits}`);
  say('Dossier files:');
  const dossier = [...tree.keys()].filter((p) => p.startsWith('dossier/')).sort();
  let noTemplate = 0;
  const nonTemplate = []; // dossier files with no seed template: private notes could ship, so they fail the run
  for (const p of dossier) {
    const s = seed.get(p.slice('dossier/'.length));
    const isTemplate = s !== undefined && s.equals(tree.get(p));
    if (!isTemplate) noTemplate++;
    if (s === undefined) nonTemplate.push(p);
    say(`  ${p}: ${isTemplate ? 'template' : 'NOT a template (no file in ' + SEED_DIR + ')'}`);
  }
  say('Exclusions that removed something:');
  for (const rule of EXCLUSIONS) if (removed.has(rule.pattern)) say(`  ${rule.pattern}: ${removed.get(rule.pattern)} file(s)`);
  if (removed.size === 0) say('  (none)');

  // 5. Scans.
  const hits = nonTemplate.map((p) => `dossier file with no seed template: ${p} (add it to EXCLUSIONS or to ${SEED_DIR})`);
  const keyBodyRe = new RegExp(KEY_BODY_PATTERN);
  const personalRes = PERSONAL_PATTERNS.map((s) => new RegExp(s, 'gi'));
  const secretRes = SECRET_PATTERNS.map((s) => new RegExp(s, 'g'));
  const allowed = (path, text) => allow.some((a) => a.path === path && a.match === text);
  const used = new Set();
  const secretHit = (where, path, text) => {
    const entry = allow.find((a) => a.path === path && a.match === text);
    if (entry) used.add(entry);
    else hits.push(`secret pattern in ${where}: ${path} (value not printed; allowlist is ${ALLOWLIST_PATH})`);
  };
  const nameRes = names.map((n) => [n, nameRegExp(n)]);
  const broad = new RegExp(BROAD_PATTERN, 'gi');
  const broadCounts = [];
  for (const [p, data] of tree) {
    const text = data.toString('latin1');
    // Binary files are scanned as latin1 text too (image metadata may hold a path); a UTF-16 file (BOM found)
    // is also decoded as UTF-16 so a secret or path inside it is seen.
    const views = [text, ...utf16View(data)];
    for (const v of views) {
      for (const re of secretRes) {
        const seen = new Set(v.match(re) || []);
        for (const m of seen) secretHit('tree', p, m);
      }
      if (keyBodyRe.test(v)) hits.push(`private key body after a key header in tree: ${p} (never allowlisted)`);
    }
    for (const target of [...views, p]) {
      for (const re of personalRes) {
        for (const m of new Set([...target.matchAll(re)].map((x) => x[0] + '\u0000' + (x[1] ?? '')))) {
          const [whole, who] = m.split('\u0000');
          if (who && PERSONAL_NAMES_OK.includes(who.toLowerCase())) continue;
          secretHit('personal data', p, whole);
        }
      }
    }
    for (const [n, re] of nameRes) {
      if (views.some((v) => re.test(v))) hits.push(`private project name in file content: ${p} (${n})`);
      if (re.test(p)) hits.push(`private project name in path: ${p} (${n})`);
    }
    const c = (text.match(broad) || []).length;
    if (c) broadCounts.push([p, c]);
  }
  // Commits: git grep -o --null prints "<rev>:<path>", a NUL, then the match (a match may hold a colon).
  const grepArgs = ['grep', '-I', '-o', '--null', '-E',...SECRET_PATTERNS.flatMap((s) => ['-e', s])];
  const revs = gitText(out, ['rev-list', '--all']).split('\n').filter(Boolean);
  try {
    const res = git(out, [...grepArgs, ...revs, '--'], { encoding: 'utf8' });
    for (const l of res.split('\n').filter(Boolean)) {
      const nul = l.indexOf('\0');
      const path = l.slice(l.indexOf(':') + 1, nul), text = l.slice(nul + 1).replace(/\r$/, '');
      if (!allowed(path, text)) hits.push(`secret pattern in commit ${l.slice(0, 7)}: ${path} (value not printed)`);
    }
  } catch (e) {
    if (e.status !== 1) throw e; // 1 = no match
  }
  for (const a of allow) if (!used.has(a)) hits.push(`stale allowlist entry (no longer matches): ${a.path}`);
  if (commits !== 1) hits.push(`expected exactly 1 commit, found ${commits}`);

  say(`Private project names checked: ${names.length} (exempt: ${EXEMPT_NAMES.join(', ')})`);
  say(`Secret patterns checked over tree and ${revs.length} commit(s): ${SECRET_PATTERNS.length}; allowlist entries: ${allow.length} (used ${used.size})`);
  say(`Broad pattern ${BROAD_PATTERN}: ${broadCounts.length} file(s), ${broadCounts.reduce((a, [, c]) => a + c, 0)} match(es) (report only)`);
  for (const [p, c] of broadCounts.sort((a, b) => b[1] - a[1]).slice(0, 40)) say(`  ${c}\t${p}`);
  if (broadCounts.length > 40) say(`  ... ${broadCounts.length - 40} more file(s)`);

  // 6. Package facts (report only).
  const pkgRaw = tree.get('package.json');
  let pkg = {};
  try { pkg = JSON.parse(pkgRaw.toString('utf8')); } catch { /* reported below */ }
  const readme = tree.get('README.md')?.toString('utf8') || '';
  const clone = (readme.match(/git clone\s+(\S+)/) || [])[1] || '(no clone line found)';
  const clean = (u) => String(u || '').replace(/^git\+/, '').replace(/\.git$/, '');
  const repoUrl = pkg.repository?.url;
  const match = clean(clone) === EXPECTED_REPO_URL && clean(repoUrl) === EXPECTED_REPO_URL;
  say(`README clone URL: ${clone}`);
  say(`package.json repository.url: ${repoUrl}`);
  say(match ? `URLs match ${EXPECTED_REPO_URL}` : `URL MISMATCH (expected ${EXPECTED_REPO_URL}); nothing changed`);
  say(`package.json private: ${pkg.private}`);
  say(`Dossier files that are not templates: ${noTemplate}`);

  if (hits.length) {
    say(`SCAN FAILED: ${hits.length} hit(s)`);
    for (const h of hits) say(`  ${h}`);
    return { exitCode: 1, lines, hits, commits, out };
  }
  say('Scans clean.');
  return { exitCode: 0, lines, hits, commits, out };
}

function main() {
  try {
    const args = process.argv.slice(2);
    const i = args.indexOf('--projects-from');
    let projectsFrom;
    if (i >= 0) {
      projectsFrom = args[i + 1];
      if (!projectsFrom || projectsFrom.startsWith('--')) throw new Refusal('Refused: --projects-from needs a folder.');
      args.splice(i, 2);
    }
    const bad = args.find((a) => a.startsWith('--'));
    if (bad) throw new Refusal(`Refused: unknown option ${bad}. Usage: node bin/snapshot.mjs <output-folder> [--projects-from <folder>]`);
    if (args.length > 1) throw new Refusal('Refused: give exactly one output folder.');
    const { exitCode } = runSnapshot({ out: args[0], projectsFrom });
    process.exit(exitCode);
  } catch (e) {
    console.error(e instanceof Refusal ? e.message : `Snapshot failed: ${e.message}`);
    process.exit(2);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
