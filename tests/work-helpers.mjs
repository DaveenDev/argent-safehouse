// Shared helpers for the work-*.test.mjs files: temp Git repos and temp registries. Not a test file itself.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createGitFacts } from '../wire/git-facts.mjs';
import { createWorkRegistry } from '../wire/work-registry.mjs';

export function tmpDir(t, label = 'argent work ') {   // the space is deliberate: Windows paths often have one
  const dir = mkdtempSync(join(tmpdir(), label));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

export const git = (repo, ...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A repo on branch main with one commit. */
export function mkRepo(t) {
  const repo = tmpDir(t, 'argent work repo ');
  git(repo, 'init', '-q');
  git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 'test@example.invalid'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) git(repo, 'config', k, v);
  commitFile(repo, 'a.txt', 'one\n', 'first');
  return repo;
}

export function commitFile(repo, name, text, msg) {
  writeFileSync(join(repo, name), text);
  git(repo, 'add', name);
  git(repo, 'commit', '-q', '-m', msg);
  return git(repo, 'rev-parse', 'HEAD');
}

// Git calls get a long timeout here: under a loaded full run a slow spawn must not hit the 5 s product timeout
// and turn into a GitError (verdict 'unknown'), which is a load artefact and not what the tests check.
export const TEST_GIT_TIMEOUT_MS = 30000;

/** { reg, repo, home, project } with the Git cache off so tests see their own changes at once. */
export function mkRegistry(t, { now } = {}) {
  const repo = mkRepo(t);
  const home = tmpDir(t, 'argent work home ');
  const reg = createWorkRegistry({ home, git: createGitFacts({ ttlMs: 0, timeoutMs: TEST_GIT_TIMEOUT_MS }), ...(now ? { now } : {}) });
  const project = reg.addProject({ name: 'Demo Project', repoPath: repo });
  return { reg, repo, home, project };
}
