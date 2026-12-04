// Work Registry audit (design section 8). Read-only: it compares the registry with live Git and reports findings.
// Every finding has an id (A1..A10), a severity, the task/branch it is about and a suggested command. A suggestion is text for a
// person to run; nothing here ever changes a task, a link or a branch. The CLI (bin/work.mjs audit) and the Wire (wire/work-routes.mjs)
// both call auditProject(), so they always report the same thing.
import { TERMINAL } from './work-registry.mjs';
import { validSha, validBranch, GitError } from './git-facts.mjs';

export const RULES = {
  A1: 'branch without a task',
  A2: 'task whose branch is missing',
  A3: 'branch is merged but the task is not MERGED',
  A4: 'task is ready or closed but its branch is unmerged',
  A5: 'task says MERGED but Git says the branch is not',
  A6: 'ACTIVE task with no recent activity',
  A7: 'several branches on one task without a reason',
  A8: 'branch name does not follow <kind>/<task-id>-slug',
  A9: 'ACTIVE task with uncommitted work and an old handoff',
  A10: 'branch history was rewritten',
};
const SEVERITY_ORDER = { error: 0, warn: 1, info: 2 };
const NAME_RE = /^(feat|fix|refactor|chore|docs)\/([A-Za-z]{2,5}-\d{3,6})-[\w.-]+$/;
export const PROBE_MAX = 40;                 // linked branches probed per audit (Git runs synchronously)
const ID_RE = /^[A-Z]{2,5}-\d{3,6}$/;
const FILE_RE = /^[A-Z]{2,5}-\d{3,6}\.json$/;
const CLI = 'node bin/work.mjs';

const sameBranch = (a, b) => (process.platform === 'win32' ? String(a).toLowerCase() === String(b).toLowerCase() : a === b);

/**
 * auditProject(registry, projectId, { now }) -> { project, at, findings: [{ id, rule, severity, taskId?, branch?, message, suggest }], summary, gitError? }
 * Findings are sorted by severity, then rule number. Git trouble never throws: the Git based rules are skipped and gitError says why.
 */
