// Read-only Git facts for the Work Registry. Git is the authority: nothing here is persisted.
// Safety: execFile only (no shell), fixed argv built in code, 5 s timeout, windowsHide. A branch name is validated
// (validBranch) before it reaches any argv and never starts with a dash. Reads are cached for 3 s per repo + argv.
import { execFileSync } from 'node:child_process';
import { resolve, dirname, basename } from 'node:path';

export const TIMEOUT_MS = 5000;
export const CACHE_TTL_MS = 3000;
const MIN_LEFT_MS = 50;           // under this much time left (deadlineAt), do not start git
const BRANCH_RE = /^[\w./-]+$/;
const SHA_RE = /^[0-9a-f]{40,64}$/;
const FILES_MAX = 100;            // squash probe: more touched files than this is not probed
const LIST_MAX = 200;             // dirty-file lists kept per snapshot

export class GitError extends Error {
  constructor(message, code) { super(message); this.name = 'GitError'; this.code = code; }
}

/** A branch name that is safe in argv and in a file name: ASCII word chars . / -, no leading dash, no odd ref syntax. */
export function validBranch(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 200 && BRANCH_RE.test(name)
    && !name.startsWith('-') && !name.startsWith('/') && !name.endsWith('/') && !name.endsWith('.') && !name.endsWith('.lock')
    && !name.includes('..') && !name.includes('//') && !name.includes('/.') && !name.startsWith('.');
}

export const validSha = (s) => typeof s === 'string' && SHA_RE.test(s);

/** Parse `git status --porcelain=v2 --branch -z` output. Exported for tests. */
export function parseStatus(out) {
  const r = { head: null, branch: null, upstream: null, ahead: null, behind: null, staged: [], modified: [], untracked: [], conflicted: [] };
  const parts = String(out).split('\0');
  const add = (xy, path) => { if (xy[0] !== '.') r.staged.push(path); if (xy[1] !== '.') r.modified.push(path); };
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    if (p.startsWith('# ')) {
      const [, key, ...v] = p.split(' ');
      if (key === 'branch.oid') r.head = v[0] === '(initial)' ? null : v[0];
      else if (key === 'branch.head') r.branch = v[0] === '(detached)' ? null : v.join(' ');
      else if (key === 'branch.upstream') r.upstream = v.join(' ');
      else if (key === 'branch.ab') { r.ahead = Number(v[0].slice(1)); r.behind = Number(v[1].slice(1)); }
    } else if (p[0] === '1') { const f = p.split(' '); add(f[1], f.slice(8).join(' ')); }
    else if (p[0] === '2') { const f = p.split(' '); add(f[1], f.slice(9).join(' ')); i++; }   // the next token is the old path
    else if (p[0] === 'u') { const f = p.split(' '); const path = f.slice(10).join(' '); r.conflicted.push(path); r.modified.push(path); }
    else if (p[0] === '?') r.untracked.push(p.slice(2));
  }
  for (const k of ['staged', 'modified', 'untracked', 'conflicted']) r[k] = [...new Set(r[k])].sort().slice(0, LIST_MAX);
  return r;
}