export function auditProject(reg, pid, { now = Date.now } = {}) {
  const project = reg.getProject(pid);
  const git = reg.git;
  const findings = [];
  // A branch name from Git is data. It reaches a suggested command only when validBranch says it is plain; otherwise the
  // suggestion is "rename the branch in Git" and the finding carries unsafeName: true. The raw name never goes into a command.
  const add = (id, severity, message, suggest, extra = {}) => {
    const unsafe = extra.branch !== undefined && !validBranch(extra.branch);
    // Task ids and file names also come from store files: anything that is not a plain id gets a placeholder instead of a command.
    const badId = extra.taskId !== undefined && !ID_RE.test(extra.taskId);
    findings.push({ id, rule: RULES[id], severity, ...extra, message,
      suggest: unsafe ? 'rename the branch in Git (its name has characters that are not safe in a command)' : badId ? 'fix or remove the entry in the store: its task id is not a valid id' : suggest,
      ...(unsafe ? { unsafeName: true } : {}), ...(badId ? { unsafeId: true } : {}) });
  };
  const { tasks, problems } = reg.listTasks(pid);
  for (const p of problems) {
    const plain = FILE_RE.test(p.file);
    findings.push({ id: 'A0', rule: 'a task file cannot be read', severity: 'error', message: `${p.file}: ${p.message}`,
      suggest: plain ? `${CLI} recover tasks/${p.file} --project ${pid}` : 'fix or remove the task file in the store: its name is not a valid task file name', ...(plain ? {} : { unsafeId: true }) });
  }
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const links = reg.listBranches(pid);
  const staleMs = (project.settings?.staleDays ?? 14) * 86_400_000;
  const open = (t) => t && !TERMINAL.includes(t.status);

  // ---- rules that need no Git ----------------------------------------------------------------------------------
  const perTask = new Map();
  for (const b of links) (perTask.get(b.taskId) ?? perTask.set(b.taskId, []).get(b.taskId)).push(b);
  for (const [tid, bs] of perTask) {                                                                  // A7
    if (bs.length > 1 && bs.some((b) => b.role === 'secondary' && !b.reason)) {
      add('A7', 'warn', `${tid} has ${bs.length} branches (${bs.map((b) => b.branch).join(', ')}) and a secondary one has no reason`, `${CLI} branch unlink <branch> --project ${pid}, then link it again with --reason`, { taskId: tid });
    }
  }
  for (const b of links) {                                                                            // A8
    const m = NAME_RE.exec(b.branch);
    if (!m || m[2].toUpperCase() !== b.taskId) add('A8', 'info', `branch ${b.branch} does not look like <kind>/${b.taskId.toLowerCase()}-slug`, `rename the branch in Git (feat/${b.taskId.toLowerCase()}-short-name), then unlink and link it again`, { taskId: b.taskId, branch: b.branch });
  }
  for (const t of tasks) {                                                                            // A6
    if (t.status !== 'ACTIVE') continue;
    let last = Date.parse(t.updatedAt);
    if (!Number.isFinite(last)) continue;                                                           // a bad or missing updatedAt is unknown, not 20000 days stale
    try { const h = reg.latestHandoff(pid, t.id); if (h?.at) last = Math.max(last, Date.parse(h.at) || 0); } catch { /* a bad handoff is not activity */ }
    if (now() - last > staleMs) add('A6', 'warn', `${t.id} has been ACTIVE with no activity for ${Math.floor((now() - last) / 86_400_000)} days`, `${CLI} task status ${t.id} PAUSED --project ${pid}   (or ABANDONED with --reason)`, { taskId: t.id });
  }
  for (const b of links) {                                                                            // A2 (orphan link): a link whose task file is gone
    if (!byId.has(b.taskId)) add('A2', 'warn', `branch ${b.branch} is linked to ${b.taskId}, but that task does not exist`, `${CLI} branch unlink ${b.branch} --project ${pid}`, { taskId: b.taskId, branch: b.branch });
  }

  // ---- rules that need Git -------------------------------------------------------------------------------------
  let gitError;
  try {
    const rep = reg.branchReport(pid);
    if (rep.gitError) throw new GitError(rep.gitError, 'EGIT');
    for (const br of rep.unregistered) add('A1', 'warn', `branch ${br} has no task`, `${CLI} branch adopt ${br} --project ${pid}`, { branch: br });   // A1
    const live = new Map(rep.registered.map((b) => [b.branch, b]));
    let trees = null;
    const worktreeFor = (branch) => {
      trees ??= (() => { try { return git.worktrees(project.repoPath); } catch { return []; } })();
      return trees.find((w) => w.branch && sameBranch(w.branch, branch))?.path ?? null;
    };
    for (const b of links.slice(0, PROBE_MAX)) {
      const t = byId.get(b.taskId);
      if (!t) continue;
      const lv = live.get(b.branch);
      if (!lv?.exists) {                                                                              // A2
        if (open(t)) add('A2', 'warn', `${t.id} (${t.status}) is linked to branch ${b.branch}, which no longer exists in Git`, `${CLI} verify ${t.id} --project ${pid}   (merged and deleted?), else ${CLI} branch unlink ${b.branch}`, { taskId: t.id, branch: b.branch });
        continue;
      }
      let v;
      try { v = git.mergeVerdict(project.repoPath, b.branch, b.target); } catch (err) { if (err instanceof GitError) continue; throw err; }
      const merged = v.verdict === 'merged' || v.verdict === 'merged-rebased';
      if (merged && b.seenUnmerged && open(t)) {                                                      // A3: own work was seen and Git now has it in the target
        add('A3', 'warn', `branch ${b.branch} is in ${b.target} (${v.verdict}) but ${t.id} is ${t.status}`, `${CLI} verify ${t.id} --project ${pid}`, { taskId: t.id, branch: b.branch });
      } else if (merged && !b.seenUnmerged && open(t) && v.tip !== v.targetSha) {                    // contained, but no proof it ever had work of its own
        add('A3', 'info', `branch ${b.branch} is contained in ${b.target} but was never seen with work of its own; ${t.id} is ${t.status}`, `${CLI} task status ${t.id} --confirm-merged "<evidence>" --project ${pid}   (only if it had real work)`, { taskId: t.id, branch: b.branch });
      }
      if (v.verdict === 'unmerged') {
        if (t.status === 'REVIEW_READY') add('A4', 'warn', `${t.id} is REVIEW_READY but branch ${b.branch} is not merged into ${b.target}`, `merge ${b.branch} into ${b.target}, then ${CLI} verify ${t.id} --project ${pid}`, { taskId: t.id, branch: b.branch });
        else if (t.status === 'ABANDONED' || t.status === 'SUPERSEDED') add('A4', 'info', `${t.id} is ${t.status} but branch ${b.branch} still exists, unmerged`, `delete the branch in Git when it is no longer needed`, { taskId: t.id, branch: b.branch });
        else if (t.status === 'MERGED') add('A5', 'error', `${t.id} says MERGED but branch ${b.branch} is not merged into ${b.target}`, `${CLI} task status ${t.id} ACTIVE --reopen --reason "<why>" --project ${pid}`, { taskId: t.id, branch: b.branch });
      }
      // A10: the tip no longer descends from the last sha a deliberate checkpoint saw
      if (open(t) && validSha(b.lastSeenSha) && lv.tip && lv.tip !== b.lastSeenSha) {
        let rewritten = false;
        try { rewritten = !git.isAncestor(project.repoPath, b.lastSeenSha, lv.tip); } catch { /* unknown sha: git cannot say */ }
        if (rewritten) add('A10', 'warn', `branch ${b.branch} no longer contains commit ${b.lastSeenSha.slice(0, 8)} that ${t.id} last saw (history was rewritten)`, `check the branch, then ${CLI} checkpoint --task ${t.id} --project ${pid}`, { taskId: t.id, branch: b.branch });
      }
      // A9: ACTIVE work sitting uncommitted in the branch's checkout with a handoff older than HEAD
      if (t.status === 'ACTIVE' && b.role === 'primary') {
        const dir = worktreeFor(b.branch);
        if (dir) {
          try {
            const s = git.snapshot(dir);
            const dirty = s.staged.length + s.modified.length + s.untracked.length;
            if (dirty) {
              const h = reg.latestHandoff(pid, t.id, { source: 'manual' });   // an automatic Git-facts checkpoint must not silence the "save a manual checkpoint" warning
              const lastCommit = git.lastCommitAt(dir);
              const old = !h || (h.gitAtCheckpoint?.head && s.head && h.gitAtCheckpoint.head !== s.head) || (lastCommit && Date.parse(lastCommit) > Date.parse(h.at));
              if (old) add('A9', 'warn', `${t.id} is ACTIVE with ${dirty} uncommitted file(s) on ${b.branch} and ${h ? 'a handoff older than HEAD' : 'no handoff'}`, `${CLI} checkpoint --task ${t.id} --project ${pid}`, { taskId: t.id, branch: b.branch });
            }
          } catch (err) { if (!(err instanceof GitError)) throw err; }
        }
      }
    }
  } catch (err) {
    if (!(err instanceof GitError)) throw err;
    gitError = err.message;
  }

  findings.sort((a, b) => (SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]) || a.id.localeCompare(b.id, undefined, { numeric: true }));
  findings.forEach((f, i) => { f.n = i + 1; });
  const summary = { error: 0, warn: 0, info: 0, total: findings.length };
  for (const f of findings) summary[f.severity]++;
  return { project: pid, at: new Date(now()).toISOString(), findings, summary, ...(gitError ? { gitError } : {}) };
}

/** Plain text report grouped by severity. */
export function formatAudit(r) {
  const lines = [`audit of ${r.project}: ${r.summary.total === 0 ? 'no findings' : `${r.summary.error} error, ${r.summary.warn} warning, ${r.summary.info} info`}`];
  for (const sev of ['error', 'warn', 'info']) {
    const fs = r.findings.filter((f) => f.severity === sev);
    if (!fs.length) continue;
    lines.push('', sev.toUpperCase());
    for (const f of fs) lines.push(`  ${f.id}  ${f.message}`, `      suggest: ${f.suggest}`);
  }
  if (r.gitError) lines.push('', `git: ${r.gitError} (the Git based rules were skipped)`);
  lines.push('', 'Nothing was changed: suggestions are for you to run.');
  return lines.join('\n');
}