/** Parse `git worktree list --porcelain`. */
export function parseWorktrees(out) {
  return String(out).split(/\r?\n\r?\n/).map((blk) => {
    const w = { path: null, head: null, branch: null, detached: false, bare: false };
    for (const line of blk.split(/\r?\n/)) {
      if (line.startsWith('worktree ')) w.path = line.slice(9);
      else if (line.startsWith('HEAD ')) w.head = line.slice(5);
      else if (line.startsWith('branch ')) w.branch = line.slice(7).replace(/^refs\/heads\//, '');
      else if (line === 'detached') w.detached = true;
      else if (line === 'bare') w.bare = true;
    }
    return w;
  }).filter((w) => w.path);
}

/** One Git facts reader. ttlMs 0 turns the cache off (tests, and any read that must be fresh). */
export function createGitFacts({ ttlMs = CACHE_TTL_MS, timeoutMs = TIMEOUT_MS, now = Date.now, deadlineAt = null } = {}) {
  const cache = new Map();

  // deadlineAt (epoch ms, optional): a hard end for ALL git work of this reader. Each call gets the time left (at most
  // timeoutMs); with under MIN_LEFT_MS left no git is spawned at all. A sync call cannot be interrupted, so this is how a
  // caller's budget stays real.
  function exec(cwd, args, okCodes = [0]) {
    let budget = timeoutMs;
    if (deadlineAt != null) {
      const left = deadlineAt - now();
      if (left < MIN_LEFT_MS) throw new GitError('git skipped: out of time', 'ETIMEDOUT');
      budget = Math.min(timeoutMs, left);
    }
    try {
      const stdout = execFileSync('git', args, {
        cwd, timeout: budget, windowsHide: true, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
      });
      return { code: 0, stdout };
    } catch (err) {
      if (typeof err.status === 'number' && okCodes.includes(err.status)) return { code: err.status, stdout: String(err.stdout ?? '') };
      if (err.code === 'ENOENT') throw new GitError('git is not available here (or the folder does not exist)', 'ENOENT');
      if (err.code === 'ETIMEDOUT' || err.killed) throw new GitError(`git took longer than ${budget} ms`, 'ETIMEDOUT');
      throw new GitError(`git ${args[0]} failed: ${String(err.stderr ?? err.message).trim().split('\n')[0]}`, 'EGIT');
    }
  }

  /** Cached read. */
  function read(cwd, args, okCodes) {
    const key = `${cwd}\0${args.join('\0')}`;
    const hit = cache.get(key);
    if (ttlMs > 0 && hit && now() - hit.at < ttlMs) return hit.value;
    const value = exec(cwd, args, okCodes);
    if (ttlMs > 0) cache.set(key, { at: now(), value });
    return value;
  }

  const need = (b) => { if (!validBranch(b)) throw new GitError(`not a usable branch name: ${String(b).slice(0, 60)}`, 'EBRANCH'); return b; };
  const needSha = (s) => { if (!validSha(s)) throw new GitError('not a commit id', 'ESHA'); return s; };

  const api = {
    clearCache: () => cache.clear(),

    /** { top, main }: this checkout's top folder and the main repo folder (they differ inside a worktree/Cover). */
    repoRoot(cwd) {
      const [topLine, commonLine] = read(cwd, ['rev-parse', '--show-toplevel', '--git-common-dir']).stdout.split('\n').map((s) => s.trim());
      if (!topLine || !commonLine) throw new GitError('git rev-parse gave no folder', 'EGIT');
      const top = topLine;
      const common = resolve(cwd, commonLine);
      return { top: resolve(top), main: basename(common) === '.git' ? dirname(common) : resolve(top) };
    },

    /** Branch, HEAD, upstream, ahead/behind and dirty lists in one call. */
    snapshot(cwd) { return parseStatus(read(cwd, ['status', '--porcelain=v2', '--branch', '-z']).stdout); },

    /** { branch, head } from ONE cheap call (no status walk, no dirty lists). branch null when detached; head null when unborn. */
    branchAndHead(cwd) {
      // the flag only affects the arguments after it: the first HEAD prints the sha, the second the full ref name
      const out = read(cwd, ['rev-parse', 'HEAD', '--symbolic-full-name', 'HEAD'], [0, 128]).stdout.split('\n').map((s) => s.trim());
      const head = validSha(out[0]) ? out[0] : null;
      if (!head) return { head: null, branch: api.currentBranch(cwd) };   // unborn repo (no commit yet): rev-parse fails, the branch name is still known
      return { head, branch: out[1]?.startsWith('refs/heads/') ? out[1].slice(11) : null };
    },

    currentBranch(cwd) {
      const r = read(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'], [0, 1]);
      return r.code === 0 ? r.stdout.trim() : null;
    },

    head(cwd) {
      const r = read(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'], [0, 1]);
      return r.code === 0 ? r.stdout.trim() : null;
    },

    /** Tip sha of a local branch, or null when it does not exist. */
    branchTip(cwd, branch) {
      const r = read(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${need(branch)}`], [0, 1]);
      return r.code === 0 ? r.stdout.trim() : null;
    },

    branches(cwd) {
      // full refname, stripped here: %(refname:short) turns into "heads/x" when a tag has the same name
      const out = read(cwd, ['for-each-ref', '--format=%(refname)%09%(objectname)', 'refs/heads']).stdout;
      return out.split('\n').filter(Boolean).map((l) => { const [ref, tip] = l.split('\t'); return { branch: ref.replace(/^refs\/heads\//, ''), tip }; });
    },

    /** Tip sha of the upstream of a local branch (e.g. origin/main for main), or null when none is configured. */
    upstreamTip(cwd, branch) {
      const r = read(cwd, ['rev-parse', '--verify', '--quiet', `${need(branch)}@{upstream}`], [0, 1, 128]);
      return r.code === 0 && validSha(r.stdout.trim()) ? r.stdout.trim() : null;
    },

    /** Number of commits reachable from `tip` but from none of `excludeShas` (nulls ignored): the branch's own work. */
    ownCommits(cwd, tip, excludeShas) {
      const ex = excludeShas.filter(Boolean).map(needSha);
      return Number(read(cwd, ['rev-list', '--count', needSha(tip), ...(ex.length ? ['--not', ...ex] : [])]).stdout.trim());
    },

    /** Is commit `a` an ancestor of (or equal to) commit `b`? */
    isAncestor(cwd, a, b) { return read(cwd, ['merge-base', '--is-ancestor', needSha(a), needSha(b)], [0, 1]).code === 0; },

    worktrees(cwd) { return parseWorktrees(read(cwd, ['worktree', 'list', '--porcelain']).stdout); },

    /** ISO committer date of HEAD, or null. */
    lastCommitAt(cwd) {
      const r = read(cwd, ['log', '-1', '--format=%cI'], [0, 128]);
      return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
    },

    /** How `to` relates to `from`: { ancestor, count, files }. ancestor false means history was rewritten (or unrelated). */
    compare(cwd, from, to) {
      needSha(from); needSha(to);
      if (from === to) return { ancestor: true, count: 0, files: [] };
      const ancestor = read(cwd, ['merge-base', '--is-ancestor', from, to], [0, 1]).code === 0;
      if (!ancestor) return { ancestor: false, count: null, files: [] };
      const count = Number(read(cwd, ['rev-list', '--count', `${from}..${to}`]).stdout.trim());
      const files = read(cwd, ['diff', '--name-only', '-z', from, to]).stdout.split('\0').filter(Boolean).slice(0, LIST_MAX);
      return { ancestor: true, count, files };
    },

    /**
     * Has `branch` reached `target`? Order (spec section 5):
     *   merged                  the tip is an ancestor of the target
     *   merged-rebased          git cherry finds every branch commit already in the target (patch-equal)
     *   merged-squash-probable  every file the branch touched has the branch's content in the target (a heuristic)
     *   unmerged                none of the above
     *   unknown                 a branch is missing
     * `certain` is false only for the squash guess. Note: a branch that never moved off the target tip is an ancestor too;
     * the registry compares with the sha recorded at link time to tell "never started" from "merged".
     */
    mergeVerdict(cwd, branch, target) {
      const tip = api.branchTip(cwd, branch);
      const targetSha = api.branchTip(cwd, target);
      if (!tip) return { verdict: 'unknown', reason: `branch ${branch} does not exist`, tip: null, targetSha, certain: false };
      if (!targetSha) return { verdict: 'unknown', reason: `target ${target} does not exist`, tip, targetSha: null, certain: false };
      const done = (verdict, certain = true, extra = {}) => ({ verdict, tip, targetSha, certain, ...extra });
      if (read(cwd, ['merge-base', '--is-ancestor', tip, targetSha], [0, 1]).code === 0) return done('merged');
      const cherry = read(cwd, ['cherry', targetSha, tip]).stdout.split('\n').filter(Boolean);
      if (cherry.length && !cherry.some((l) => l.startsWith('+'))) return done('merged-rebased');
      const base = read(cwd, ['merge-base', targetSha, tip], [0, 1]);
      if (base.code === 0) {
        const files = read(cwd, ['diff', '--name-only', '-z', base.stdout.trim(), tip]).stdout.split('\0').filter(Boolean);
        if (files.length && files.length <= FILES_MAX
            && read(cwd, ['--literal-pathspecs', 'diff', '--quiet', tip, targetSha, '--', ...files], [0, 1]).code === 0) return done('merged-squash-probable', false, { files: files.length });
      }
      return done('unmerged');
    },
  };
  return api;
}

export const gitFacts = createGitFacts();
